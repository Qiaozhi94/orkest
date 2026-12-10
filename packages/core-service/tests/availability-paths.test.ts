/**
 * F033 T052 / FR-016 / AC-016 —— 其余校验路径的可用性口径（design §2「E 组：校验」表）。
 *
 * - handoff 受理（next_member）：组合未知放行；回给模型的可选组合含未知并标「目录未刷新」；凭缓存将拒时先重探一次；
 * - 落推荐：遇未知不记 lapsed、按原组合落推荐；凭缓存将记失效时先重探一次，以新结论为准；
 * - 并行组仲裁：合并重验遇未知不记 lapsed；
 * - 发送路径的可用性缓存：状态未知不挡（不是离线）；
 * - 协作元信息：未知的组合带 availability = unknown 与 catalog_reason。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { executionIdOf } from '@qiaozhi/orkest-core-domain'
import type { Dispatch } from '@qiaozhi/orkest-core-domain'

import { AvailabilityCache } from '../src/availability.ts'
import { writeCollabMetaSnapshot } from '../src/collab-meta-source.ts'
import { CoordinatorService, GroupArbitration } from '../src/logic.ts'
import type { ComboFact, ComboFactsOptions, ComboFactsRead, ExecutorFact } from '../src/logic.ts'
import { CLAUDE, CODEX, DEFAULT_FACTS, ZCODE, at, dispatchHarness } from './support/dispatch-harness.ts'
import { delivered, executionOf, reload } from './support/mode-harness.ts'

type H = Awaited<ReturnType<typeof dispatchHarness>>

const online = (id: string, efforts: readonly string[] = []): ExecutorFact => ({ executorId: id, state: 'online', catalog: 'verified', effortsKnown: efforts })
const available = (c: ComboFact): ComboFact => ({ ...c, availability: 'available' })
const VERIFIED: ComboFactsRead = { combos: DEFAULT_FACTS.map(available), executors: [online('codex'), online('claude-code'), online('zcode')], waited: true }
/** claude 目录未知（沿用旧目录：组合记未知）；zcode 状态未知且从未验证。 */
const UNKNOWN: ComboFactsRead = {
  combos: [available(DEFAULT_FACTS[0]!), { ...DEFAULT_FACTS[1]!, available: false, availability: 'unknown', reason: '目录未刷新：模型查询超时', catalogStale: true }],
  executors: [online('codex'), { executorId: 'claude-code', state: 'online', catalog: 'unknown', catalogStale: true, reason: '模型查询超时' }, { executorId: 'zcode', state: 'unknown', catalog: 'unknown', reason: '状态未知：探测超时（20000ms）' }],
  waited: false,
}
/** claude 目录已验证但没有该模型（目录里确实没有）。 */
const CLAUDE_GONE: ComboFactsRead = { combos: [available(DEFAULT_FACTS[0]!)], executors: [online('codex'), online('claude-code'), online('zcode')], waited: false }

/** 可编程读取：allowStale 回 `stale`，force / 默认回 `fresh`（标 waited）。 */
function reader(stale: ComboFactsRead, fresh: ComboFactsRead) {
  const calls: ComboFactsOptions[] = []
  let current = { stale, fresh }
  return {
    calls,
    set: (next: { stale: ComboFactsRead; fresh: ComboFactsRead }) => { current = next },
    read: async (options: ComboFactsOptions = {}): Promise<ComboFactsRead> => {
      calls.push(options)
      return options.allowStale !== undefined ? current.stale : { ...current.fresh, waited: true }
    },
  }
}

async function call(h: H, d: Dispatch, args: Record<string, unknown>, seq = 1) {
  return h.executors.hostToolRegistration!.onCall({ executionId: executionIdOf(d.dispatch_id), toolName: 'handoff', callSeq: seq, args, via: 'callback' })
}
async function settle(h: H, d: Dispatch): Promise<void> {
  const exec = executionOf(h, d.dispatch_id)!
  h.executors.writeTurn(exec.executor_session_id, exec.execution_id, 'completed', '好了。')
  await h.emit(exec.executor_session_id, { kind: 'turn_completed', ...at() })
  await h.dispatch.idle()
}
const next = (combo: string) => ({ action: 'next_member', combo_ref: combo, mode: 'implement', instruction: '给下一位的信息', reason: 'r' })

