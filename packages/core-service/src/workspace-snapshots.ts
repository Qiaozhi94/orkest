/**
 * F015 — 工作区快照服务：派工前后的只读快照（spec FR-001 / FR-004；design §5）。
 *
 * - **前快照**（`before`）：交付在写 `handing_off` 之前等它；截止 {@link PRE_SNAPSHOT_TIMEOUT_MS}，含排队等待。超时 / 出错只记快照行
 *   （`failed`），派工照常交付；迟到的结果不改写已落的行（只在行仍是 `pending_before` 时落成功）。
 * - **执行终态出口**（`onExecutionTerminal`）：后快照与交付件结算的唯一入口，同步入队；按快照行的幂等表只补缺的那一步。
 *   后快照在仓库队列里拍完即释放队列；交付件结算出队后先等该执行在途的 `handoff` 受理（design §5「两段」）。
 * - **未交付**（`notDelivered`）与**启动对账**（`reconcile`）：前快照之后没交给执行器的行记 `not_delivered`，不拍后快照。
 *
 * 只写 `workspace_snapshots` 表（canonical writer，design §2），一律经 `CoreStore.put`（静默失效清单 #11）。
 */
import type { DeclaredResult, OutputsDeclaredEvent } from '@qiaozhi/orkest-contracts'
import { effectiveTaskOf, executionIdOf } from '@qiaozhi/orkest-core-domain'
import type { Dispatch, WorkspaceSnapshotRecord } from '@qiaozhi/orkest-core-domain'
import type { CoreStore } from '@qiaozhi/orkest-core-storage'

import type { WorkspaceSnapshotsPort } from './deps.ts'
import { failureOf } from './workspace-backend.ts'
import { repoRefOfRow, workspaceOfDispatch } from './dispatch-workspace.ts'
import type { BackendLocation, RepoRef, SnapshotBackend } from './workspace-backend.ts'
import { KeyedQueue } from './workspace-queue.ts'

/** 前快照截止（含排队等待，DQ-002：本仓库热态 p95 约 22 ms，100k 文件无 `.gitignore` 热态 p95 约 2 s）。 */
export const PRE_SNAPSHOT_TIMEOUT_MS = 5000
/** 后快照从开始计的上限（上游 `timeoutMs` 同值；不在首响路径上）。 */
export const POST_SNAPSHOT_TIMEOUT_MS = 30_000

export interface WorkspaceSnapshotsDeps {
  readonly store: CoreStore
  readonly now: () => string
  /** 全局工作目录：只作没有 `workspace_path` 的派工的回退（#48）。 */
  readonly fallbackWorkspace: string
  /** 快照后端；宿主没有 subprocess 时为 undefined（按 `git_unavailable` 跳过）。 */
  readonly backend: () => SnapshotBackend | undefined
  readonly preTimeoutMs?: number
  readonly postTimeoutMs?: number
  /** 交付件结算前等该执行在途的 handoff 受理（`HandoffIntake.idle`）。 */
  readonly waitIntake?: (executionId: string) => Promise<void>
  /** 交付件结算（T031）：缺省没有声明可结算。 */
  readonly settleDeclared?: (row: WorkspaceSnapshotRecord, repo: RepoRef | undefined) => Promise<readonly DeclaredResult[]>
  /** 结算落盘后发 `orkest/outputs-declared`。 */
  readonly emit?: (event: OutputsDeclaredEvent) => void
}

type Step = 'none' | 'after_then_settle' | 'settle'

/** 幂等表（design §5「幂等」）：按快照行判定还缺哪一步。 */
export function stepOf(row: WorkspaceSnapshotRecord | undefined): Step {
  if (row === undefined || row.state === 'not_delivered' || row.state === 'pending_before' || row.declared_settled_at !== undefined) return 'none'
  if (row.state === 'before_ok') return 'after_then_settle'
  return 'settle'
}

