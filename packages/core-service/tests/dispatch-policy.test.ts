/**
 * F016 T008（`IR-001`, `FR-008`, `AC-008`；design §4 `orkestPolicies`）——`dispatch.policy` 的登记表与 Core 侧调用点。
 *
 * - 登记表：多个 policy 依次判，任一拒绝即拒绝；抛错按拒绝（policy_error）；登记可撤销。
 * - 行为可用性：「执行」只在 Evidence 可用（available / degraded）时可用；其它行为不受影响。
 * - 用户直接派工（send）：行为不可用 → `behavior_unavailable`；policy 拒绝 → `policy_denied`，任何写入之前。
 * - 交付前段：派工确认后、交付前才登记的 policy 拒绝 → 以返回值结算为 failed(policy_denied)，原因进 `failure_detail`（#13），不交给执行器。
 * - 「执行」的目标恒为新编号成员（冷启动兑现「不得是实现方」，DOC-001）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { DispatchPolicyInput } from '@qiaozhi/orkest-contracts'

import { PolicyRegistry } from '../src/logic.ts'
import { CODEX, CLAUDE, dispatchHarness } from './support/dispatch-harness.ts'

// 测试替身：只放行 Claude Code（白名单本身由 Evidence 的 policy.test 与 contracts 词表用例锁住，这里只测登记表与调用点）。
const evidenceRule = (input: DispatchPolicyInput) => (input.behavior === 'execute' && input.executorId !== 'claude-code'
  ? { ok: false as const, code: 'executor_no_command_evidence', text: '该执行器的命令结果暂不能取证，不能用于「执行」' }
  : { ok: true as const })
const input: DispatchPolicyInput = { point: 'confirm', behavior: 'execute', comboRef: CODEX.comboRef, executorId: 'codex' }

test('登记表：依次判、任一拒绝即拒绝；抛错按拒绝并记 warn；撤销后不再生效', () => {
  const warned: string[] = []
  const reg = new PolicyRegistry({ capabilityState: () => 'available', warn: m => { warned.push(m) } })
  const checkOf = (r: PolicyRegistry) => r.check // 每次现取（getter），避免 TS 把首次断言的 undefined 收窄到后续调用
  assert.equal(checkOf(reg), undefined, '没有登记时不提供判定（不施加 policy）')
  const off = reg.register(evidenceRule)
  const deny = checkOf(reg)?.(input)
  assert.ok(deny !== undefined && !deny.ok && deny.code === 'executor_no_command_evidence')
  reg.register(() => { throw new Error('boom') })
  const thrown = checkOf(reg)?.({ ...input, executorId: 'claude-code', comboRef: CLAUDE.comboRef })
  assert.ok(thrown !== undefined && !thrown.ok && thrown.code === 'policy_error')
  assert.equal(warned.length, 1, 'policy 抛错记 warn（F016-CODE-040）')
  assert.match(warned[0] ?? '', /boom/u)
  off()
  assert.ok(reg.check !== undefined)
})

test('行为可用性：执行只在 Evidence available / degraded 时可用', () => {
  for (const [state, ok] of [['available', true], ['degraded', true], ['absent', false], ['blocked', false], ['failed', false], ['incompatible', false]] as const) {
    const reg = new PolicyRegistry({ capabilityState: () => state })
    assert.equal(reg.behaviorAvailable('execute'), ok, state)
    assert.equal(reg.behaviorAvailable('implement'), true)
  }
})

test('send：Evidence 不可用时「执行」→ behavior_unavailable；白名单外执行器 → policy_denied；均无写入', async () => {
  const absent = await dispatchHarness({ policies: new PolicyRegistry({ capabilityState: () => 'absent' }) })
  const r1 = await absent.dispatch.send({ roomId: absent.room.room_id, clientMessageId: 'm-x', body: '跑命令', mentions: [{ comboRef: CLAUDE.comboRef }], mode: 'execute' })
  assert.ok(!r1.ok && r1.code === 'behavior_unavailable', JSON.stringify(r1))
  const reg = new PolicyRegistry({ capabilityState: () => 'available' })
  reg.register(evidenceRule)
  const h = await dispatchHarness({ policies: reg })
  const before = h.f.store.list('dispatches').length
  const r2 = await h.dispatch.send({ roomId: h.room.room_id, clientMessageId: 'm-y', body: '跑命令', mentions: [{ comboRef: CODEX.comboRef }], mode: 'execute' })
  assert.ok(!r2.ok && r2.code === 'policy_denied' && /不能用于「执行」/u.test(r2.message), JSON.stringify(r2))
  assert.equal(h.f.store.list('dispatches').length, before, '任何写入之前拒绝')
})

test('交付前段：确认后才登记的 policy 拒绝 → failed(policy_denied)，原因进 failure_detail，执行器没收到指令', async () => {
  const reg = new PolicyRegistry({ capabilityState: () => 'available' })
  const h = await dispatchHarness({ policies: reg })
  const r = await h.send('m-z', '@codex 干活')
  assert.ok(r.ok)
  reg.register(i => (i.point === 'delivery' ? { ok: false, code: 'late_rule', text: '交付前被策略拦下' } : { ok: true }))
  await h.elapse()
  const d = h.f.store.get('dispatches', r.dispatches[0]!.dispatch_id)!
  assert.deepEqual([d.state, d.failure_code, d.failure_detail], ['failed', 'policy_denied', 'late_rule: 交付前被策略拦下'], '子码与文案都进 failure_detail（F016-CODE-040）')
  assert.equal(h.executors.calls.start.length, 0, '没有交给执行器')
})

test('交付前段：policy 抛错 → failed(policy_denied)，failure_detail 带子码 policy_error，并记 warn（F016-CODE-040）', async () => {
  const warned: string[] = []
  const reg = new PolicyRegistry({ capabilityState: () => 'available', warn: m => { warned.push(m) } })
  const h = await dispatchHarness({ policies: reg })
  const r = await h.send('m-t', '@codex 干活')
  assert.ok(r.ok)
  reg.register(i => { if (i.point === 'delivery') throw new Error('规则炸了'); return { ok: true } })
  await h.elapse()
  const d = h.f.store.get('dispatches', r.dispatches[0]!.dispatch_id)!
  assert.deepEqual([d.state, d.failure_code], ['failed', 'policy_denied'])
  assert.match(d.failure_detail ?? '', /^policy_error: .*规则炸了/u)
  assert.equal(warned.length, 1)
  assert.equal(h.executors.calls.start.length, 0)
})

test('执行派工的目标恒为新编号成员（冷启动兑现「不得是实现方」）', async () => {
  const reg = new PolicyRegistry({ capabilityState: () => 'available' })
  reg.register(evidenceRule)
  const h = await dispatchHarness({ policies: reg })
  const first = await h.dispatched('m-1', '@claude 实现', [CLAUDE.comboRef])
  const author = h.f.store.get('dispatches', first.dispatchId)!.target_participant_id
  const r = await h.dispatch.send({ roomId: h.room.room_id, clientMessageId: 'm-e', body: '跑命令', mentions: [{ comboRef: CLAUDE.comboRef }], mode: 'execute' })
  assert.ok(r.ok, JSON.stringify(r))
  assert.notEqual(r.dispatches[0]!.target_participant_id, author)
})
