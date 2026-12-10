/**
 * 上一次已交付的派工（F003 T009 的用例，F004 T010 删除过渡规则时随 `previousDeliveredDispatchOf` 迁来）。
 * 续派的会话由它选定；上下文增量改由 F004 的 in_session 判定（assemble-context.test.ts）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { isDeliveryUnknown, previousDeliveredDispatchOf } from '../src/index.ts'

const D = (id: string, target: string, at: number, source: string) =>
  ({ dispatch_id: id, target_participant_id: target, created_at: `2026-09-23T10:00:0${at}.000Z`, source_message_id: source })

test('上一次已交付：跳过被撤销 / start_interrupted / 同步拒绝（没有 ExecutionRef）的派工', () => {
  const dispatches = [D('d1', 'P', 1, 'm1'), D('d2', 'P', 2, 'm2'), D('d3', 'P', 3, 'm3'), D('dx', 'Q', 4, 'm3')]
  const executions = [{ dispatch_id: 'd1' }, { dispatch_id: 'dx' }]
  assert.equal(previousDeliveredDispatchOf('P', dispatches, executions)?.dispatch_id, 'd1')
  assert.equal(previousDeliveredDispatchOf('Q', dispatches, executions)?.dispatch_id, 'dx')
  assert.equal(previousDeliveredDispatchOf('Z', dispatches, executions), undefined)
})

test('上一次已交付：多个已交付派工时取最新的一次，与记录顺序无关（补测：变异存活项）', () => {
  const dispatches = [D('d2', 'P', 2, 'm2'), D('d1', 'P', 1, 'm1'), D('d3', 'P', 3, 'm3')]
  const executions = [{ dispatch_id: 'd1' }, { dispatch_id: 'd2' }]
  assert.equal(previousDeliveredDispatchOf('P', dispatches, executions)?.dispatch_id, 'd2')
  assert.equal(previousDeliveredDispatchOf('P', [...dispatches].reverse(), executions)?.dispatch_id, 'd2')
})

test('F037 AC-005：delivery_unknown 的派工没有 ExecutionRef，不算「上一次已交付」——续派仍取更早那次已交付派工', () => {
  const dispatches = [D('d1', 'P', 1, 'm1'), { ...D('d2', 'P', 2, 'm2'), state: 'failed', failure_code: 'delivery_unknown' }]
  assert.equal(previousDeliveredDispatchOf('P', dispatches, [{ dispatch_id: 'd1' }])?.dispatch_id, 'd1')
  assert.equal(previousDeliveredDispatchOf('P', dispatches.slice(1), []), undefined)
})

test('F037 AC-005：isDeliveryUnknown 只对 delivery_unknown 为真（start_interrupted / cancelled / 已结算 / 无失败码都为假）', () => {
  assert.equal(isDeliveryUnknown({ state: 'failed', failure_code: 'delivery_unknown' }), true)
  assert.equal(isDeliveryUnknown({ state: 'failed', failure_code: 'start_interrupted' }), false)
  assert.equal(isDeliveryUnknown({ state: 'failed', failure_code: 'interrupted' }), false)
  assert.equal(isDeliveryUnknown({ state: 'cancelled' }), false)
  assert.equal(isDeliveryUnknown({ state: 'settled' }), false)
})
