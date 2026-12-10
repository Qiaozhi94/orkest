/**
 * F033 T052 / FR-016 / AC-016 —— 推荐确认的可用性前提（design §2「E 组：校验」表第一行）。
 *
 * - 目录未知 / 状态未知 → 放行（按原组合派出，真派不出去由交付结算）；
 * - 只有执行器离线、目录已验证且缺该组合才拒；拒绝前强制重探一次（一次请求最多等一次探测），文案带类别、原因与「可以稍后重试」；
 * - 有 10 分钟内已验证结论且据它判通过时不等探测。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { Dispatch } from '@qiaozhi/orkest-core-domain'

import { CoordinatorService } from '../src/logic.ts'
import type { ComboFact, ComboFactsOptions, ComboFactsRead, ExecutorFact, Rejection } from '../src/logic.ts'
import { CLAUDE, CODEX, DEFAULT_FACTS, ZCODE_DEFAULT_MAX, dispatchHarness } from './support/dispatch-harness.ts'

type H = Awaited<ReturnType<typeof dispatchHarness>>

const fact = (base: ComboFact, patch: Partial<ComboFact>): ComboFact => ({ ...base, ...patch })
const executor = (executorId: string, patch: Partial<ExecutorFact> = {}): ExecutorFact => ({ executorId, state: 'online', catalog: 'verified', ...patch })
const verifiedRead = (waited: boolean): ComboFactsRead => ({
  combos: DEFAULT_FACTS.map(c => fact(c, { availability: 'available' })), executors: [executor('codex', { effortsKnown: ['gpt-5-codex'] }), executor('claude-code', { effortsKnown: ['claude-sonnet-4-5'] })], waited,
})
/** claude 本次目录未知（沿用旧目录，组合记未知）。 */
const claudeUnknown = (waited: boolean): ComboFactsRead => ({
  combos: [fact(DEFAULT_FACTS[0]!, { availability: 'available' }), fact(DEFAULT_FACTS[1]!, { available: false, availability: 'unknown', reason: '目录未刷新：模型查询超时', catalogStale: true, windows: undefined })],
  executors: [executor('codex', { effortsKnown: ['gpt-5-codex'] }), executor('claude-code', { catalog: 'unknown', catalogStale: true, reason: '模型查询超时' })], waited,
})
/** claude 确定性离线（有上次目录：组合记不可用）。 */
const claudeOffline = (waited: boolean): ComboFactsRead => ({
  combos: [fact(DEFAULT_FACTS[0]!, { availability: 'available' }), fact(DEFAULT_FACTS[1]!, { available: false, availability: 'unavailable', reason: '执行器离线：not_signed_in：claude auth status 报告未登录' })],
  executors: [executor('codex', { effortsKnown: ['gpt-5-codex'] }), executor('claude-code', { state: 'offline', catalog: 'unreported', reason: 'not_signed_in：claude auth status 报告未登录' })], waited,
})

/** 可编程的三态读取：`stale` 回 allowStale 读取，`fresh` 回 force / 默认读取；记下每次调用的选项。 */
function reader(stale: ComboFactsRead | undefined, fresh: ComboFactsRead) {
  const calls: ComboFactsOptions[] = []
  const read = async (options: ComboFactsOptions = {}): Promise<ComboFactsRead> => {
    calls.push(options)
    if (options.allowStale !== undefined && stale !== undefined) return stale
    return { ...fresh, waited: true }
  }
  return { read, calls }
}

async function harness(r: ReturnType<typeof reader>) {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  const coordinator = new CoordinatorService({ ...h.f, comboFacts: async () => DEFAULT_FACTS, readComboFacts: r.read }, h.dispatch)
  coordinator.attach()
  return { h, coordinator }
}

let n = 0
async function recommend(h: H, comboRef = CLAUDE.comboRef): Promise<Dispatch> {
  const id = `fp-${++n}`
  const d = await h.dispatch.propose({
    roomId: h.room.room_id, origin: 'member_recommended', sourceId: id, comboRef, mode: 'implement', instruction: '接着做',
    recommendation: { source: 'member', suggestion_id: id, action: 'next_member', rule: 'member_handoff', reason: 'r' },
  })
  assert.ok(!('ok' in d))
  return d
}
const isRejection = (r: Dispatch | Rejection): r is Rejection => 'ok' in r

test('T052：目录未知时确认照样派出（不拒绝、不重探）', async () => {
  const r = reader(claudeUnknown(false), claudeUnknown(true))
  const { h, coordinator } = await harness(r)
  try {
    const rec = await recommend(h)
    const d = await coordinator.confirm(rec.dispatch_id, { idempotencyKey: 'k1' })
    assert.ok(!isRejection(d), isRejection(d) ? d.message : '')
    assert.equal(d.state, 'pending_start')
    assert.deepEqual(r.calls, [{ allowStale: 600_000, executors: ['claude-code'] }], '据旧结论判通过：不等探测、不重探')
  } finally { await h.f.close() }
})

test('T052：有已验证结论且判通过 → 不等探测，直接放行', async () => {
  const r = reader(verifiedRead(false), claudeOffline(true))
  const { h, coordinator } = await harness(r)
  try {
    const rec = await recommend(h)
    assert.ok(!isRejection(await coordinator.confirm(rec.dispatch_id, { idempotencyKey: 'k1' })))
    assert.equal(r.calls.length, 1)
  } finally { await h.f.close() }
})

test('T052：据旧结论将拒绝（执行器离线）→ 拒绝前强制重探一次，新结论在线即放行', async () => {
  const r = reader(claudeOffline(false), verifiedRead(true))
  const { h, coordinator } = await harness(r)
  try {
    const rec = await recommend(h)
    assert.ok(!isRejection(await coordinator.confirm(rec.dispatch_id, { idempotencyKey: 'k1' })))
    assert.deepEqual(r.calls, [{ allowStale: 600_000, executors: ['claude-code'] }, { force: true }])
  } finally { await h.f.close() }
})

