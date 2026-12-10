/**
 * F005 T022 / FR-008 / AC-007 — 并行组汇合接线（design §5「仲裁」；DOC-064 / 068）。批量场景：三成员同批。
 *
 * - 组内全部终态才仲裁；单个成员结算时不落推荐（落推荐按「并行组」让路）；
 * - K = 1 → 合并为一条推荐（rule = arbitration_merge、父派工 = 组内最早的 settled 派工，失败成员不作父派工）；
 * - 合并重新校验不通过 → 参与合并的建议先改记 lapsed；
 * - K ≥ 2 → 一次 conflict 协调调用（group_id、subject、按展示顺序送出的建议）；K = 0 全体额度不可用 → 整组一次 ④；
 * - 全员 failed / cancelled → 不仲裁、不调协调者；重跑与并发通知都只落一次。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { coordinatorCallIdOf, executionIdOf, recommendationDispatchIdOf } from '@qiaozhi/orkest-core-domain'
import type { Dispatch } from '@qiaozhi/orkest-core-domain'

import { CoordinatorService, GroupArbitration } from '../src/logic.ts'
import type { ComboFact, NativeCarrier } from '../src/logic.ts'
import { CLAUDE, CODEX, DEFAULT_FACTS, ZCODE, at, dispatchHarness } from './support/dispatch-harness.ts'
import { executionOf, reload } from './support/mode-harness.ts'

type H = Awaited<ReturnType<typeof dispatchHarness>>
const ZFACT: ComboFact = { comboRef: ZCODE.comboRef, label: 'zcode', available: true, rateLimits: false }

async function harness(initial: readonly ComboFact[] = [...DEFAULT_FACTS, ZFACT], attach = true) {
  let facts = initial
  const h = await dispatchHarness({ f005: { facts: () => facts } })
  const llmCalls: string[] = []
  const route = { provider: 'deepseek', model: 'v4' }
  const llm: NativeCarrier = { routes: async () => ({ routes: [route], unlisted: [] }), defaultRoute: async () => route, recommend: async input => { llmCalls.push(input.prompt); return { toolArgs: { action: 'done', reason: 'r' } } } }
  const comboFacts = async () => facts
  const coordinator = new CoordinatorService({ ...h.f, comboFacts, executors: h.executors, llm }, h.dispatch)
  const armed: Dispatch[] = []
  const groups = new GroupArbitration({ ...h.f, comboFacts, propose: i => h.dispatch.propose(i), runSystemCall: r => coordinator.runSystemCall(r), onProposed: d => { armed.push(d) } })
  if (attach) h.dispatch.onTerminal(async d => { await groups.onMemberTerminal(d) })
  return { h, groups, llmCalls, armed, setFacts: (next: readonly ComboFact[]) => { facts = next } }
}

/**
 * 一条消息派给多个组合（并行组），全部交付。F033：用讨论派——讨论节点的出边允许结束与交给任一行为，仲裁机制的用例
 * 不受「实现之后只能检视」的出边限制（出边校验另见 core-domain `handoff-rules.test.ts`）。
 */
async function group(h: H, id: string, refs: readonly string[]): Promise<Dispatch[]> {
  const r = await h.dispatch.send({ roomId: h.room.room_id, clientMessageId: id, body: `@多位 ${id}`, mentions: refs.map(comboRef => ({ comboRef })), mode: 'discuss' })
  assert.ok(r.ok)
  await h.elapse()
  return r.dispatches.map(d => reload(h, d.dispatch_id))
}

async function suggest(h: H, d: Dispatch, args: Record<string, unknown>): Promise<void> {
  await h.executors.hostToolRegistration!.onCall({ executionId: executionIdOf(d.dispatch_id), toolName: 'handoff', callSeq: 1, args, via: 'callback' })
}

async function settle(h: H, d: Dispatch): Promise<void> {
  const exec = executionOf(h, d.dispatch_id)!
  h.executors.writeTurn(exec.executor_session_id, exec.execution_id, 'completed', '好了。')
  await h.emit(exec.executor_session_id, { kind: 'turn_completed', ...at() })
  await h.dispatch.idle()
}

async function fail(h: H, d: Dispatch): Promise<void> {
  const exec = executionOf(h, d.dispatch_id)!
  await h.emit(exec.executor_session_id, { kind: 'error', code: 'protocol', message: 'boom', ...at() })
  await h.dispatch.idle()
}

const verifyBy = (combo: string, instruction: string) => ({ action: 'next_member', combo_ref: combo, mode: 'verify', instruction, reason: 'r' })
const proposed = (h: H) => h.f.store.list('dispatches').filter(d => d.state === 'proposed')

