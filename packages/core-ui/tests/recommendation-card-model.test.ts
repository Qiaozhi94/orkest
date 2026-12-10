/**
 * F009 T016 / FR-002 / UX-003 / AC-001 — 推荐卡模型与动作执行器。
 *
 * - 两种形态：成员建议（卡头「来自成员 <父派工组合> 的建议」）/ 协调分析（「协调 · 由 <该次调用的载体> 分析」，无成员形象）；
 * - 待处理才有三个动作；已处理显示结果文案（过期灰化）；排期中的推荐交给排期行（不在卡上给动作）；
 * - suggest_downgrade 固定脚注；依据区给候选与排除原因；
 * - 动作执行器：每个意图一个幂等键，传输失败后重试沿用、成功或业务拒绝后清除；修改后确认只带组合 / 模式 / 指令。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createActionRunner, createIntentKeys } from '../src/client/views/task/action-model.ts'
import { recommendationCardOf } from '../src/client/views/task/recommendation-model.ts'

const parent = { dispatch_id: 'P', room_id: 'r', origin: 'user', target_participant_id: 'm1', combo_snapshot: { combo_label: 'Codex · gpt-5.6 high', model: 'gpt-5.6', effort: 'high' }, instruction: 'x', state: 'settled', created_at: '2026-09-26T08:00:00.000Z' }
const rec = (over: Record<string, unknown> = {}) => ({
  dispatch_id: 'R', room_id: 'r', origin: 'member_recommended', parent_dispatch_id: 'P', target_participant_id: 'm2', mode: 'verify', state: 'proposed',
  combo_snapshot: { combo_ref: 'claude-code/cli-login/claude-sonnet-4-5/high', combo_label: 'Claude Code · claude-sonnet-4-5 high' }, instruction: '（成员建议）需要验证',
  recommendation: { source: 'member', action: 'next_member', rule: 'member_handoff', reason: '实现已完成，适合独立验证', candidates: ['claude-code/cli-login/claude-sonnet-4-5/high'], excluded: [{ combo_ref: 'codex/cli-login/gpt-5-codex/medium', reason: '实现者本人' }] },
  created_at: '2026-09-26T08:05:00.000Z', ...over,
}) as never
const view = (over: Record<string, unknown> = {}) => ({ dispatches: [parent], coordinatorCalls: [], ...over }) as never

test('成员建议形态：卡头取父派工组合；目标 / 模式 / 理由 / 依据；待处理三个动作', () => {
  const c = recommendationCardOf(rec(), view(), [])
  assert.equal(c.form, 'member')
  assert.equal(c.header, '来自成员 Codex · gpt-5.6 high 的建议')
  // F033：行为「验证」改称「检视」
  assert.deepEqual([c.target, c.mode, c.reason], ['Claude Code · claude-sonnet-4-5 high', '检视', '实现已完成，适合独立验证'])
  assert.deepEqual(c.excluded, [{ combo: 'codex/cli-login/gpt-5-codex/medium', reason: '实现者本人' }])
  // F033 T043：确认改由输入框草稿发出，行上只留「拒绝」。
  assert.deepEqual(c.actions.map(a => a.action.kind), ['reject'])
  assert.equal(c.state, 'pending')
})

test('协调分析形态：卡头「协调 · 由 <载体> 分析」，载体取该次调用；卡头可切换载体；不出现成员形象', () => {
  const call = { id: 'C1', room_id: 'r', trigger: 'user_asked', initiated_by: 'user', carrier_combo_ref: 'dsh-native/deepseek/deepseek-v4/', outcome: 'recommended' }
  const c = recommendationCardOf(rec({ origin: 'coordinator_recommended', recommendation: { source: 'coordinator', coordinator_call_id: 'C1', action: 'next_member', rule: 'coordinator', reason: '换一族再看' } }), view({ coordinatorCalls: [call] }), [])
  assert.equal(c.form, 'coordinator')
  assert.equal(c.header, '协调 · 由 dsh · deepseek · deepseek-v4 分析')
  assert.equal(c.carrierComboRef, 'dsh-native/deepseek/deepseek-v4/')
  assert.doesNotMatch(c.header, /成员/u)
})

test('已处理：原样确认 / 修改后确认 / 拒绝 / 过期各有结果文案，无动作；过期灰化', () => {
  const outcome = (o: string, state = 'cancelled') => recommendationCardOf(rec({ state, recommendation_outcome: o }), view(), [])
  assert.deepEqual([outcome('accepted_as_is', 'submitted').outcomeText, outcome('accepted_modified', 'submitted').outcomeText, outcome('rejected').outcomeText, outcome('expired').outcomeText],
    ['已原样确认', '已修改后确认', '已拒绝', '已过期（任务状态已变）'])
  assert.equal(outcome('expired').muted, true)
  for (const o of ['accepted_as_is', 'rejected', 'expired']) assert.deepEqual(outcome(o).actions, [], o)
})

test('排期中的推荐（proposed + not_before）：卡上不给动作，交给排期行', () => {
  const c = recommendationCardOf(rec({ not_before: '2026-09-26T14:20:00.000Z', recommendation: { source: 'member', action: 'pause_until_quota', rule: 'member_handoff', reason: '额度用完' } }), view(), [])
  assert.equal(c.state, 'scheduled')
  assert.deepEqual(c.actions, [])
})

test('suggest_downgrade：不再带开发态脚注（BUG-20261017008），理由照常显示', () => {
  const c = recommendationCardOf(rec({ recommendation: { source: 'member', action: 'suggest_downgrade', rule: 'member_handoff', reason: '额度紧张' } }), view(), [])
  assert.equal('footnote' in c, false)
  assert.equal(c.reason, '额度紧张')
})

function fakeApi() {
  const calls: { name: string; args: unknown[] }[] = []
  let fail = 0
  const api = {
    confirm: async (...args: unknown[]) => { calls.push({ name: 'confirm', args }); if (fail-- > 0) throw new Error('网关断开'); return { dispatch_id: 'R' } },
    confirmModified: async (...args: unknown[]) => { calls.push({ name: 'confirmModified', args }); if (fail-- > 0) throw new Error('网关断开'); return { dispatch_id: 'R' } },
    reject: async (...args: unknown[]) => { calls.push({ name: 'reject', args }); return { ok: false, code: 'not_proposed', message: '这条推荐已经处理过了' } },
    cancelSchedule: async () => ({}), askCoordinator: async () => ({}), setRoomCarrier: async () => ({}), carriers: async () => [],
  }
  return { api, calls, failNext(n: number) { fail = n } }
}

test('执行器：传输失败 → transport 且保留幂等键；重试沿用同一键；成功后清除（下一次新意图换新键）', async () => {
  const f = fakeApi()
  let n = 0
  const runner = createActionRunner(f.api as never, () => `k${++n}`)
  f.failNext(1)
  assert.equal((await runner.run('card:R', { kind: 'confirm', dispatchId: 'R' })).kind, 'transport')
  assert.equal((await runner.run('card:R', { kind: 'confirm', dispatchId: 'R' })).kind, 'ok')
  assert.deepEqual(f.calls.map(c => (c.args[1] as { idempotencyKey: string }).idempotencyKey), ['k1', 'k1'])
  await runner.run('card:R', { kind: 'confirm', dispatchId: 'R' })
  assert.equal((f.calls[2]?.args[1] as { idempotencyKey: string } | undefined)?.idempotencyKey, 'k2', '成功后清除，新意图新键')
})

test('执行器：业务拒绝 → rejected（原样 message），清除幂等键；修改后确认只带三项', async () => {
  const f = fakeApi()
  const runner = createActionRunner(f.api as never, () => 'k')
  const out = await runner.run('card:R', { kind: 'reject', dispatchId: 'R' })
  assert.deepEqual(out.kind === 'rejected' ? [out.code, out.text] : [], ['not_proposed', '这条推荐已经处理过了'])
  await runner.run('card:R', { kind: 'confirm_modified', dispatchId: 'R', change: { mode: 'discuss', instruction: '先聊', extra: 1 } as never })
  assert.deepEqual(Object.keys(f.calls.at(-1)?.args[1] as object).sort(), ['idempotencyKey', 'instruction', 'mode'])
})

test('执行器：同一意图在飞时再次触发 → 不发第二次请求（按钮置为处理中）', async () => {
  const f = fakeApi()
  const runner = createActionRunner(f.api as never, () => 'k')
  const a = runner.run('card:R', { kind: 'confirm', dispatchId: 'R' })
  assert.equal(runner.inFlight('card:R'), true)
  const b = await runner.run('card:R', { kind: 'confirm', dispatchId: 'R' })
  assert.equal(b.kind, 'busy')
  await a
  assert.equal(f.calls.length, 1)
})

test('F009-CODE-013：传输失败后改了内容再提交 → 换新键（服务端不会重放首次 intent 吞掉新改动）；内容不变的重试仍沿用原键', async () => {
  const f = fakeApi()
  let n = 0
  const runner = createActionRunner(f.api as never, () => `k${++n}`)
  const keyAt = (i: number) => (f.calls[i]?.args[1] as { idempotencyKey: string } | undefined)?.idempotencyKey
  f.failNext(2)
  await runner.run('card:R:modify', { kind: 'confirm_modified', dispatchId: 'R', change: { mode: 'verify' } })
  await runner.run('card:R:modify', { kind: 'confirm_modified', dispatchId: 'R', change: { mode: 'discuss' } })
  await runner.run('card:R:modify', { kind: 'confirm_modified', dispatchId: 'R', change: { mode: 'discuss' } })
  assert.deepEqual([keyAt(0), keyAt(1), keyAt(2)], ['k1', 'k2', 'k2'])
})

test('F009-CODE-009：键表不随执行器重建丢失——协调命名空间重注入后，传输失败的重试仍沿用同一幂等键', async () => {
  const f = fakeApi()
  let n = 0
  const keys = createIntentKeys()
  f.failNext(1)
  await createActionRunner(f.api as never, () => `k${++n}`, keys).run('card:R', { kind: 'confirm', dispatchId: 'R' })
  const g = fakeApi()
  await createActionRunner(g.api as never, () => `k${++n}`, keys).run('card:R', { kind: 'confirm', dispatchId: 'R' })
  assert.equal((g.calls[0]?.args[1] as { idempotencyKey: string } | undefined)?.idempotencyKey, 'k1')
})
