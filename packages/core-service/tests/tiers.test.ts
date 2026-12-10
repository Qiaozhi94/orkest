/**
 * F005 T023 / FR-010 / IR-003 / AC-009 — 执行组合的能力档次（design §5「协调调用」末段）。
 *
 * - 只在协调调用里顺带标（source = auto，依据记下是哪次调用），不为标档单独发起调用；
 * - 只标派工目标清单里的组合（F041：原生成员执行器可用时原生组合在清单里、可标；不可用时不在清单里、不标）；`user` / `import` 来源的不被改写；
 * - `overrideTier` 写 source = user；未知组合 / 档次被拒；
 * - 档次进协作元信息快照；重启后仍在。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { comboTierIdOf } from '@qiaozhi/orkest-core-domain'

import { CoordinatorService, nativeRefOf } from '../src/logic.ts'
import type { NativeCarrier } from '../src/logic.ts'
import { CLAUDE, CODEX, DEFAULT_FACTS, NATIVE_FACTS, NATIVE_MEMBER, NATIVE_MEMBER_HIGH, dispatchHarness } from './support/dispatch-harness.ts'
import type { ComboFact } from '../src/logic.ts'
import { answered } from './support/mode-harness.ts'

const ROUTE = { provider: 'deepseek', model: 'v4' }

async function harness(facts: readonly ComboFact[] = DEFAULT_FACTS) {
  const h = await dispatchHarness({ f005: { facts: () => facts } })
  const calls: string[] = []
  let next: unknown
  const llm: NativeCarrier = { routes: async () => ({ routes: [ROUTE], unlisted: [] }), defaultRoute: async () => ROUTE, recommend: async i => { calls.push(i.prompt); const a = next; next = undefined; return a === undefined ? {} : { toolArgs: a } } }
  const coordinator = new CoordinatorService({ ...h.f, comboFacts: async () => facts, executors: h.executors, llm }, h.dispatch)
  const ask = async (key: string, tiers: unknown) => { next = { action: 'done', reason: 'r', tiers }; return coordinator.askCoordinator(h.room.room_id, { reason: 'user_asked', idempotencyKey: key }) }
  return { h, coordinator, calls, ask }
}

test('协调调用顺带标档（auto，依据带调用 id）；只标派工目标清单里的组合（原生成员执行器不可用态）；未标档的组合进输入', async () => {
  const { h, coordinator, calls, ask } = await harness()
  try {
    const call = await ask('a', [{ combo_ref: CODEX.comboRef, tier: 'strong', basis: '复杂任务' }, { combo_ref: nativeRefOf(ROUTE), tier: 'economy', basis: '原生' }])
    assert.ok(!('ok' in call))
    assert.match(calls[0]!, /未标档次的组合/u)
    const tiers = coordinator.tiers()
    assert.deepEqual(tiers.map(t => [t.combo_ref, t.tier, t.source]), [[CODEX.comboRef, 'strong', 'auto']], 'dsh 原生成员执行器不可用（不在派工目标清单里）：不标')
    assert.equal(tiers[0]!.id, comboTierIdOf(CODEX.comboRef))
    assert.match(tiers[0]!.basis, new RegExp(call.id, 'u'))
    assert.equal(calls.length, 1, '没有单独的标档调用')
  } finally { await h.f.close() }
})

test('F041 T009：原生成员执行器可用时原生组合在派工目标清单里——顺带标档与 overrideTier 都接受，深度变体各是一个组合', async () => {
  const { h, coordinator, ask } = await harness([...DEFAULT_FACTS, ...NATIVE_FACTS])
  try {
    await ask('a', [{ combo_ref: NATIVE_MEMBER.comboRef, tier: 'economy', basis: '原生便宜' }])
    assert.deepEqual(coordinator.tiers().map(t => [t.combo_ref, t.tier, t.source]), [[NATIVE_MEMBER.comboRef, 'economy', 'auto']])
    const over = await coordinator.overrideTier(NATIVE_MEMBER_HIGH.comboRef, 'strong')
    assert.ok(!('ok' in over) && over.source === 'user', JSON.stringify(over))
    assert.deepEqual(Object.fromEntries(coordinator.tiers().map(t => [t.combo_ref, t.tier])), { [NATIVE_MEMBER.comboRef]: 'economy', [NATIVE_MEMBER_HIGH.comboRef]: 'strong' })
  } finally { await h.f.close() }
})

test('user / import 来源不被顺带标记改写；auto 可被更新；overrideTier 写 user、拒未知组合与档次', async () => {
  const { h, coordinator, ask } = await harness()
  try {
    await h.f.store.put('combo_tiers', { id: comboTierIdOf(CLAUDE.comboRef), combo_ref: CLAUDE.comboRef, tier: 'standard', source: 'import', basis: '导入', updated_at: h.f.now() })
    await ask('a', [{ combo_ref: CODEX.comboRef, tier: 'strong', basis: 'x' }, { combo_ref: CLAUDE.comboRef, tier: 'economy', basis: 'x' }])
    const byRef = () => Object.fromEntries(coordinator.tiers().map(t => [t.combo_ref, [t.tier, t.source]]))
    assert.deepEqual(byRef(), { [CODEX.comboRef]: ['strong', 'auto'], [CLAUDE.comboRef]: ['standard', 'import'] })
    await ask('b', [{ combo_ref: CODEX.comboRef, tier: 'standard', basis: 'y' }])
    assert.deepEqual(byRef()[CODEX.comboRef], ['standard', 'auto'], 'auto 可被下一次顺带标记更新')
    const over = await coordinator.overrideTier(CODEX.comboRef, 'economy')
    assert.ok(!('ok' in over) && over.source === 'user')
    await ask('c', [{ combo_ref: CODEX.comboRef, tier: 'strong', basis: 'z' }])
    assert.deepEqual(byRef()[CODEX.comboRef], ['economy', 'user'])
    assert.equal(((await coordinator.overrideTier('nope/x/y/z', 'strong')) as { code?: string }).code, 'unknown_target')
    assert.equal(((await coordinator.overrideTier(CODEX.comboRef, 'huge' as never)) as { code?: string }).code, 'unknown_target')
  } finally { await h.f.close() }
})

test('档次进协作元信息快照；重启后仍在', async () => {
  const { h, coordinator } = await harness()
  await coordinator.overrideTier(CODEX.comboRef, 'strong')
  const d = await answered(h, 'm-1', 'implement', '好了。')
  const snap = h.f.store.get('collab_meta_snapshots', d.collab_meta_snapshot_id!)
  assert.deepEqual(snap?.content.combos.find(c => c.combo_ref === CODEX.comboRef)?.tier, 'strong')
  const r = await h.restart()
  try {
    assert.equal(r.f.store.get('combo_tiers', comboTierIdOf(CODEX.comboRef))?.tier, 'strong')
  } finally { await r.f.close() }
})
