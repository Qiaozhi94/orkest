/**
 * F004-CODE-012：派工规则只有一处实现——一律新建参与者 / 会话的模式、主动停止、被验证对象，服务层各处都调这里。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { FRESH_MEMBER_MODES, isFreshMode, isStopRequested, subjectOf, WORK_MODES } from '../src/index.ts'

// F016 T004：执行冷启动锁定（ADR-0013 决策 3；「不得是实现方」由此兑现，F016 DOC-001）。
test('一律新建参与者与会话的模式：验证、并行调研、执行（spec FR-001；F016）', () => {
  assert.deepEqual([...FRESH_MEMBER_MODES], ['verify', 'research', 'execute'])
  assert.deepEqual(WORK_MODES.filter(isFreshMode), ['verify', 'research', 'execute'])
})

test('主动停止：stop operation 已登记或已结算（F003 Q-002）；没有或失败不算', () => {
  assert.deepEqual([undefined, 'pending', 'settled', 'failed'].map(s => isStopRequested(s as never)), [false, true, true, false])
})

test('被验证对象：交付后的 independence 优先，其次提交时的 subject_dispatch_id', () => {
  assert.equal(subjectOf({ independence: { verdict: 'independent', newSession: true, newParticipant: true, sameCombo: false, expanded: false, subjectDispatchId: 'a' }, subject_dispatch_id: 'b' }), 'a')
  assert.equal(subjectOf({ subject_dispatch_id: 'b' }), 'b')
  assert.equal(subjectOf({}), undefined)
})
