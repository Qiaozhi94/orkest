/**
 * F018 T024 — 批量回复（spec FR-006 / IR-003；design §4「Core Service API」、§5.4）。
 *
 * - 预览：在队列内对待答账本拍快照（当前 Room 或全部任务），发一个 token 绑定这份清单；已有 operation 的项不进快照。
 * - 应答：只处理该 token 快照的子集，逐项进队列、经同一个队列内原语回送（依据 `batch`，ref = token），逐项校验
 *   「仍在待答账本里、同一执行、同一会话」，逐项回显结果与原因；**不补入快照之后出现的请求**（含红线卡）。
 * - token 只在进程内：重启后旧请求本就作废（design §5.3），旧 token 一律 `approval_batch_expired`。
 * - 快照有 TTL 与数量上限：预览满 `APPROVAL_BATCH_TTL_MS` 即作废，超过 `MAX_APPROVAL_BATCH_SNAPSHOTS` 先淘汰最旧的；
 *   过期或被淘汰的 token 同样 `approval_batch_expired`（时钟取 `deps.now()`，测试可注入）。
 */
import { randomUUID } from 'node:crypto'

import { DEFAULT_RED_LINES, approvalOperationIdOf, effectiveTaskOf, taskRedLines } from '@qiaozhi/orkest-core-domain'

import type { ApprovalLedger, PendingApproval } from './approval-ledger.ts'
import type {
  ApprovalBatchInput, ApprovalBatchItem, ApprovalBatchItemResult, ApprovalBatchPreview, ApprovalBatchResult, ApprovalBatchScope,
} from './approval-types.ts'
import { answerApprovalInQueue } from './control.ts'
import type { DispatchDeps, Rejection } from './dispatch-types.ts'
import type { SerialQueue } from './queue.ts'
import { reject } from './rejection.ts'

/** 快照有效期：确认框停留超过它就请用户重新发起批量（清单早已与待答账本脱节）。 */
export const APPROVAL_BATCH_TTL_MS = 10 * 60_000
/** 保留的快照数：用户确认框一次一个，留余量给并开的窗口；超出先淘汰最旧的。 */
export const MAX_APPROVAL_BATCH_SNAPSHOTS = 64

interface Snapshot {
  readonly items: ReadonlyMap<string, ApprovalBatchItem>
  /** 预览时刻（毫秒）。 */
  readonly takenAt: number
}

const keyOf = (executionId: string, requestId: string): string => JSON.stringify([executionId, requestId])

export class ApprovalBatches {
  private readonly deps: DispatchDeps
  private readonly queue: SerialQueue
  private readonly ledger: ApprovalLedger
  /** 按预览先后插入：Map 的迭代顺序即新旧顺序。 */
  private readonly snapshots = new Map<string, Snapshot>()

  constructor(deps: DispatchDeps, queue: SerialQueue, ledger: ApprovalLedger) {
    this.deps = deps
    this.queue = queue
    this.ledger = ledger
  }

  preview(scope: ApprovalBatchScope): Promise<ApprovalBatchPreview> {
    return this.queue.run(async () => {
      const roomId = 'roomId' in scope ? scope.roomId : undefined
      const taskIds = 'taskIds' in scope && scope.taskIds !== undefined ? new Set(scope.taskIds) : undefined
      const itemKeys = scope.items !== undefined ? new Set(scope.items.map(i => keyOf(i.executionId, i.requestId))) : undefined
      const items = this.current().filter(i => {
        if (roomId !== undefined && i.roomId !== roomId) return false
        if (taskIds !== undefined && (i.taskId === undefined || !taskIds.has(i.taskId))) return false
        if (itemKeys !== undefined && !itemKeys.has(keyOf(i.executionId, i.requestId))) return false
        return true
      })
      const token = `apb_${randomUUID().replaceAll('-', '')}`
      const now = this.clock()
      this.prune(now)
      this.snapshots.set(token, { items: new Map(items.map(i => [keyOf(i.executionId, i.requestId), i])), takenAt: now })
      for (const old of this.snapshots.keys()) { if (this.snapshots.size <= MAX_APPROVAL_BATCH_SNAPSHOTS) break; this.snapshots.delete(old) }
      return { ok: true, token, items }
    })
  }

  /**
   * 当前待答项（全部任务与独立会话），不拍快照、不发 token。预览在队列内经它取清单；F044 收件箱（IR-001）在队列外读同一份，
   * 两边来源与字段一致。
   */
  current(): ApprovalBatchItem[] {
    return this.ledger.list().map(p => this.itemOf(p)).filter((i): i is ApprovalBatchItem => i !== undefined)
  }

