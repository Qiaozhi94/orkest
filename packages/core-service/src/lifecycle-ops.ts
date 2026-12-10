/**
 * F011 — 生命周期操作的驱动器（spec `DR-008` / `NFR-001`；design §5「生命周期操作」，DOC-005 / 006 / 007 / 017 / 018）。
 *
 * 每个多记录动作（关闭、归档、重新打开、恢复、结束会话、转成任务）是一条 `operations` 记录（`kind = lifecycle`）：
 * `intent = { action, scope, request（规范化入参）, targets }`，`phase` 依次推进，最后 `settled`（或 `failed` + `outcome`）。
 * - **同键重放**先按 `lifecycleOpIdOf(action, key)` 查：settled / failed 原样返回；pending 接着做；请求与 `intent.request`
 *   不同 → `idempotency_conflict`。准入（`admit`，含指纹比对）只在首次（操作不存在）时做。
 * - **准入**：同一作用域同时至多一个 pending 操作；新动作遇到相交作用域的 pending 操作 → `scope_closing`（不排队）。
 *   准入与写入在派工串行队列的同一临界段里（`inQueue`），与派工入口的闸判定互斥。
 * - **逐阶段**：阶段处理器各自在对应串行链内现读现写、已写的跳过；返回下一阶段时，下一阶段要处理的**目标集合先存进
 *   `intent.targets`** 再推进 `phase`——崩溃后按已存集合续做、不重算。只有 `settled` 才对外视为完成。
 * - **续做**：不挂进派工启动队列（那里 stop 未就绪）；Core 门开之后由插件入口队列外异步调用 `resume()`。pending 操作在
 *   续做完成前一直是该作用域的闸（scope-gate.ts）。同一操作的并发驱动合流为一次。
 */
import { lifecycleOpIdOf } from '@qiaozhi/orkest-core-domain'
import type { Operation } from '@qiaozhi/orkest-core-domain'
import type { CoreStore, OperationLog } from '@qiaozhi/orkest-core-storage'

import type { Rejection } from './dispatch-types.ts'
import { reject } from './rejection.ts'
import { pendingLifecycleOn, scopeClosing } from './scope-gate.ts'
import type { LifecycleScope } from './scope-gate.ts'

export type { LifecycleScope } from './scope-gate.ts'

export type LifecycleTargets = Readonly<Record<string, readonly string[]>>

export interface LifecycleIntent {
  readonly action: string
  readonly scope: LifecycleScope
  readonly request: Readonly<Record<string, unknown>>
  readonly targets?: LifecycleTargets
}

/** 一个阶段的结果：推进到下一阶段（可带下一阶段的目标集合，先存后写）/ 失败（码进 `outcome`）/ 完成。 */
export type PhaseOutcome =
  | { readonly next: string; readonly targets?: LifecycleTargets }
  | { readonly fail: string }
  | { readonly done: true }

export interface LifecycleHandler {
  readonly first: string
  /** 执行一个阶段：幂等（目标值已在就跳过），可重入；抛错 = 崩溃，操作保持 pending 等续做。 */
  run(phase: string, op: Operation, intent: LifecycleIntent): Promise<PhaseOutcome>
}

export interface LifecycleOpsDeps {
  readonly store: CoreStore
  readonly operations: OperationLog
  readonly now: () => string
  /** 派工串行队列的临界段（准入、闸挂起与复查与派工入口互斥）。 */
  readonly inQueue: <T>(task: () => Promise<T>) => Promise<T>
  /** 阶段日志（缺省写 stdout，design §6「可观测性」）。 */
  readonly log?: (line: string) => void
}

export interface StartInput {
  readonly action: string
  readonly scope: LifecycleScope
  /** 规范化入参（不含幂等键与指纹）：同键重放据它判异参。 */
  readonly request: Readonly<Record<string, unknown>>
  readonly key: string
  /** 首次准入（临界段内、写操作之前）：不可写 / 前提不符 / 指纹不符 → 拒绝，零写入。 */
  readonly admit?: () => Rejection | undefined
  /** 首阶段的目标集合（临界段内算定，随操作一起写入）。 */
  readonly targets?: () => LifecycleTargets
  /** 操作记录上的 `room_id`（Room 作用域，供按 Room 查）。 */
  readonly roomId?: string
}

