/**
 * F033 T062 / FR-018 / AC-018 — `orkestDispatch.acknowledgeFailure`：失败提示的「知道了」（D-024，BUG-20260929006）。
 *
 * 只对 failed 派工写 `failure_acknowledged_at`，经 `CoreStore.put`（静默失效清单 #11）；状态与失败码不改写；重复确认幂等、
 * 保留第一次的时间；非 failed → `not_failed`、不存在 → `dispatch_not_found`，都不抛、不写；重启后任务列表仍按已确认派生。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { taskList } from '@qiaozhi/orkest-core-domain'

import { CLAUDE, dispatchHarness } from './support/dispatch-harness.ts'
import { answered, delivered, reload } from './support/mode-harness.ts'

test('确认 failed 派工：只追加确认时间，状态与失败码不变；任务列表解除执行失败；重启后保持', async () => {
  const h = await dispatchHarness()
  try {
    const failed = await delivered(h, 'm-1', 'verify', [CLAUDE.comboRef], { subjectDispatchId: 'dsp_nope' })
    await h.dispatch.idle()
    assert.equal(reload(h, failed.dispatch_id).failure_code, 'missing_source')
    assert.equal(taskList(h.f.store.snapshot())[0]?.status, 'failed')
    const acked = await h.dispatch.acknowledgeFailure(failed.dispatch_id)
    assert.ok(!('ok' in acked))
    assert.deepEqual([acked.state, acked.failure_code], ['failed', 'missing_source'])
    assert.ok(acked.failure_acknowledged_at !== undefined)
    const row = taskList(h.f.store.snapshot())[0]
    assert.deepEqual([row?.status, row?.needsAttention], ['completed', false])
    const again = await h.restart()
    try {
      assert.equal(again.f.store.get('dispatches', failed.dispatch_id)?.failure_acknowledged_at, acked.failure_acknowledged_at)
      assert.deepEqual([taskList(again.f.store.snapshot())[0]?.status, taskList(again.f.store.snapshot())[0]?.needsAttention], ['completed', false])
    } finally { await again.f.close() }
  } finally { await h.f.close() }
})

test('重复确认幂等，保留第一次的时间', async () => {
  const h = await dispatchHarness()
  try {
    const failed = await delivered(h, 'm-1', 'verify', [CLAUDE.comboRef], { subjectDispatchId: 'dsp_nope' })
    await h.dispatch.idle()
    const first = await h.dispatch.acknowledgeFailure(failed.dispatch_id)
    h.f.tick(5_000)
    const second = await h.dispatch.acknowledgeFailure(failed.dispatch_id)
    assert.ok(!('ok' in first) && !('ok' in second))
    assert.equal(second.failure_acknowledged_at, first.failure_acknowledged_at)
  } finally { await h.f.close() }
})

test('非 failed → not_failed；不存在 → dispatch_not_found；都不写', async () => {
  const h = await dispatchHarness()
  try {
    const settled = await answered(h, 'm-1', 'implement', '好了。')
    const r = await h.dispatch.acknowledgeFailure(settled.dispatch_id)
    assert.ok('ok' in r && r.code === 'not_failed', JSON.stringify(r))
    assert.equal(reload(h, settled.dispatch_id).failure_acknowledged_at, undefined)
    const missing = await h.dispatch.acknowledgeFailure('dsp_nope')
    assert.ok('ok' in missing && missing.code === 'dispatch_not_found')
  } finally { await h.f.close() }
})
