/**
 * F011 — 先停再关（spec `FR-009` / `IR-002` / `TR-003`；design §5「先停再关」处理表，DOC-003 / 004 / 013）。
 *
 * - **预览**：作用域内的在飞派工（`pending_start` / 交付中 `handing_off` / `submitted`）、待确认推荐、排期分列；执行状态未知或
 *   执行器不支持停止的置灰并写明原因。指纹 = 三个集合的 id 排序拼接的 sha256，只用于新请求的预览比对（DOC-005）。
 * - **逐项处理**（闸已挂、在队列外）：推荐 `reject`、排期 `cancelSchedule`；`pending_start` 撤销；交付中的等它进入 submitted
 *   或终态再按下一行处理；submitted 的经 F003 stop operation 停止（TR-003），再等执行终态（终态流程同一步清掉审批账本）。
 *   任一项失败（停止被拒 / 状态未知 / 不支持停止 / 超时）→ `stop_failed:<dispatchId>:<原因>`（报第一个），其余照常停，已停的保持停止。
 *   重做时已终态的跳过、stop operation 已在途的不重复调用（NFR-001）。
 * - **复查**：全部完成后回到派工队列临界段——作用域内无在飞、无待答审批、无未处理推荐，否则失败（闸期间不该新增）。
 * 任何临界段内都不 await 停止或执行终态：停止与等待都在队列外（design §2）。
 */
import { createHash } from 'node:crypto'

import type { ExecutorService } from '@qiaozhi/orkest-contracts'
import { dispatchStartOperationIdOf, effectiveTaskOf, executionIdOf } from '@qiaozhi/orkest-core-domain'
import type { Dispatch, WorkMode } from '@qiaozhi/orkest-core-domain'
import type { CoreStore, OperationLog } from '@qiaozhi/orkest-core-storage'

import type { Rejection } from './dispatch-types.ts'
import type { LifecycleScope } from './scope-gate.ts'

const TERMINAL: ReadonlySet<Dispatch['state']> = new Set(['settled', 'failed', 'cancelled'])
const IN_FLIGHT: ReadonlySet<Dispatch['state']> = new Set(['pending_start', 'submitted'])
const UNKNOWN_TEXT = '状态未知：先重新探测或放弃'
const NO_STOP_TEXT = '执行器不支持停止：等它跑完再关'

export interface WindDownTargets {
  readonly inFlight: readonly string[]
  readonly proposals: readonly string[]
  readonly schedules: readonly string[]
}

export interface InFlightItem {
  readonly dispatchId: string
  readonly combo: string
  readonly mode?: WorkMode
  readonly since: string
  readonly phase: 'pending_start' | 'handing_off' | 'submitted'
  readonly stoppable: boolean
  readonly reason?: string
}

export interface WindDownPreview {
  readonly fingerprint: string
  readonly inFlight: readonly InFlightItem[]
  readonly proposals: readonly string[]
  readonly schedules: readonly string[]
}

export interface WindDownDeps {
  readonly store: CoreStore
  readonly operations: OperationLog
  readonly dispatch: {
    cancelPendingStart(dispatchId: string): Promise<Dispatch | Rejection>
    stop(dispatchId: string): Promise<Dispatch | Rejection>
  }
  readonly coordinator: {
    reject(dispatchId: string): Promise<Dispatch | Rejection>
    cancelSchedule(dispatchId: string): Promise<Dispatch | Rejection>
  }
  readonly executors: Pick<ExecutorService, 'capability'>
  readonly inQueue: <T>(task: () => Promise<T>) => Promise<T>
  readonly pendingApprovals: (executionId: string) => number
  /** 等交付交出去 / 等执行终态的上限（毫秒，缺省 30 秒）。 */
  readonly timeoutMs?: number
  /** 轮询存储的间隔（毫秒，缺省 100）。 */
  readonly pollMs?: number
}

type Outcome = { readonly ok: true } | { readonly fail: string }
const failed = (dispatchId: string, reason: string): Outcome => ({ fail: `stop_failed:${dispatchId}:${reason}` })
const byCreated = (a: Dispatch, b: Dispatch): number => a.created_at.localeCompare(b.created_at) || a.dispatch_id.localeCompare(b.dispatch_id)

export class WindDown {
  readonly #deps: WindDownDeps

  constructor(deps: WindDownDeps) {
    this.#deps = deps
  }

