/**
 * Room 时间线的纯模型：把 RoomView（+ 乐观的 `pending_start` 行）排成界面要画的条目序列。
 *
 * 顺序规则：用户消息按 `seq`；每条消息后面紧跟它触发的 Dispatch（按创建时间）；没有来源消息的 Dispatch（成员 / 协调推荐、
 * 悬挂引用、乐观行先于推送到达）按创建时间插到消息块之间——晚于它的第一条消息之前（BUG-20260929005：原先一律排在末尾，
 * 推荐派工之后的新派工被挤到中间）。过期且未确认的推荐派工不进时间线（BUG-20260929012，记录照旧落盘）。
 * 在飞判定与 Core 同口径：非终态 Dispatch。
 * @module @qiaozhi/orkest-core-ui/client/timeline-model
 */
import type { Dispatch, ExecutionRef, LifecycleEvent, RoomMessage, RoomParticipant, RoomView } from '@qiaozhi/orkest-core-service/types'

export type TimelineEntry =
  | { readonly kind: 'message'; readonly message: RoomMessage; readonly fromUser: boolean }
  | { readonly kind: 'dispatch'; readonly dispatch: Dispatch; readonly execution?: ExecutionRef; readonly missing: readonly string[] }
  /** F016：验收结论事件行（Core 的验收结论上报；不是消息）。 */
  | { readonly kind: 'acceptance'; readonly report: NonNullable<RoomView['acceptanceReports']>[number] }
  /** F011（TR-002）：生命周期事件系统行（改目标、关闭 / 重新打开、归档 / 恢复、会话结束 / 恢复、转成任务）。 */
  | { readonly kind: 'lifecycle'; readonly event: LifecycleEvent }

const byCreated = (a: Dispatch, b: Dispatch): number => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.dispatch_id < b.dispatch_id ? -1 : 1)

/** 每个 Dispatch 的最新一次执行（`sequence` 最大）。 */
export function latestExecutions(executions: readonly ExecutionRef[]): ReadonlyMap<string, ExecutionRef> {
  const latest = new Map<string, ExecutionRef>()
  for (const e of executions) {
    const prev = latest.get(e.dispatch_id)
    if (prev === undefined || e.sequence > prev.sequence) latest.set(e.dispatch_id, e)
  }
  return latest
}

/** 某 Dispatch 在时间线事实里登记的缺失引用（悬挂引用状态）。 */
function missingOf(view: RoomView, dispatchId: string): readonly string[] {
  const out = new Set<string>()
  for (const fact of view.timeline) {
    if (fact.kind === 'dispatch' && fact.sourceKey.startsWith(`dispatch:${dispatchId}:`)) for (const m of fact.missing) out.add(m)
  }
  return [...out]
}

/** 过期且未确认的推荐派工：用户不关心，时间线不显示（BUG-20260929012；拒绝 / 已确认的照常显示）。 */
function hiddenRecommendation(d: Dispatch): boolean {
  return d.origin !== 'user' && d.confirmed_at === undefined && d.recommendation_outcome === 'expired' // F016：四种推荐来源
}