test('三成员同批 K = 1：组内全部终态后合并为一条推荐；中途不落；父派工 = 组内最早的 settled 派工（最早的那个失败了）', async () => {
  const { h, armed } = await harness()
  try {
    const [a, b, c] = await group(h, 'm-1', [CODEX.comboRef, ZCODE.comboRef, CLAUDE.comboRef]) as [Dispatch, Dispatch, Dispatch]
    await suggest(h, b, verifyBy(CLAUDE.comboRef, '先验证安装步骤'))
    await suggest(h, c, verifyBy(CLAUDE.comboRef, '再看 Windows'))
    await fail(h, a)
    await settle(h, b)
    assert.equal(proposed(h).length, 0, '组内还有成员没结束：不落')
    await settle(h, c)
    const [rec] = proposed(h)
    assert.ok(rec)
    assert.equal(rec.dispatch_id, recommendationDispatchIdOf('member_recommended', `group:${a.source_message_id}`))
    assert.deepEqual([rec.parent_dispatch_id, rec.recommendation?.rule, rec.instruction], [b.dispatch_id, 'arbitration_merge', '先验证安装步骤'])
    assert.match(rec.recommendation?.reason ?? '', /另见/u)
    assert.equal(proposed(h).length, 1, '成员各自结算时不单独落推荐')
    assert.deepEqual(armed.map(d => d.dispatch_id), [rec.dispatch_id], '落下即交给排期（带 not_before 时布置定时器）')
  } finally { await h.f.close() }
})

test('K ≥ 2 → 一次 conflict 协调调用：group_id、subject = 最早的 settled 派工、送出组内全部建议', async () => {
  const { h, llmCalls } = await harness()
  try {
    const [a, b] = await group(h, 'm-1', [CODEX.comboRef, CLAUDE.comboRef]) as [Dispatch, Dispatch]
    await suggest(h, a, { action: 'next_member', instruction: '给下一位成员的信息', combo_ref: CLAUDE.comboRef, mode: 'verify', reason: 'r' })
    await suggest(h, b, { action: 'next_member', instruction: '给下一位成员的信息', combo_ref: CODEX.comboRef, mode: 'implement', reason: 'r' })
    await settle(h, a)
    await settle(h, b)
    const calls = h.f.store.list('coordinator_calls')
    assert.equal(calls.length, 1)
    const call = calls[0]!
    assert.deepEqual([call.id, call.trigger, call.group_id, call.subject_dispatch_id], [coordinatorCallIdOf(h.room.room_id, `conflict:${a.source_message_id}`), 'conflict', a.source_message_id, a.dispatch_id])
    assert.equal(call.suggestion_ids.length, 2)
    assert.equal(llmCalls.length, 1)
    assert.equal(proposed(h).length, 0)
  } finally { await h.f.close() }
})

test('合并落库前重新校验不通过 → 参与合并的建议先改记 lapsed，不落推荐', async () => {
  const { h, setFacts } = await harness()
  try {
    const [a, b] = await group(h, 'm-1', [CODEX.comboRef, ZCODE.comboRef]) as [Dispatch, Dispatch]
    await suggest(h, a, verifyBy(CLAUDE.comboRef, 'x'))
    await suggest(h, b, verifyBy(CLAUDE.comboRef, 'y'))
    setFacts([DEFAULT_FACTS[0]!, { ...DEFAULT_FACTS[1]!, available: false }, ZFACT])
    await settle(h, a)
    await settle(h, b)
    assert.deepEqual(h.f.store.list('handoff_suggestions').map(s => s.verdict), ['lapsed', 'lapsed'])
    assert.ok(h.f.store.list('handoff_suggestions').every(s => s.lapsed_at !== undefined && s.reasons[0]?.code === 'combo_unavailable'))
    assert.equal(proposed(h).length, 0)
  } finally { await h.f.close() }
})

