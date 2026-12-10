/**
 * F004 T007：验证派工的独立性判定（spec FR-004 / FR-005、AC-005 / AC-006；design §4）。
 *
 * 判据是「上下文是否隔离」（ADR-0008 §4）：扩大覆盖 → degraded（无论组合）；隔离且组合相同 → correlated；隔离且组合不同 → independent。
 * 只收窄不降级；协作元信息不是判定输入（AC-014）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { classifyIndependence, independenceOf } from '../src/index.ts'

const isolated = { newSession: true, newParticipant: true }

test('判定矩阵：组合 × 是否扩大', () => {
  assert.equal(classifyIndependence({ ...isolated, sameCombo: false, expanded: false }), 'independent')
  assert.equal(classifyIndependence({ ...isolated, sameCombo: true, expanded: false }), 'correlated')
  assert.equal(classifyIndependence({ ...isolated, sameCombo: false, expanded: true }), 'degraded')
  assert.equal(classifyIndependence({ ...isolated, sameCombo: true, expanded: true }), 'degraded')
})

test('没有隔离（不是新会话或不是新参与者）不可能 independent / correlated：一律 degraded（防御：正常路径由不变量拦在交付前）', () => {
  for (const facts of [{ newSession: false, newParticipant: true }, { newSession: true, newParticipant: false }]) {
    assert.equal(classifyIndependence({ ...facts, sameCombo: false, expanded: false }), 'degraded')
  }
})

test('independenceOf 带齐判定依据与被验证派工，供 F016 复核', () => {
  assert.deepEqual(independenceOf({ ...isolated, sameCombo: true, expanded: false, subjectDispatchId: 'dsp_impl' }), {
    verdict: 'correlated', newSession: true, newParticipant: true, sameCombo: true, expanded: false, subjectDispatchId: 'dsp_impl',
  })
})