test('T052：重探后仍离线 → precondition_changed(combo_unavailable)，文案带「执行器离线 + 原因」与可重试提示', async () => {
  const r = reader(claudeOffline(false), claudeOffline(true))
  const { h, coordinator } = await harness(r)
  try {
    const rec = await recommend(h)
    const rej = await coordinator.confirm(rec.dispatch_id, { idempotencyKey: 'k1' })
    assert.ok(isRejection(rej))
    assert.deepEqual([rej.code, rej.rule], ['precondition_changed', 'combo_unavailable'])
    assert.match(rej.message, /执行器离线/u)
    assert.match(rej.message, /not_signed_in/u)
    assert.match(rej.message, /可以稍后重试/u)
    assert.equal(r.calls.length, 2, '一次请求最多重探一次')
  } finally { await h.f.close() }
})

test('T052：从未探测过（读取已等过一次新探测）→ 据它判，判拒绝也不再重探；目录已验证且缺该组合 → combo_unknown（目录里没有该组合）', async () => {
  const gone: ComboFactsRead = { ...verifiedRead(true), combos: [fact(DEFAULT_FACTS[0]!, { availability: 'available' })] }
  const r = reader(undefined, gone)
  const { h, coordinator } = await harness(r)
  try {
    const rec = await recommend(h)
    const rej = await coordinator.confirm(rec.dispatch_id, { idempotencyKey: 'k1' })
    assert.ok(isRejection(rej))
    assert.equal(rej.rule, 'combo_unknown')
    assert.match(rej.message, /目录里没有该组合/u)
    assert.match(rej.message, /可以稍后重试/u)
    assert.equal(r.calls.length, 1, '本次已等过一次新探测：不再重探')
  } finally { await h.f.close() }
})

test('T052：修改后新填的组合——执行器状态未知 → 放行；目录已验证且没有 → unknown_target', async () => {
  const unknownZ: ComboFactsRead = { ...verifiedRead(true), executors: [...verifiedRead(true).executors, executor('zcode', { state: 'unknown', catalog: 'unknown', reason: '状态未知：探测超时（20000ms）' })] }
  const r = reader(undefined, unknownZ)
  const { h, coordinator } = await harness(r)
  try {
    const rec = await recommend(h)
    const bad = await coordinator.confirmModified(rec.dispatch_id, { comboRef: 'codex/cli-login/gpt-old/', idempotencyKey: 'k1' })
    assert.ok(isRejection(bad))
    assert.equal(bad.code, 'unknown_target')
    const ok = await coordinator.confirmModified(rec.dispatch_id, { comboRef: 'zcode/cli-login/glm-4.6/', idempotencyKey: 'k2' })
    assert.ok(!isRejection(ok), isRejection(ok) ? ok.message : '')
  } finally { await h.f.close() }
})

test('T052：不在可用性范围内的拒绝（未到点 / 成员已离开）不重探', async () => {
  const r = reader(verifiedRead(false), verifiedRead(true))
  const { h, coordinator } = await harness(r)
  try {
    const later = await h.dispatch.propose({
      roomId: h.room.room_id, origin: 'member_recommended', sourceId: 'later', comboRef: CODEX.comboRef, mode: 'implement', instruction: 'x',
      recommendation: { source: 'member', suggestion_id: 'later', action: 'pause_until_quota', rule: 'member_handoff', reason: 'r' }, notBefore: Date.parse(h.f.now()) + 3_600_000,
    })
    assert.ok(!('ok' in later))
    const rej = await coordinator.confirm(later.dispatch_id, { idempotencyKey: 'k1' })
    assert.ok(isRejection(rej))
    assert.equal(rej.rule, 'not_yet_due')
    assert.equal(r.calls.length, 1)
  } finally { await h.f.close() }
})

test('F008 D1 ④：zcode 组合（模型段是当前默认）的深度在用户换默认模型后没有了 → combo_unknown，文案写「当前默认模型没有深度 max」', async () => {
  const zdef: ComboFact = { comboRef: 'zcode//default/', label: 'zcode · 当前默认模型：GLM-4.7', available: true, availability: 'available', rateLimits: false }
  const zenabled: ComboFact = { ...zdef, comboRef: 'zcode//default/enabled', label: 'zcode · 当前默认模型：GLM-4.7 · enabled' }
  const read: ComboFactsRead = { combos: [...verifiedRead(true).combos, zdef, zenabled], executors: [...verifiedRead(true).executors, executor('zcode', { effortsKnown: ['default'] })], waited: true }
  const r = reader(undefined, read)
  const { h, coordinator } = await harness(r)
  try {
    const rec = await recommend(h, ZCODE_DEFAULT_MAX.comboRef)
    const rej = await coordinator.confirm(rec.dispatch_id, { idempotencyKey: 'k1' })
    assert.ok(isRejection(rej))
    assert.deepEqual([rej.code, rej.rule], ['precondition_changed', 'combo_unknown'])
    assert.match(rej.message, /当前默认模型没有深度 max/u)
    assert.doesNotMatch(rej.message, /目录里没有该组合/u)
    // 修改时改填同样缺深度的组合 → unknown_target，原因同样写清。
    const edited = await coordinator.confirmModified(rec.dispatch_id, { comboRef: 'zcode//default/high', idempotencyKey: 'k2' })
    assert.ok(isRejection(edited))
    assert.equal(edited.code, 'unknown_target')
    assert.match(edited.message, /当前默认模型没有深度 high/u)
  } finally { await h.f.close() }
})