const sameRequest = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)
export const intentOf = (op: Operation): LifecycleIntent => op.intent as LifecycleIntent

export class LifecycleOps {
  readonly #deps: LifecycleOpsDeps
  readonly #handlers = new Map<string, LifecycleHandler>()
  readonly #driving = new Map<string, Promise<Operation>>()

  constructor(deps: LifecycleOpsDeps) {
    this.#deps = deps
  }

  register(action: string, handler: LifecycleHandler): void {
    this.#handlers.set(action, handler)
  }

  /** 发起（或同键重放）一个动作，驱动到 settled / failed 后返回操作记录；拒绝以返回值给出。 */
  async start(input: StartInput): Promise<Operation | Rejection> {
    const handler = this.#handlers.get(input.action)
    if (handler === undefined) throw new Error(`lifecycle action "${input.action}" is not registered`)
    const { store, operations, now } = this.#deps
    const opId = lifecycleOpIdOf(input.action, input.key)
    const begun = await this.#deps.inQueue(async (): Promise<Operation | Rejection> => {
      const existing = operations.get(opId)
      if (existing !== undefined) {
        return sameRequest(intentOf(existing).request, input.request) ? existing : reject('idempotency_conflict', '这个幂等键已用于另一次请求；请重新预览后再提交')
      }
      const busy = pendingLifecycleOn(store, input.scope)
      if (busy !== undefined) return scopeClosing(busy)
      const refused = input.admit?.()
      if (refused !== undefined) return refused
      const targets = input.targets?.()
      const intent: LifecycleIntent = { action: input.action, scope: input.scope, request: input.request, ...(targets === undefined ? {} : { targets }) }
      const op = await operations.begin({ operation_id: opId, kind: 'lifecycle', phase: handler.first, ...(input.roomId === undefined ? {} : { room_id: input.roomId }), intent }, now())
      this.#log(op, op.phase ?? handler.first)
      return op
    })
    if ('code' in begun) return begun
    return begun.state === 'pending' ? this.drive(opId) : begun
  }

  /** 把一个 pending 操作驱动到底（同一操作的并发调用合流）。阶段抛错 → 操作保持 pending，错误抛给调用方。 */
  drive(opId: string): Promise<Operation> {
    const running = this.#driving.get(opId)
    if (running !== undefined) return running
    const run = this.#run(opId).finally(() => { this.#driving.delete(opId) })
    this.#driving.set(opId, run)
    return run
  }

  /** 启动续做（Core 门开之后队列外异步调用）：全部 pending 的 lifecycle 操作逐个驱动；单个失败只记日志。 */
  async resume(): Promise<void> {
    for (const op of this.#deps.operations.listPending('lifecycle')) {
      try {
        await this.drive(op.operation_id)
      } catch (error) {
        console.error(`[orkest] 生命周期操作 ${op.operation_id} 续做失败（保持 pending，作用域继续关闸）`, error)
      }
    }
  }

  async #run(opId: string): Promise<Operation> {
    const { operations, now } = this.#deps
    for (;;) {
      const op = operations.get(opId)
      if (op === undefined) throw new Error(`unknown lifecycle operation "${opId}"`)
      if (op.state !== 'pending') return op
      const intent = intentOf(op)
      const handler = this.#handlers.get(intent.action)
      if (handler === undefined) throw new Error(`lifecycle action "${intent.action}" is not registered`)
      const phase = op.phase ?? handler.first
      const outcome = await handler.run(phase, op, intent)
      if ('done' in outcome) {
        const settled = await operations.settle(opId, 'settled', now())
        this.#log(settled, 'settled')
        return settled
      }
      if ('fail' in outcome) {
        const failed = await operations.fail(opId, outcome.fail, now())
        this.#log(failed, `failed ${outcome.fail}`)
        return failed
      }
      const patch = outcome.targets === undefined ? undefined : { targets: { ...intent.targets, ...outcome.targets } }
      this.#log(await operations.advance(opId, outcome.next, patch), outcome.next)
    }
  }

  #log(op: Operation, phase: string): void {
    const line = `[orkest] lifecycle ${intentOf(op).action} ${op.operation_id.slice(0, 16)} ${phase}`
    if (this.#deps.log !== undefined) this.#deps.log(line)
    else process.stdout.write(`${line}\n`)
  }
}