  async answer(input: ApprovalBatchInput): Promise<ApprovalBatchResult | Rejection> {
    this.prune(this.clock())
    const snapshot = typeof input.token === 'string' ? this.snapshots.get(input.token)?.items : undefined
    if (snapshot === undefined) return reject('approval_batch_expired', '这份批量清单已失效：请重新发起批量')
    if ((input.decision !== 'allow' && input.decision !== 'deny') || !Array.isArray(input.items)) return reject('invalid_input', '批量应答需要清单与「允许 / 拒绝」决定')
    const results: ApprovalBatchItemResult[] = []
    for (const wanted of input.items) {
      const item = snapshot.get(keyOf(String(wanted?.executionId), String(wanted?.requestId)))
      if (item === undefined) {
        results.push({ executionId: String(wanted?.executionId), requestId: String(wanted?.requestId), outcome: 'not_in_snapshot', message: '不在确认时的清单里，未应答' })
        continue
      }
      results.push(await this.queue.run(() => this.answerOne(item, input.decision, input.token)))
    }
    return { ok: true, results }
  }

  private clock(): number {
    return Date.parse(this.deps.now())
  }

  /** 清掉满 TTL 的快照（时钟回拨时不算过期，交给数量上限兜底）。 */
  private prune(now: number): void {
    for (const [token, s] of this.snapshots) if (now - s.takenAt >= APPROVAL_BATCH_TTL_MS) this.snapshots.delete(token)
  }

  /** 队列内：经同一原语逐项回送，把拒绝码翻成逐项原因。 */
  private async answerOne(item: ApprovalBatchItem, decision: 'allow' | 'deny', token: string): Promise<ApprovalBatchItemResult> {
    const base = { executionId: item.executionId, requestId: item.requestId }
    const r = await answerApprovalInQueue(this.deps, this.ledger, {
      executionId: item.executionId, requestId: item.requestId, decision, basis: { kind: 'batch', ref: token, ...this.askOf(item) }, expectSessionId: item.sessionId,
    })
    if (r.ok) return { ...base, outcome: r.repeated ? 'already_answered' : 'answered', decision: r.decision, operationId: r.operationId }
    if (r.code === 'approval_not_pending') return { ...base, outcome: this.changed(item) ? 'execution_changed' : 'expired', message: r.message }
    return { ...base, outcome: 'rejected', message: r.message }
  }

  private askOf(item: ApprovalBatchItem): { ask_reason?: string; red_line_id?: string } {
    return { ...(item.askReason === undefined ? {} : { ask_reason: item.askReason }), ...(item.redLineId === undefined ? {} : { red_line_id: item.redLineId }) }
  }

  /** 该会话上已有比快照那次更新的执行：「已换执行」，否则只是过期（执行结束 / 已被应答之外的作废）。 */
  private changed(item: ApprovalBatchItem): boolean {
    const executions = this.deps.store.list('executions').filter(e => e.executor_session_id === item.sessionId)
    const original = executions.find(e => e.execution_id === item.executionId)
    return executions.some(e => e.execution_id !== item.executionId && (original === undefined || (e.started_at ?? '') >= (original.started_at ?? '')))
  }

  /** 待答项 → 快照项；执行 / 派工已不在、或已有 operation（被应答过）的不进快照。 */
  private itemOf(p: PendingApproval): ApprovalBatchItem | undefined {
    const { store, operations } = this.deps
    if (store.get('executions', p.executionId) === undefined) return undefined
    const dispatch = store.get('dispatches', p.dispatchId)
    if (dispatch === undefined) return undefined
    if (operations.get(approvalOperationIdOf(p.executionId, p.requestId)) !== undefined) return undefined
    const taskId = effectiveTaskOf(dispatch, store.list('rooms')) // F011 FR-013：有效任务
    const task = taskId === undefined ? undefined : store.get('tasks', taskId)
    const redLineId = p.ask?.red_line_id
    const redLineLabel = redLineId === undefined ? undefined : (task === undefined ? DEFAULT_RED_LINES : taskRedLines(task)).find(l => l.id === redLineId)?.label
    return {
      executionId: p.executionId, sessionId: p.sessionId, requestId: p.requestId, dispatchId: p.dispatchId, roomId: dispatch.room_id,
      ...(taskId === undefined ? {} : { taskId }), ...(p.subject === undefined ? {} : { subject: p.subject }),
      ...(p.ask === undefined ? {} : { askReason: p.ask.reason }), ...(redLineId === undefined ? {} : { redLineId }),
      ...(redLineLabel === undefined ? {} : { redLineLabel }), combo: { ...dispatch.combo_snapshot },
    }
  }
}