export function timelineOf(view: RoomView, optimistic: readonly Dispatch[] = []): readonly TimelineEntry[] {
  const users = new Set(view.participants.filter(p => p.kind === 'user').map(p => p.participant_id))
  const known = new Set(view.dispatches.map(d => d.dispatch_id))
  const dispatches = [...view.dispatches, ...optimistic.filter(d => !known.has(d.dispatch_id))].filter(d => !hiddenRecommendation(d)).sort(byCreated)
  const latest = latestExecutions(view.executions)
  const bySource = new Map<string, Dispatch[]>()
  const orphans: Dispatch[] = []
  const messageIds = new Set(view.messages.map(m => m.message_id))
  for (const d of dispatches) {
    if (d.source_message_id !== undefined && messageIds.has(d.source_message_id)) {
      const list = bySource.get(d.source_message_id) ?? []
      list.push(d)
      bySource.set(d.source_message_id, list)
    } else orphans.push(d)
  }
  const entry = (d: Dispatch): TimelineEntry => {
    const execution = latest.get(d.dispatch_id)
    return { kind: 'dispatch', dispatch: d, ...(execution === undefined ? {} : { execution }), missing: missingOf(view, d.dispatch_id) }
  }
  // 消息之间的「浮动」条目——无来源消息的派工、验收结论（F016）、生命周期事件（F011）——合成一条按时刻排序的队列，
  // 插在其后第一条消息之前，晚于全部消息的排末尾（F011-CODE-006：不按类别分批）。验收结论按插件侧决定时刻排（重报的
  // reported_at 晚于决定，F016-CODE-029；旧记录没有 decided_at 时取 reported_at）。同刻：派工 → 验收 → 生命周期事件，再按 id 稳定。
  const reportAt = (r: { readonly decided_at?: string; readonly reported_at: string }): string => r.decided_at ?? r.reported_at
  const floating: { readonly at: string; readonly rank: number; readonly id: string; readonly entry: () => TimelineEntry }[] = [
    ...orphans.map(d => ({ at: d.created_at, rank: 0, id: d.dispatch_id, entry: () => entry(d) })),
    ...(view.acceptanceReports ?? []).map(r => ({ at: reportAt(r), rank: 1, id: r.id, entry: (): TimelineEntry => ({ kind: 'acceptance', report: r }) })),
    ...(view.lifecycleEvents ?? []).map(e => ({ at: e.at, rank: 2, id: e.event_id, entry: (): TimelineEntry => ({ kind: 'lifecycle', event: e }) })),
  ].sort((a, b) => a.at.localeCompare(b.at) || a.rank - b.rank || a.id.localeCompare(b.id))
  const out: TimelineEntry[] = []
  let next = 0
  for (const message of [...view.messages].sort((a, b) => a.seq - b.seq)) {
    while (next < floating.length && (floating[next] as (typeof floating)[number]).at < message.created_at) out.push((floating[next++] as (typeof floating)[number]).entry())
    out.push({ kind: 'message', message, fromUser: users.has(message.author_participant_id) })
    for (const d of bySource.get(message.message_id) ?? []) out.push(entry(d))
  }
  while (next < floating.length) out.push((floating[next++] as (typeof floating)[number]).entry())
  return out
}

/** F011（TR-002）：生命周期事件系统行的文案。 */
export function lifecycleTextOf(event: Pick<LifecycleEvent, 'kind' | 'detail'>): string {
  const d = event.detail
  const parts = (base: string): string => {
    const extra = [(d.stopped?.length ?? 0) > 0 ? `停下 ${String(d.stopped?.length)} 个成员` : undefined, (d.voided?.length ?? 0) > 0 ? `作废 ${String(d.voided?.length)} 条推荐` : undefined].filter((x): x is string => x !== undefined)
    return [base, ...extra].join(' · ')
  }
  switch (event.kind) {
    case 'goal_changed': return `目标已修改（第 ${String(d.to ?? '?')} 版）`
    case 'task_closed': return parts('任务已关闭')
    case 'task_reopened': return '任务已重新打开'
    case 'task_archived': return parts('任务已归档')
    case 'task_restored': return d.lifecycle === 'closed' ? '任务已恢复（已关闭）' : '任务已恢复'
    case 'room_ended': return d.reason === 'task_lifecycle' ? '会话随任务结束' : parts('会话已结束')
    case 'room_reopened': return '会话随任务恢复'
    case 'room_linked': return '已转成任务'
  }
}

const TERMINAL_OBSERVED = new Set(['completed', 'failed', 'stopped', 'interrupted'])

/** 在飞 = 非终态 Dispatch（spec §5）；已交付的附带其最新执行。 */
export function inFlightOf(view: RoomView, optimistic: readonly Dispatch[] = []): readonly { dispatch: Dispatch; execution?: ExecutionRef }[] {
  const latest = latestExecutions(view.executions)
  const known = new Set(view.dispatches.map(d => d.dispatch_id))
  return [...view.dispatches, ...optimistic.filter(d => !known.has(d.dispatch_id))]
    .filter(d => d.state === 'pending_start' || d.state === 'submitted')
    .sort(byCreated)
    .map(d => {
      const execution = latest.get(d.dispatch_id)
      return execution === undefined ? { dispatch: d } : { dispatch: d, execution }
    })
}

export function isTerminalObserved(state: string | undefined): boolean {
  return state !== undefined && TERMINAL_OBSERVED.has(state)
}

/** 组合 ref 的执行器段（ref 第一段，URI 编码）。 */
export function executorOfComboRef(ref: string | undefined): string | undefined {
  if (ref === undefined) return undefined
  const first = ref.split('/')[0]
  try { return first === undefined || first.length === 0 ? undefined : decodeURIComponent(first) } catch { return undefined }
}

/** 成员的显示用组合：取该成员最近一次 Dispatch 的冻结快照（参与者记录只存 ref）。 */
export function comboOfParticipant(view: RoomView, participant: RoomParticipant): Readonly<Record<string, string>> | undefined {
  const mine = view.dispatches.filter(d => d.target_participant_id === participant.participant_id).sort(byCreated)
  return mine.at(-1)?.combo_snapshot
}
