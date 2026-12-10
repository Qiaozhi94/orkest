/**
 * F018 T020 — 逐请求的待答账本（spec FR-006；design §2「待答账本」、§5.4）。
 *
 * - 按 `execution_id` 记尚未应答的 `requestId` 与其调用摘要；收到 `approval_request` 登记，应答成功或执行结束时移除。
 * - 执行的 `waiting_approval` 由「账本非空」派生：Codex 每答一张就发一次 `running`，仍有待答项时不得据此改成 `running`。
 * - 进程内状态，不跨重启（design §5.3）：重启作废旧审批请求，不重新判定、不重发。
 * - 键含 `execution_id`：原生 requestId 只在单个 CLI 进程内唯一，续派后同一会话会重新从小号发请求，新旧执行互不串号。
 * - F044 IR-001：每次实际增删改都发 `onChange`（账本不经存储；同一执行第二条审批、CLI 侧了结一条时存储都不写，收件箱流靠它推送）。
 */
import type { ApprovalSubject } from '@qiaozhi/orkest-contracts'
import type { ApprovalAskReason } from '@qiaozhi/orkest-core-domain'

import { ChangeSignal } from './change-stream.ts'

/** 判定为「等人」时的原因（审批卡的来问原因、人工应答写进依据）。 */
export interface PendingAsk {
  readonly reason: ApprovalAskReason
  readonly red_line_id?: string
}

export interface PendingApproval {
  readonly executionId: string
  readonly dispatchId: string
  readonly sessionId: string
  readonly requestId: string
  /** 登记时刻（ISO）；批量预览按它排序。 */
  readonly receivedAt: string
  readonly subject?: ApprovalSubject
  readonly ask?: PendingAsk
}

export class ApprovalLedger {
  private readonly byExecution = new Map<string, Map<string, PendingApproval>>()
  private readonly changes = new ChangeSignal()

  /** F044 IR-001：账本变化（登记、判定原因、移除、了结、作废）时通知；返回退订函数。 */
  onChange(listener: () => void): () => void {
    return this.changes.subscribe(listener)
  }

  /** 登记一条待答项（同一请求重复登记保留先到的那条：事件重投不改写登记时刻）。 */
  add(item: PendingApproval): void {
    let pending = this.byExecution.get(item.executionId)
    if (pending === undefined) { pending = new Map(); this.byExecution.set(item.executionId, pending) }
    if (pending.has(item.requestId)) return
    pending.set(item.requestId, item)
    this.changes.notify()
  }

  /** 记下自动判定的结论（等人的原因）。 */
  markAsk(executionId: string, requestId: string, ask: PendingAsk): void {
    const item = this.get(executionId, requestId)
    if (item === undefined) return
    this.byExecution.get(executionId)!.set(requestId, { ...item, ask })
    this.changes.notify()
  }

  get(executionId: string, requestId: string): PendingApproval | undefined {
    return this.byExecution.get(executionId)?.get(requestId)
  }

  remove(executionId: string, requestId: string): void {
    const pending = this.byExecution.get(executionId)
    if (pending === undefined || !pending.delete(requestId)) return
    if (pending.size === 0) this.byExecution.delete(executionId)
    this.changes.notify()
  }

  /**
   * 该调用已有结果（`tool_result` 到达）：对应的请求已在 CLI 侧了结（被 Orkest 应答，或被 CLI / 本机钩子先行处理），
   * 移出账本——否则执行永远停在 `waiting_approval`、卡片点了也送不到。
   */
  settleCall(executionId: string, callId: string): void {
    const pending = this.byExecution.get(executionId)
    if (pending === undefined) return
    const before = pending.size
    for (const [requestId, item] of pending) if (item.subject?.call_id === callId) pending.delete(requestId)
    if (pending.size === 0) this.byExecution.delete(executionId)
    if (pending.size !== before) this.changes.notify()
  }

  /** 执行结束：它的待答项随之作废。 */
  clear(executionId: string): void {
    if (this.byExecution.delete(executionId)) this.changes.notify()
  }

  /** 该执行的待答项数（`waiting_approval` 的派生依据）。 */
  size(executionId: string): number {
    return this.byExecution.get(executionId)?.size ?? 0
  }

  /** 全部待答项，按登记先后。 */
  list(): PendingApproval[] {
    const all = [...this.byExecution.values()].flatMap(m => [...m.values()])
    return all.sort((a, b) => (a.receivedAt < b.receivedAt ? -1 : a.receivedAt > b.receivedAt ? 1 : 0))
  }
}
