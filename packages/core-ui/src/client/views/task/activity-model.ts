/**
 * F009 T019 / T022 — 活动事实的一句话文案与活动副栏（spec FR-001「现在」、FR-007 活动副栏）。
 *
 * 活动事实（F003 `activityFacts`）只带稳定的 `sourceKey`（`msg:` / `dispatch:<id>:<state>` / `exec:<id>:<observed>` / `op:` / `op:<id>:revoked`）
 * 与时刻，没有文案；这里按类别与状态给一句话，派工带成员组合名。认不出的状态给通用文案，不编造细节。
 * @module @qiaozhi/orkest-core-ui/client/views/task/activity-model
 */
import type { ActivityFact, RoomView } from '@qiaozhi/orkest-core-service/types'

import { OBSERVED_COPY } from '../../copy.ts'

const DISPATCH_STATE_TEXT: Readonly<Record<string, string>> = {
  pending_start: '启动中', submitted: '已指派', settled: '派工完成', failed: '派工失败 / 中断', cancelled: '已撤销',
}

export function factTextOf(fact: ActivityFact, view: Pick<RoomView, 'dispatches'> & Partial<Pick<RoomView, 'executions'>>): string {
  const [head, id, state] = fact.sourceKey.split(':')
  if (fact.kind === 'message' || head === 'msg') return '发出消息'
  if (fact.kind === 'dispatch' || head === 'dispatch') {
    if (state === 'proposed') return '新推荐'
    const d = view.dispatches.find(x => x.dispatch_id === id)
    const who = d?.combo_snapshot.combo_label ?? '成员'
    // BUG-20261017017：推荐（proposed）被取代或作废时落 cancelled——不是用户撤销的。
    if (state === 'cancelled' && d?.recommendation !== undefined) return `给 ${who} 的建议已作废`
    return `${who} ${DISPATCH_STATE_TEXT[state ?? ''] ?? '派工有变化'}`
  }
  if (fact.kind === 'execution' || head === 'exec') {
    // BUG-20261017017：写明是谁的执行。
    const dispatchId = view.executions?.find(e => e.execution_id === id)?.dispatch_id
    const who = view.dispatches.find(x => x.dispatch_id === dispatchId)?.combo_snapshot.combo_label
    const what = OBSERVED_COPY[state ?? ''] ?? '状态有变化'
    return who === undefined ? `执行 · ${what}` : `${who} ${what}`
  }
  // F007-CODE-020：已送达的引导事后被执行器拒收。
  if (head === 'op' && state === 'revoked') return '引导未送达（成员拒收）'
  return '操作'
}

/** BUG-20261017017：说不出是什么的操作事实（`op:<id>`）不进活动副栏与概览「现在」——一行「操作」对用户没有信息。 */
export function isInformativeFact(fact: ActivityFact): boolean {
  const [head, , state] = fact.sourceKey.split(':')
  return !(head === 'op' && state !== 'revoked')
}

export interface ActivityLine {
  readonly key: string
  readonly at: string
  readonly text: string
}

/**
 * 活动副栏：主 Room 的活动事实按时间倒序（spec FR-007）。投影 `roomTimeline` 已按「时间 + 生命周期次序」升序排好
 * （同一时刻消息先于它触发的派工），这里只反转，不另立排序——按 sourceKey 排会把同一时刻的「发出消息」排错位（e2e 实测）。
 */
export function activityOf(view: Pick<RoomView, 'timeline' | 'dispatches'> & Partial<Pick<RoomView, 'executions'>>): readonly ActivityLine[] {
  return [...view.timeline].reverse().filter(isInformativeFact).map(f => ({ key: f.sourceKey, at: f.at, text: factTextOf(f, view) }))
}