test('T052 受理：next_member 指向未知组合 / 状态未知的执行器 → 记录（不拒）；被拒时回给模型的可选组合含未知并标「目录未刷新」', async () => {
  const r = reader(UNKNOWN, UNKNOWN)
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS, read: r.read } })
  try {
    const d = await delivered(h, 'm-1', 'discuss')
    assert.equal((await call(h, d, next(CLAUDE.comboRef))).ok, true)
    assert.equal((await call(h, d, next(ZCODE.comboRef), 2)).ok, true, '从未验证、本次未知：放行')
    const bad = await call(h, d, { action: 'next_member', combo_ref: 'codex/cli-login/gpt-old/', mode: 'implement', instruction: 'x', reason: 'r' }, 3)
    assert.equal(bad.ok, false)
    assert.ok(bad.text.includes(`${CLAUDE.comboRef}（目录未刷新）`), bad.text)
    assert.match(bad.text, /目录里没有该组合/u)
  } finally { await h.f.close() }
})

test('T052 受理：凭缓存结论将拒（目录里没有）→ 先强制重探一次，新结论有该组合即记录', async () => {
  const r = reader(CLAUDE_GONE, VERIFIED)
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS, read: r.read } })
  try {
    const d = await delivered(h, 'm-1', 'discuss')
    r.calls.length = 0
    assert.equal((await call(h, d, next(CLAUDE.comboRef))).ok, true)
    assert.deepEqual(r.calls, [{ allowStale: 600_000, executors: ['claude-code', 'codex'] }, { force: true }], 'F033-CODE-009：只看建议目标与本派工的执行器')
  } finally { await h.f.close() }
})

test('T052 落推荐：结算时组合未知 → 不记 lapsed，按原组合落推荐', async () => {
  const r = reader(VERIFIED, VERIFIED)
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS, read: r.read } })
  try {
    const d = await delivered(h, 'm-1', 'discuss')
    assert.equal((await call(h, d, next(CLAUDE.comboRef))).ok, true)
    r.set({ stale: UNKNOWN, fresh: UNKNOWN })
    await settle(h, d)
    const s = h.f.store.list('handoff_suggestions')[0]!
    assert.equal(s.verdict, 'accepted', '未知不记失效')
    const rec = h.f.store.list('dispatches').find(x => x.parent_dispatch_id === d.dispatch_id)
    assert.equal(rec?.state, 'proposed')
    assert.equal(rec?.combo_snapshot.combo_ref, CLAUDE.comboRef)
  } finally { await h.f.close() }
})

test('T052 落推荐：凭缓存将记失效 → 先强制重探一次；新结论仍确实没有才记 lapsed', async () => {
  const r = reader(VERIFIED, VERIFIED)
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS, read: r.read } })
  try {
    const recovered = await delivered(h, 'm-1', 'discuss')
    assert.equal((await call(h, recovered, next(CLAUDE.comboRef))).ok, true)
    r.set({ stale: CLAUDE_GONE, fresh: VERIFIED })
    r.calls.length = 0
    await settle(h, recovered)
    assert.deepEqual(r.calls, [{ allowStale: 600_000 }, { force: true }])
    assert.equal(h.f.store.list('dispatches').find(x => x.parent_dispatch_id === recovered.dispatch_id)?.state, 'proposed', '重探后在：照常落推荐')

    const gone = await delivered(h, 'm-2', 'discuss', [CODEX.comboRef])
    r.set({ stale: VERIFIED, fresh: VERIFIED })
    assert.equal((await call(h, gone, next(CLAUDE.comboRef))).ok, true)
    r.set({ stale: CLAUDE_GONE, fresh: CLAUDE_GONE })
    await settle(h, gone)
    const s = h.f.store.list('handoff_suggestions').find(x => x.dispatch_id === gone.dispatch_id)!
    assert.equal(s.verdict, 'lapsed')
    assert.deepEqual(s.reasons.map(x => x.code), ['combo_unknown'])
  } finally { await h.f.close() }
})

