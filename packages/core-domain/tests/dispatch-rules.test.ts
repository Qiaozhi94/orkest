/**
 * F004-CODE-012 / F062：派工规则只有一处实现——成员策略、专职检视会话、常规默认行为、主动停止、被验证对象，服务层各处都调这里。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  FRESH_MEMBER_MODES, WORK_MODES, defaultMemberIdOf, defaultRegularBehaviorOf, isDedicatedReviewerSession, isFreshMode,
  isStopRequested, memberPolicyOf, numberedMemberIdOf, participantRoleOf, reviewerMemberIdOf, subjectOf,
} from '../src/index.ts'

// F016 T004 / F062：执行与历史调研冷启动锁定；开发轨 verify 改走 reviewer，测试轨 verify 仍走 fresh_numbered（#36）。
test('memberPolicyOf 与 isFreshMode：开发轨 verify 走 reviewer，测试轨 verify / execute / research 走 fresh_numbered', () => {
  assert.deepEqual([...FRESH_MEMBER_MODES], ['research', 'execute'])
  assert.deepEqual(WORK_MODES.filter(isFreshMode), ['research', 'execute'])
  assert.equal(memberPolicyOf('verify'), 'reviewer')
  assert.equal(memberPolicyOf('verify', 'impl'), 'reviewer')
  assert.equal(memberPolicyOf('verify', 'test'), 'fresh_numbered')
  assert.equal(memberPolicyOf('execute'), 'fresh_numbered')
  assert.equal(memberPolicyOf('execute', 'test'), 'fresh_numbered')
  assert.equal(memberPolicyOf('research'), 'fresh_numbered')
  for (const m of ['discuss', 'implement', 'plan', 'rework', undefined] as const) assert.equal(memberPolicyOf(m), 'default', String(m))
})

test('F062：reviewerMemberIdOf 与 default/numbered 命名空间严格不交，participantRoleOf 存盘优先且兼容历史记录', () => {
  const room = 'rom_1'
  const combo = 'codex/cli-login/gpt-5/medium'
  const defId = defaultMemberIdOf(room, combo)
  const revId = reviewerMemberIdOf(room, combo)
  const numId = numberedMemberIdOf(room, combo, 'msg_1')
  assert.notEqual(defId, revId)
  assert.notEqual(revId, numId)
  assert.equal(participantRoleOf({ participant_id: defId, room_id: room, kind: 'agent', combo_ref: combo }), 'default')
  assert.equal(participantRoleOf({ participant_id: revId, room_id: room, kind: 'agent', combo_ref: combo }), 'reviewer')
  assert.equal(participantRoleOf({ participant_id: numId, room_id: room, kind: 'agent', combo_ref: combo }), 'numbered')
  assert.equal(participantRoleOf({ participant_id: numId, room_id: room, kind: 'agent', combo_ref: combo, role: 'reviewer' }), 'reviewer', '存盘 role 优先')
  assert.equal(participantRoleOf({ participant_id: 'usr_1', room_id: room, kind: 'user' }), undefined)
})

test('F062：isDedicatedReviewerSession 校验目标为专职检视成员且会话历史仅含 verify / session_summary', () => {
  const room = 'rom_1'
  const combo = 'codex/cli-login/gpt-5/medium'
  const rev = { room_id: room, target_participant_id: reviewerMemberIdOf(room, combo), combo_snapshot: { combo_ref: combo }, mode: 'verify' as const }
  assert.equal(isDedicatedReviewerSession(rev, []), true)
  assert.equal(isDedicatedReviewerSession(rev, [{ mode: 'verify' }, { mode: 'discuss', purpose: 'session_summary' }]), true)
  assert.equal(isDedicatedReviewerSession(rev, [{ mode: 'implement' }]), false, '混入常规实现派工即不隔离')
  assert.equal(isDedicatedReviewerSession({ ...rev, target_participant_id: defaultMemberIdOf(room, combo) }, []), false)
})

test('F062：defaultRegularBehaviorOf 仅从本 Room 非摘要常规派工派生，忽略 verify/execute/session_summary/proposed/cancelled/未提交失败', () => {
  const room = 'rom_1'
  const mk = (id: string, mode: 'discuss' | 'implement' | 'verify' | 'execute' | 'plan', min: number, over: Record<string, unknown> = {}) => ({
    dispatch_id: id, room_id: room, mode, state: 'settled' as const, purpose: undefined,
    created_at: `2026-12-19T00:${String(min).padStart(2, '0')}:00.000Z`,
    submitted_at: `2026-12-19T00:${String(min).padStart(2, '0')}:01.000Z`,
    ...over,
  })
  assert.equal(defaultRegularBehaviorOf([], room, 'discuss'), 'discuss')
  assert.equal(defaultRegularBehaviorOf([mk('v1', 'verify', 1), mk('e1', 'execute', 2)], room, 'implement'), 'implement')
  assert.equal(defaultRegularBehaviorOf([
    mk('i1', 'implement', 1),
    mk('v1', 'verify', 2),
    mk('s1', 'discuss', 3, { purpose: 'session_summary' }),
    mk('p1', 'discuss', 4, { state: 'proposed', submitted_at: undefined }),
    mk('c1', 'discuss', 5, { state: 'cancelled', submitted_at: undefined }),
    mk('f1', 'discuss', 6, { state: 'failed', submitted_at: undefined }),
  ], room, 'discuss'), 'implement')
  assert.equal(defaultRegularBehaviorOf([mk('i1', 'implement', 1), mk('d1', 'discuss', 2)], room, 'implement'), 'discuss')
  assert.equal(defaultRegularBehaviorOf([mk('p1', 'plan', 1)], room, 'discuss'), 'implement', '历史 plan 归一为 implement')
})

test('主动停止：stop operation 已登记或已结算（F003 Q-002）；没有或失败不算', () => {
  assert.deepEqual([undefined, 'pending', 'settled', 'failed'].map(s => isStopRequested(s as never)), [false, true, true, false])
})

test('被验证对象：交付后的 independence 优先，其次提交时的 subject_dispatch_id', () => {
  assert.equal(subjectOf({ independence: { verdict: 'independent', newSession: true, newParticipant: true, sameCombo: false, expanded: false, subjectDispatchId: 'a' }, subject_dispatch_id: 'b' }), 'a')
  assert.equal(subjectOf({ subject_dispatch_id: 'b' }), 'b')
  assert.equal(subjectOf({}), undefined)
})