test('K = 0 且全体额度不可用 → 整组一次 ④（触发键 quota_replan:<group>）；全员 failed → 不仲裁、不调协调者', async () => {
  const exhausted: readonly ComboFact[] = [DEFAULT_FACTS[0]!, { ...DEFAULT_FACTS[1]!, windows: [{ label: '5h', usedPercent: 100, resetsAt: 1 }] }, ZFACT]
  const { h, llmCalls } = await harness(exhausted)
  try {
    const [a, b] = await group(h, 'm-1', [CODEX.comboRef, ZCODE.comboRef]) as [Dispatch, Dispatch]
    await suggest(h, a, { action: 'next_member', instruction: '给下一位成员的信息', combo_ref: CLAUDE.comboRef, mode: 'implement', reason: 'r' })
    await suggest(h, b, { action: 'next_member', instruction: '给下一位成员的信息', combo_ref: CLAUDE.comboRef, mode: 'verify', reason: 'r' })
    await settle(h, a)
    await settle(h, b)
    const [call] = h.f.store.list('coordinator_calls')
    assert.deepEqual([call?.trigger, call?.group_id, call?.subject_dispatch_id, call?.suggestion_ids.length], ['quota_replan', a.source_message_id, a.dispatch_id, 2])
    assert.equal(call?.id, coordinatorCallIdOf(h.room.room_id, `quota_replan:${a.source_message_id}`))

    const [x, y] = await group(h, 'm-2', [CODEX.comboRef, ZCODE.comboRef]) as [Dispatch, Dispatch]
    await fail(h, x)
    await fail(h, y)
    assert.equal(h.f.store.list('coordinator_calls').length, 1, '全员失败：不调协调者')
    assert.equal(llmCalls.length, 1)
  } finally { await h.f.close() }
})

test('重跑与并发通知：同一组只落一次推荐 / 只调一次协调者', async () => {
  const { h, groups, llmCalls } = await harness()
  try {
    const [a, b] = await group(h, 'm-1', [CODEX.comboRef, CLAUDE.comboRef]) as [Dispatch, Dispatch]
    await suggest(h, a, { action: 'next_member', instruction: '给下一位成员的信息', combo_ref: CLAUDE.comboRef, mode: 'verify', reason: 'r' })
    await suggest(h, b, { action: 'next_member', instruction: '给下一位成员的信息', combo_ref: CODEX.comboRef, mode: 'implement', reason: 'r' })
    await settle(h, a)
    await settle(h, b)
    await Promise.all([groups.onMemberTerminal(reload(h, a.dispatch_id)), groups.onMemberTerminal(reload(h, b.dispatch_id))])
    assert.equal(h.f.store.list('coordinator_calls').length, 1)
    assert.equal(llmCalls.length, 1)

    const [c, d] = await group(h, 'm-2', [CODEX.comboRef, ZCODE.comboRef]) as [Dispatch, Dispatch]
    await suggest(h, c, verifyBy(CLAUDE.comboRef, 'x'))
    await suggest(h, d, verifyBy(CLAUDE.comboRef, 'y'))
    await settle(h, c)
    await settle(h, d)
    await groups.onMemberTerminal(reload(h, c.dispatch_id))
    assert.equal(proposed(h).length, 1)
  } finally { await h.f.close() }
})

test('合并已落之后事实变了再重跑：不重新校验、不把已落推荐的建议改记 lapsed', async () => {
  const { h, groups, setFacts } = await harness()
  try {
    const [a, b] = await group(h, 'm-1', [CODEX.comboRef, ZCODE.comboRef]) as [Dispatch, Dispatch]
    await suggest(h, a, verifyBy(CLAUDE.comboRef, 'x'))
    await suggest(h, b, verifyBy(CLAUDE.comboRef, 'y'))
    await settle(h, a)
    await settle(h, b)
    assert.equal(proposed(h).length, 1)
    setFacts([DEFAULT_FACTS[0]!, { ...DEFAULT_FACTS[1]!, available: false }, ZFACT])
    await groups.onMemberTerminal(reload(h, a.dispatch_id))
    assert.deepEqual(h.f.store.list('handoff_suggestions').map(s => s.verdict), ['accepted', 'accepted'])
  } finally { await h.f.close() }
})

test('同组两条通知同时到（从零开始）：串行处理，协调者只调一次', async () => {
  const { h, groups, llmCalls } = await harness([...DEFAULT_FACTS, ZFACT], false)
  try {
    const [a, b] = await group(h, 'm-1', [CODEX.comboRef, CLAUDE.comboRef]) as [Dispatch, Dispatch]
    await suggest(h, a, { action: 'next_member', instruction: '给下一位成员的信息', combo_ref: CLAUDE.comboRef, mode: 'verify', reason: 'r' })
    await suggest(h, b, { action: 'next_member', instruction: '给下一位成员的信息', combo_ref: CODEX.comboRef, mode: 'implement', reason: 'r' })
    await settle(h, a)
    await settle(h, b)
    assert.equal(llmCalls.length, 0, '没有挂监听器：还没仲裁')
    await Promise.all([groups.onMemberTerminal(reload(h, a.dispatch_id)), groups.onMemberTerminal(reload(h, b.dispatch_id))])
    assert.equal(llmCalls.length, 1)
    assert.equal(h.f.store.list('coordinator_calls').length, 1)
  } finally { await h.f.close() }
})