test('T052 并行组仲裁：合并重验遇未知不记 lapsed，照常合并成推荐', async () => {
  const r = reader(VERIFIED, VERIFIED)
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS, read: r.read } })
  try {
    const coordinator = new CoordinatorService({ ...h.f, comboFacts: async () => DEFAULT_FACTS, readComboFacts: r.read }, h.dispatch)
    const groups = new GroupArbitration({ ...h.f, comboFacts: async () => DEFAULT_FACTS, readComboFacts: r.read, propose: i => h.dispatch.propose(i), runSystemCall: req => coordinator.runSystemCall(req) })
    h.dispatch.onTerminal(async d => { await groups.onMemberTerminal(d) })
    const sent = await h.dispatch.send({ roomId: h.room.room_id, clientMessageId: 'g-1', body: '@两位', mentions: [{ comboRef: CODEX.comboRef }, { comboRef: CLAUDE.comboRef }], mode: 'discuss' })
    assert.ok(sent.ok)
    await h.elapse()
    const [a, b] = sent.dispatches.map(d => reload(h, d.dispatch_id)) as [Dispatch, Dispatch]
    assert.equal((await call(h, a, next(CLAUDE.comboRef))).ok, true)
    r.set({ stale: UNKNOWN, fresh: UNKNOWN })
    await settle(h, a)
    await settle(h, b)
    assert.equal(h.f.store.list('handoff_suggestions').find(s => s.dispatch_id === a.dispatch_id)?.verdict, 'accepted')
    assert.equal(h.f.store.list('dispatches').filter(d => d.state === 'proposed').length, 1, '合并成一条推荐')
  } finally { await h.f.close() }
})

test('T052 发送路径：执行器状态未知不挡（不是离线）；确定性离线照旧挡', async () => {
  const listing = (id: string, state: 'online' | 'offline') => ({ descriptor: { id }, capabilities: { executorId: id, state, bits: {}, details: [], mismatches: [] } }) as never
  const runtime = (adapters: readonly object[]) => ({ runtimeId: 'local', hostname: 'h', kind: 'local', state: 'online', observedAt: 0, adapters }) as never
  const cache = new AvailabilityCache({ executors: { list: async () => [], capability: async () => true } })
  cache.update([listing('codex', 'offline'), listing('opencode', 'offline')], runtime([
    { executorId: 'codex', runtimeId: 'local', state: 'offline', stateUnknown: true, reason: '状态未知：探测超时（20000ms）', observedAt: 0 },
    { executorId: 'opencode', runtimeId: 'local', state: 'offline', reason: 'not_signed_in：未登录', observedAt: 0 },
  ]))
  assert.equal(await cache.reasonFor('codex'), undefined)
  assert.match(await cache.reasonFor('opencode') ?? '', /not_signed_in/u)
})

test('T052 协作元信息：未知的组合在快照里带 availability = unknown 与 catalog_reason；可用的不带', async () => {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  try {
    const snap = await writeCollabMetaSnapshot(h.f, { roomId: h.room.room_id }, UNKNOWN.combos)
    const claude = snap.content.combos.find(c => c.combo_ref === CLAUDE.comboRef)
    const codex = snap.content.combos.find(c => c.combo_ref === CODEX.comboRef)
    assert.deepEqual([claude?.availability, claude?.catalog_reason], ['unknown', '目录未刷新：模型查询超时'])
    assert.equal(codex !== undefined && 'availability' in codex, false)
  } finally { await h.f.close() }
})

test('F033-CODE-016：推荐已落、建议没回写（落下后崩溃）→ 再次处理终态时补写 proposed_dispatch_id 与改写留痕', async () => {
  const r = reader(VERIFIED, VERIFIED)
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS, read: r.read } })
  try {
    const d = await delivered(h, 'm-1', 'discuss')
    assert.equal((await call(h, d, next(CLAUDE.comboRef))).ok, true)
    await settle(h, d)
    const suggestion = h.f.store.list('handoff_suggestions').find(s => s.dispatch_id === d.dispatch_id)!
    const rec = h.f.store.get('dispatches', suggestion.proposed_dispatch_id!)!
    // 模拟崩溃：建议没回写；推荐是「回到实现」改写过目标组合的形态。
    const { proposed_dispatch_id: _dropped, ...unwritten } = suggestion
    await h.f.store.put('handoff_suggestions', unwritten)
    await h.f.store.put('dispatches', { ...rec, combo_snapshot: { ...rec.combo_snapshot, combo_ref: CODEX.comboRef } })
    assert.equal((await h.landing!.land(reload(h, d.dispatch_id))).kind, 'skipped')
    const after = h.f.store.get('handoff_suggestions', suggestion.id)!
    assert.equal(after.proposed_dispatch_id, rec.dispatch_id)
    assert.equal(after.target_rewritten_from, CLAUDE.comboRef)
  } finally { await h.f.close() }
})