export class WorkspaceSnapshots implements WorkspaceSnapshotsPort {
  readonly #deps: WorkspaceSnapshotsDeps
  readonly #queue = new KeyedQueue()
  /** 进程内已入队的执行（同进程重复调用不重复入队；结算落盘后清除）。 */
  readonly #inflight = new Set<string>()
  readonly #tracked = new Set<Promise<unknown>>()
  /** 定位结果按目录缓存（换后端实例即失效）。 */
  #locations: { backend: SnapshotBackend; results: Map<string, BackendLocation> } | undefined
  #closed = false

  constructor(deps: WorkspaceSnapshotsDeps) {
    this.#deps = deps
  }

  async before(d: Dispatch, executionId: string): Promise<void> {
    try { await this.#before(d, executionId) } catch (error) {
      console.error(`[orkest] 派工 ${d.dispatch_id} 前快照记录失败（不影响交付）`, error)
    }
  }

  markHandoff(executionId: string, at: string): void {
    this.#track(async () => {
      const row = this.#get(executionId)
      if (row === undefined || row.window_start !== undefined) return
      await this.#put({ ...row, window_start: at })
    })
  }

  notDelivered(d: Dispatch): void {
    const executionId = executionIdOf(d.dispatch_id)
    this.#track(async () => {
      const row = this.#get(executionId)
      if (row === undefined || !beforeOnly(row)) return
      await this.#put({ ...withoutFailure(row), state: 'not_delivered', failure: { phase: 'before', code: d.failure_code ?? d.state } })
    })
  }

  onExecutionTerminal(exec: { readonly execution_id: string; readonly dispatch_id: string }, opts: { readonly late?: boolean } = {}): void {
    const id = exec.execution_id
    if (this.#closed || this.#inflight.has(id)) return
    const row = this.#get(id)
    const step = stepOf(row)
    if (row === undefined || step === 'none') return
    this.#inflight.add(id)
    const backend = this.#deps.backend()
    const repo = row.repo_key === undefined ? undefined : this.#repoOf(row)
    // 同步入队：先于终态通知与同仓库的下一次前快照（静默失效候选 2）。
    const after = step === 'after_then_settle' && backend !== undefined && repo !== undefined
      ? this.#queue.run(repo.repoKey, signal => this.#after(backend, repo, id, opts.late === true, signal))
      : Promise.resolve()
    this.#track(async () => {
      try {
        await after
        await this.#settle(id, repo)
      } finally { this.#inflight.delete(id) }
    })
  }

  async reconcile(): Promise<void> {
    const { store } = this.#deps
    for (const row of store.list('workspace_snapshots')) {
      let current = row
      if (current.state === 'pending_before') {
        current = { ...current, state: 'failed', failure: { phase: 'before', code: 'host_restarted' } }
        await this.#put(current)
      }
      if (!beforeOnly(current) || store.get('executions', current.execution_id) !== undefined) continue
      const d = store.get('dispatches', current.dispatch_id)
      if (d === undefined || (d.state !== 'failed' && d.state !== 'cancelled')) continue
      if (d.failure_code === 'delivery_unknown') { this.onExecutionTerminal(current, { late: true }); continue }
      await this.#put({ ...withoutFailure(current), state: 'not_delivered', failure: { phase: 'before', code: d.failure_code ?? d.state } })
    }
  }

  async idle(): Promise<void> {
    while (this.#tracked.size > 0) {
      await Promise.allSettled(this.#tracked)
      await this.#queue.idle()
    }
  }

  close(): void {
    this.#closed = true
  }

  // ------------------------------------------------------------------ 内部

  async #before(d: Dispatch, executionId: string): Promise<void> {
    const base = { execution_id: executionId, dispatch_id: d.dispatch_id, ...(d.task_id === undefined ? {} : { task_id: d.task_id }) }
    const backend = this.#deps.backend()
    if (backend === undefined) { await this.#putBefore({ ...base, state: 'skipped_not_git', skip_reason: 'git_unavailable' }); return }
    // F015-CODE-011：定位也在前快照截止之内（从这里起算，含之后的排队与拍摄）。
    const budget = this.#deps.preTimeoutMs ?? PRE_SNAPSHOT_TIMEOUT_MS
    const deadline = Date.now() + budget
    const located = await this.#locateWithin(backend, workspaceOfDispatch(this.#deps, d), budget)
    if (located === 'timeout') { await this.#putBefore({ ...base, state: 'failed', failure: { phase: 'before', code: 'timeout', detail: `${budget}ms（定位仓库）` } }); return }
    const location = located
    if (!location.ok) { await this.#putBefore({ ...base, state: 'skipped_not_git', skip_reason: location.reason }); return }
    const repo = location.repo
    await this.#putBefore({ ...base, repo_key: repo.repoKey, workdir_rel: repo.workdirRel, worktree_root: repo.root, state: 'pending_before' })
    let startedAt: string | undefined
    const outcome = await this.#queue.run(repo.repoKey, async signal => {
      startedAt = this.#deps.now()
      return backend.snapshot(repo, { signal, label: `before:${executionId}` })
    }, { deadlineMs: Math.max(0, deadline - Date.now()) })
    const row = this.#get(executionId)
    if (row?.state !== 'pending_before') return // 期间已被结算（未交付）——不改写
    if (outcome.ok) {
      const at = startedAt ?? this.#deps.now()
      await this.#putBefore({ ...row, state: 'before_ok', before_tree: outcome.value.tree, before_at: at, window_start: at })
      return
    }
    const failure = outcome.reason === 'timeout' ? { code: 'timeout', detail: `${budget}ms` } : failureOf(outcome.error)
    await this.#putBefore({ ...row, state: 'failed', failure: { phase: 'before', ...failure } })
  }
  /**
   * 前快照阶段的落盘（F015-CODE-021）：前快照全程早于 handing_off，这期间派工若已不是 pending_start，就只可能是未交付结束
   * （撤销 / 启动中断）。撤销可能早于本行第一次落盘——那时 notDelivered 找不到行而跳过——所以每次落盘前复核，改记 not_delivered。
   */
  async #putBefore(row: WorkspaceSnapshotRecord): Promise<void> {
    const d = this.#deps.store.get('dispatches', row.dispatch_id)
    if (d !== undefined && d.state !== 'pending_start') {
      await this.#put({ ...withoutFailure(row), state: 'not_delivered', failure: { phase: 'before', code: d.failure_code ?? d.state } })
      return
    }
    await this.#put(row)
  }


  async #after(backend: SnapshotBackend, repo: RepoRef, executionId: string, late: boolean, signal: AbortSignal): Promise<void> {
    const row = this.#get(executionId)
    if (row?.state !== 'before_ok') return
    const limit = new AbortController()
    const timer = setTimeout(() => { limit.abort(new Error('post snapshot timeout')) }, this.#deps.postTimeoutMs ?? POST_SNAPSHOT_TIMEOUT_MS)
    signal.addEventListener('abort', () => { limit.abort(signal.reason) }, { once: true })
    try {
      const { tree } = await backend.snapshot(repo, { signal: limit.signal, label: `after:${executionId}` })
      const current = this.#get(executionId) ?? row
      await this.#put({ ...current, state: late ? 'late' : 'ok', after_tree: tree, after_at: this.#deps.now() })
    } catch (error) {
      const current = this.#get(executionId) ?? row
      const failure = limit.signal.aborted ? { code: 'timeout' } : failureOf(error)
      await this.#put({ ...current, state: 'failed', failure: { phase: 'after', ...failure } })
    } finally { clearTimeout(timer) }
  }

  async #settle(executionId: string, repo: RepoRef | undefined): Promise<void> {
    await this.#deps.waitIntake?.(executionId).catch(() => undefined)
    let row = this.#get(executionId)
    if (row === undefined || row.declared_settled_at !== undefined) return
    if (row.state === 'before_ok') {
      // 后快照没拍成（后端不在了）：如实记失败，交付件照样结算（走读盘落存）。
      row = { ...row, state: 'failed', failure: { phase: 'after', code: 'git_unavailable' } }
      await this.#put(row)
    }
    const results = this.#deps.settleDeclared === undefined ? [] : await this.#deps.settleDeclared(row, repo)
    // F015-CODE-007：依赖暂不可用（attachments 还没就绪）时如实记下结果但不定案——留给下一次终态出口（重启对账）重试，
    // 不能写下 declared_settled_at 让这批交付件从此不再结算。
    const transient = results.some(r => r.rejected === 'store_unavailable')
    if (transient) console.error(`[orkest] 执行 ${executionId} 的交付件结算未定案：attachments 暂不可用，下次对账重试`)
    const settled: WorkspaceSnapshotRecord = { ...row, ...(results.length === 0 ? {} : { declared_results: results }), ...(transient ? {} : { declared_settled_at: this.#deps.now() }) }
    await this.#put(settled)
    // F011 FR-013：任务分支与事件的 task_id 按其派工的有效任务（行上的 task_id 是创建时快照，只作审计）。
    const owner = this.#deps.store.get('dispatches', settled.dispatch_id)
    const taskId = owner === undefined ? undefined : effectiveTaskOf(owner, this.#deps.store.list('rooms'))
    if (results.length > 0 && taskId !== undefined) {
      this.#deps.emit?.({ execution_id: executionId, dispatch_id: settled.dispatch_id, task_id: taskId, snapshot_state: settled.state, declared_results: results })
    }
  }

  /**
   * 定位仓库，限时（F015-CODE-011）。只缓存确定的结论（找到了 / 不是仓库）；git_unavailable、超时等暂时性结果不缓存，
   * 下一次派工重新定位。
   */
  async #locateWithin(backend: SnapshotBackend, workspace: string, ms: number): Promise<BackendLocation | 'timeout'> {
    if (this.#locations?.backend !== backend) this.#locations = { backend, results: new Map() }
    const cache = this.#locations.results
    const cached = cache.get(workspace)
    if (cached !== undefined) return cached
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    // 计时竞速兜底：后端即使不理会取消信号，也不让交付等下去。
    const expired = new Promise<'timeout'>(resolve => { timer = setTimeout(() => { controller.abort(new Error('locate deadline')); resolve('timeout') }, ms) })
    try {
      const located = backend.locate(workspace, controller.signal).catch((error: unknown): BackendLocation => ({ ok: false, reason: 'git_unavailable', detail: failureOf(error).detail }))
      const result = await Promise.race([located, expired])
      if (result === 'timeout' || controller.signal.aborted) return 'timeout'
      if (result.ok || result.reason === 'no_repo') cache.set(workspace, result)
      return result
    } finally { clearTimeout(timer) }
  }


  /** 快照行 → 仓库引用：目录取行所属派工的记录（行里不存路径，派工是目录的唯一真相）。 */
  #repoOf(row: WorkspaceSnapshotRecord): RepoRef {
    return repoRefOfRow(this.#deps, row)
  }

  #get(executionId: string): WorkspaceSnapshotRecord | undefined {
    return this.#deps.store.get('workspace_snapshots', executionId)
  }

  async #put(row: WorkspaceSnapshotRecord): Promise<void> {
    await this.#deps.store.put('workspace_snapshots', row)
  }

  #track(work: () => Promise<void>): void {
    const p = work().catch((error: unknown) => { if (!this.#closed) console.error('[orkest] 工作区快照记录失败', error) })
    this.#tracked.add(p)
    void p.finally(() => { this.#tracked.delete(p) })
  }
}

/** 只有前快照阶段的行（还没交给执行器之前可能停在这里）。 */
function beforeOnly(row: WorkspaceSnapshotRecord): boolean {
  return row.state === 'pending_before' || row.state === 'before_ok' || (row.state === 'failed' && row.failure?.phase === 'before')
}

function withoutFailure(row: WorkspaceSnapshotRecord): WorkspaceSnapshotRecord {
  const { failure: _failure, ...rest } = row
  return rest
}
