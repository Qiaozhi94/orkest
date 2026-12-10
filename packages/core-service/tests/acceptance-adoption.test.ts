/**
 * F016 T011（`IR-004`, `DR-005`, `FR-004`, `AC-004`；design §3 `acceptance_reports`、§4 验收结论上报、§5「采纳判定接入」）。
 *
 * - 上报写 `acceptance_reports`（只追加，id 由 (能力, 来源 Acceptance id) 确定性派生，重复上报返回同一条）。
 * - 「验收通过」覆盖的派工判 `adopted`——**已按事件判过的（reworked / redirected）也改写**（Q-002「覆盖按事件推断的结果」）；
 *   覆盖粘滞：之后「验收不通过」不回落；「不通过」本身不改任何派工。插件从不写 Dispatch，只经这里。
 * - 不进采纳判定的行为（讨论、执行）与不属于该任务的派工不受影响。
 * - RoomView 带该任务的验收结论上报（时间线据此出验收结论事件行）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { CLAUDE, dispatchHarness } from './support/dispatch-harness.ts'

async function scenario() {
  const h = await dispatchHarness()
  const impl = await h.dispatched('m-1', '@claude 实现', [CLAUDE.comboRef])
  const d = h.f.store.get('dispatches', impl.dispatchId)!
  await h.f.store.put('dispatches', { ...d, state: 'settled', settled_at: d.submitted_at ?? d.created_at, adoption: 'reworked' })
  return { h, implId: impl.dispatchId }
}

test('验收通过：覆盖的派工改写为 adopted（含已判 reworked 的）；重复上报幂等', async () => {
  const { h, implId } = await scenario()
  const r = await h.dispatch.capability.reportAcceptance({ capabilityId: 'evidence', taskId: h.task.task_id, verdict: 'accepted', coveredDispatchIds: [implId], sourceAcceptanceId: 'acc_1' })
  assert.ok(!('ok' in r), JSON.stringify(r))
  assert.equal(h.f.store.get('dispatches', implId)?.adoption, 'adopted')
  const again = await h.dispatch.capability.reportAcceptance({ capabilityId: 'evidence', taskId: h.task.task_id, verdict: 'accepted', coveredDispatchIds: [implId], sourceAcceptanceId: 'acc_1' })
  assert.ok(!('ok' in again))
  assert.equal(again.id, r.id)
  assert.equal(h.f.store.list('acceptance_reports').length, 1)
})

test('粘滞：之后的「验收不通过」不回落，也不改任何派工', async () => {
  const { h, implId } = await scenario()
  await h.dispatch.capability.reportAcceptance({ capabilityId: 'evidence', taskId: h.task.task_id, verdict: 'accepted', coveredDispatchIds: [implId], sourceAcceptanceId: 'acc_1' })
  await h.dispatch.capability.reportAcceptance({ capabilityId: 'evidence', taskId: h.task.task_id, verdict: 'rejected', coveredDispatchIds: [], sourceAcceptanceId: 'acc_2' })
  assert.equal(h.f.store.get('dispatches', implId)?.adoption, 'adopted')
  assert.deepEqual(h.f.store.list('acceptance_reports').map(x => x.verdict).sort(), ['accepted', 'rejected'])
})

test('只覆盖本任务里进采纳判定的派工；任务不存在 → task_not_found', async () => {
  const { h, implId } = await scenario()
  const d = h.f.store.get('dispatches', implId)!
  await h.f.store.put('dispatches', { ...d, dispatch_id: 'dsp_talk', idempotency_key: 'dsp_talk', mode: 'discuss', adoption: 'pending' })
  await h.dispatch.capability.reportAcceptance({ capabilityId: 'evidence', taskId: h.task.task_id, verdict: 'accepted', coveredDispatchIds: ['dsp_talk', 'dsp_elsewhere'], sourceAcceptanceId: 'acc_3' })
  assert.equal(h.f.store.get('dispatches', 'dsp_talk')?.adoption, 'pending', '讨论不进采纳')
  const missing = await h.dispatch.capability.reportAcceptance({ capabilityId: 'evidence', taskId: 'tsk_nope', verdict: 'accepted', coveredDispatchIds: [], sourceAcceptanceId: 'acc_4' })
  assert.ok('ok' in missing && missing.ok === false && missing.code === 'task_not_found')
})

test('F016-CODE-029：上报带插件侧决定时刻，按它排序（重报的 reported_at 晚于决定）；不是时刻 → invalid_input', async () => {
  const { h, implId } = await scenario()
  // acc_2 后决定、先上报；acc_1 先决定、因上报失败后来才重报。
  await h.dispatch.capability.reportAcceptance({ capabilityId: 'evidence', taskId: h.task.task_id, verdict: 'rejected', coveredDispatchIds: [], sourceAcceptanceId: 'acc_2', decidedAt: '2026-10-09T08:00:02.000Z' })
  await h.dispatch.capability.reportAcceptance({ capabilityId: 'evidence', taskId: h.task.task_id, verdict: 'accepted', coveredDispatchIds: [implId], sourceAcceptanceId: 'acc_1', decidedAt: '2026-10-09T08:00:01.000Z' })
  const reports = h.dispatch.capability.acceptanceReportsOf(h.room.room_id)
  assert.deepEqual(reports.map(r => [r.source_acceptance_id, r.decided_at]), [['acc_1', '2026-10-09T08:00:01.000Z'], ['acc_2', '2026-10-09T08:00:02.000Z']])
  const bad = await h.dispatch.capability.reportAcceptance({ capabilityId: 'evidence', taskId: h.task.task_id, verdict: 'accepted', coveredDispatchIds: [], sourceAcceptanceId: 'acc_3', decidedAt: 'yesterday' })
  assert.ok('ok' in bad && bad.ok === false && bad.code === 'invalid_input')
})

test('F016-CODE-071：decidedAt 归一为 ISO-Z 落盘，非 ISO 写法与 ISO 时刻按时刻排序而不是按原串', async () => {
  const { h, implId } = await scenario()
  // 原串按字符串比较「Fri, …」>「2026-…」会排在后面；按时刻它更早。
  await h.dispatch.capability.reportAcceptance({ capabilityId: 'evidence', taskId: h.task.task_id, verdict: 'rejected', coveredDispatchIds: [], sourceAcceptanceId: 'acc_2', decidedAt: '2026-10-09T08:00:02.000Z' })
  await h.dispatch.capability.reportAcceptance({ capabilityId: 'evidence', taskId: h.task.task_id, verdict: 'accepted', coveredDispatchIds: [implId], sourceAcceptanceId: 'acc_1', decidedAt: 'Fri, 09 Oct 2026 08:00:01 GMT' })
  await h.dispatch.capability.reportAcceptance({ capabilityId: 'evidence', taskId: h.task.task_id, verdict: 'rejected', coveredDispatchIds: [], sourceAcceptanceId: 'acc_3', decidedAt: '2026-10-09T16:00:03+08:00' })
  const reports = h.dispatch.capability.acceptanceReportsOf(h.room.room_id)
  assert.deepEqual(reports.map(r => [r.source_acceptance_id, r.decided_at]), [
    ['acc_1', '2026-10-09T08:00:01.000Z'], ['acc_2', '2026-10-09T08:00:02.000Z'], ['acc_3', '2026-10-09T08:00:03.000Z'],
  ])
})

test('RoomView 投影带该任务的验收结论上报（时间线的验收结论事件行）', async () => {
  const { h, implId } = await scenario()
  await h.dispatch.capability.reportAcceptance({ capabilityId: 'evidence', taskId: h.task.task_id, verdict: 'accepted', coveredDispatchIds: [implId], sourceAcceptanceId: 'acc_1' })
  const reports = h.dispatch.capability.acceptanceReportsOf(h.room.room_id)
  assert.deepEqual(reports.map(r => [r.verdict, r.source_acceptance_id]), [['accepted', 'acc_1']])
})