  /** 作用域内的派工（任务作用域按有效任务覆盖全部 Room）。 */
  #dispatchesOf(scope: LifecycleScope): Dispatch[] {
    const { store } = this.#deps
    const rooms = store.list('rooms')
    const inScope = (d: Dispatch) => (scope.taskId !== undefined ? effectiveTaskOf(d, rooms) === scope.taskId : d.room_id === scope.roomId)
    return store.list('dispatches').filter(inScope).sort(byCreated)
  }

  /** 当前目标集合（临界段内算定，随操作写入 `intent.targets`）。 */
  targetsOf(scope: LifecycleScope): WindDownTargets {
    const all = this.#dispatchesOf(scope)
    const proposed = all.filter(d => d.state === 'proposed')
    return {
      inFlight: all.filter(d => IN_FLIGHT.has(d.state)).map(d => d.dispatch_id),
      proposals: proposed.filter(d => d.not_before === undefined).map(d => d.dispatch_id),
      schedules: proposed.filter(d => d.not_before !== undefined).map(d => d.dispatch_id),
    }
  }

  fingerprint(scope: LifecycleScope): string {
    const t = this.targetsOf(scope)
    return createHash('sha256').update(JSON.stringify([[...t.inFlight].sort(), [...t.proposals].sort(), [...t.schedules].sort()])).digest('hex')
  }

  async preview(scope: LifecycleScope): Promise<WindDownPreview> {
    const { store, operations, executors } = this.#deps
    const targets = this.targetsOf(scope)
    const inFlight: InFlightItem[] = []
    for (const id of targets.inFlight) {
      const d = store.get('dispatches', id)
      if (d === undefined) continue
      const exec = store.get('executions', executionIdOf(id))
      const phase = d.state === 'submitted' ? 'submitted' : operations.get(dispatchStartOperationIdOf(id))?.phase === 'handing_off' ? 'handing_off' : 'pending_start'
      const reason = phase === 'pending_start' ? undefined
        : exec?.observed_state === 'unknown' ? UNKNOWN_TEXT
          : await executors.capability(d.combo_snapshot.executor_id ?? '', 'stop') === true ? undefined : NO_STOP_TEXT
      inFlight.push({
        dispatchId: id, combo: d.combo_snapshot.combo_label ?? d.combo_snapshot.combo_ref ?? '成员', ...(d.mode === undefined ? {} : { mode: d.mode }),
        since: d.submitted_at ?? d.created_at, phase, stoppable: reason === undefined, ...(reason === undefined ? {} : { reason }),
      })
    }
    return { fingerprint: this.fingerprint(scope), inFlight, proposals: targets.proposals, schedules: targets.schedules }
  }

  /** 按处理表逐项处理已存的目标集合，全部完成后复查；可重入（已处理的跳过）。 */
  async close(input: { readonly scope: LifecycleScope; readonly targets: WindDownTargets }): Promise<Outcome> {
    for (const id of input.targets.proposals) {
      const r = await this.#void(id, () => this.#deps.coordinator.reject(id))
      if (r !== undefined) return r
    }
    for (const id of input.targets.schedules) {
      const r = await this.#void(id, () => this.#deps.coordinator.cancelSchedule(id))
      if (r !== undefined) return r
    }
    const waiting: string[] = []
    let failure: Outcome | undefined
    for (const id of input.targets.inFlight) {
      const r = await this.#halt(id)
      if (r === 'wait') waiting.push(id)
      else if (r !== undefined) failure ??= r // 其余照常停（FR-009：另一个已停止），报第一个停不下来的
    }
    // 已发出的停止都等到终态（失败时也等：已停的保持停止，结论稳定后再报失败）。
    for (const id of waiting) {
      if (!await this.#until(() => this.#ended(id))) failure ??= failed(id, '停止超时：执行没有在时限内结束')
    }
    return failure ?? this.#recheck(input.scope)
  }

  #state(id: string): Dispatch['state'] | 'missing' {
    return this.#deps.store.get('dispatches', id)?.state ?? 'missing'
  }

  #ended(id: string): boolean {
    const state = this.#state(id)
    return state === 'missing' || TERMINAL.has(state)
  }

  /** 作废一条推荐 / 排期：返回 cancelled 即完成；被拒（not_proposed）则重读，已 cancelled 视为完成。 */
  async #void(id: string, call: () => Promise<Dispatch | Rejection>): Promise<Outcome | undefined> {
    const r = await call()
    if ('ok' in r && this.#state(id) !== 'cancelled') return failed(id, `推荐没能作废：${r.message}`)
    if (!('ok' in r) && r.state !== 'cancelled') return failed(id, '推荐已被确认，没能作废')
    return undefined
  }

  /** 停一条在飞派工：完成（undefined）/ 已发出停止、等终态（'wait'）/ 失败。 */
  async #halt(id: string): Promise<Outcome | 'wait' | undefined> {
    const { store, operations } = this.#deps
    let d = store.get('dispatches', id)
    if (d === undefined || TERMINAL.has(d.state)) return undefined
    if (d.state === 'pending_start' && operations.get(dispatchStartOperationIdOf(id))?.phase !== 'handing_off') {
      const r = await this.#deps.dispatch.cancelPendingStart(id)
      if ('ok' in r) return failed(id, r.message)
      if (r.state === 'cancelled' || TERMINAL.has(r.state)) return undefined
    }
    // 交付中：等它交出去（进入 submitted）或到终态，再按下一行处理。
    if (!await this.#until(() => this.#state(id) !== 'pending_start')) return failed(id, '交付超时：没能在时限内交给执行器')
    d = store.get('dispatches', id)
    if (d === undefined || TERMINAL.has(d.state)) return undefined
    const exec = store.get('executions', executionIdOf(id))
    if (exec?.observed_state === 'unknown') return failed(id, UNKNOWN_TEXT)
    const r = await this.#deps.dispatch.stop(id)
    if ('ok' in r) return failed(id, r.code === 'capability_unsupported' ? NO_STOP_TEXT : r.message)
    return 'wait'
  }

  async #recheck(scope: LifecycleScope): Promise<Outcome> {
    return this.#deps.inQueue(async () => {
      const left = this.targetsOf(scope)
      const busy = left.inFlight[0] ?? left.proposals[0] ?? left.schedules[0]
      if (busy !== undefined) return failed(busy, '复查发现作用域内仍有在飞派工或待确认推荐')
      const asking = this.#dispatchesOf(scope).find(d => this.#deps.pendingApprovals(executionIdOf(d.dispatch_id)) > 0)
      return asking === undefined ? { ok: true } : failed(asking.dispatch_id, '复查发现仍有待答审批')
    })
  }

  /** 轮询存储直到条件成立或超时。 */
  async #until(check: () => boolean): Promise<boolean> {
    const deadline = Date.now() + (this.#deps.timeoutMs ?? 30_000)
    const poll = this.#deps.pollMs ?? 100
    while (!check()) {
      if (Date.now() >= deadline) return false
      await new Promise(resolve => { setTimeout(resolve, poll) })
    }
    return true
  }
}
