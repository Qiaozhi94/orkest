/**
 * F033 T038（`FR-014`, `AC-014`；design §2「出边的作用面」「旧值映射」；ADR-0011 收紧）：成员建议只能落在当前节点的出边上。
 *
 * - 出边只校验成员建议（事实里带 `nextEdges` 时）；没有出边（历史派工无实例记录、协调推荐、用户确认）→ 不查出边；
 * - 旧值先映射再校验：plan / rework → 实现，research → 出边上的检视或讨论；
 * - 不在出边内即拒绝，原因可读（实现之后只能检视）。
 */
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'

import { BEHAVIOR_COMBO, PROBE_DERIVED_CODES, comboStandingOf, nextEdgesOf, normalizeSuggestionArgs, validateConfirm, validateSuggestion } from '../src/index.ts'
import type { HandoffSuggestionArgs, SuggestionFacts } from '../src/index.ts'

const A = 'codex/cli-login/gpt-5-codex/medium'
const B = 'claude-code/cli-login/claude-sonnet-4-5/high'
const DEV = BEHAVIOR_COMBO.develop.version

function facts(node?: { version: string; node: string }): SuggestionFacts {
  return {
    combos: [{ comboRef: A, available: true, rateLimits: false }, { comboRef: B, available: true, rateLimits: false }],
    tiers: new Map(), suggesterComboRef: A,
    ...(node === undefined ? {} : { nextEdges: nextEdgesOf(node.version, node.node) }),
  }
}
const next = (mode: string): HandoffSuggestionArgs => ({ action: 'next_member', combo_ref: B, mode: mode as never, instruction: '给下一位的信息', reason: 'r' })
const codes = (r: ReturnType<typeof validateSuggestion>) => (r.ok ? [] : r.reasons.map(x => x.code))

test('开发@2 停在「实现」：建议结束或交给检视通过；交给实现 / 讨论 → edge_not_allowed；历史 develop@1 仍拒绝 done', () => {
  const atImpl = facts({ version: DEV, node: 'implement' })
  assert.equal(validateSuggestion({ action: 'done', reason: '做完了' }, atImpl).ok, true, 'develop@2 允许实现直接结束')
  assert.equal(validateSuggestion(next('verify'), atImpl).ok, true)
  const toImpl = validateSuggestion(next('implement'), atImpl)
  assert.deepEqual(codes(toImpl), ['edge_not_allowed'])
  assert.ok(!toImpl.ok && /只能/u.test(toImpl.text) && /检视/u.test(toImpl.text), toImpl.ok ? '' : toImpl.text)
  assert.deepEqual(codes(validateSuggestion(next('discuss'), atImpl)), ['edge_not_allowed'])
  const atV1Impl = facts({ version: 'builtin:develop@1', node: 'implement' })
  assert.deepEqual(codes(validateSuggestion({ action: 'done', reason: '做完了' }, atV1Impl)), ['edge_not_allowed'], '历史 develop@1 仍禁止 done')
})

test('「检视」节点：done（通过）与交回实现（不通过）在出边上；再派检视不在', () => {
  const atVerify = facts({ version: DEV, node: 'verify' })
  assert.equal(validateSuggestion({ action: 'done', reason: '通过' }, atVerify).ok, true)
  assert.equal(validateSuggestion(next('implement'), atVerify).ok, true)
  assert.deepEqual(codes(validateSuggestion(next('verify'), atVerify)), ['edge_not_allowed'])
})

test('「讨论」节点：结束或交给任一行为（跨组合出边）都合法', () => {
  const atDiscuss = facts({ version: BEHAVIOR_COMBO.discuss.version, node: 'discuss' })
  assert.equal(validateSuggestion({ action: 'done', reason: '聊完' }, atDiscuss).ok, true)
  for (const mode of ['discuss', 'implement', 'verify']) assert.equal(validateSuggestion(next(mode), atDiscuss).ok, true, mode)
})

test('旧值先映射再校验：检视之后建议 rework → 实现（在出边上）；实现之后建议 research → 检视', () => {
  assert.equal(validateSuggestion(next('rework'), facts({ version: DEV, node: 'verify' })).ok, true)
  assert.equal(validateSuggestion(next('research'), facts({ version: DEV, node: 'implement' })).ok, true)
  assert.deepEqual(normalizeSuggestionArgs(next('research'), nextEdgesOf(BEHAVIOR_COMBO.discuss.version, 'discuss')),
    { args: { ...next('verify') }, mappedFrom: 'research' })
  assert.deepEqual(normalizeSuggestionArgs(next('plan')), { args: next('implement'), mappedFrom: 'plan' })
  assert.deepEqual(normalizeSuggestionArgs(next('verify')), { args: next('verify') })
})

test('没有出边（历史派工无实例记录 / 协调推荐）→ 不查出边，行为照旧校验', () => {
  assert.equal(validateSuggestion({ action: 'done', reason: 'r' }, facts()).ok, true)
  assert.equal(validateSuggestion(next('implement'), facts()).ok, true)
  assert.deepEqual(codes(validateSuggestion(next('deploy'), facts())), ['mode_unknown'])
})

test('拒绝文本列出可选行为（只列出边上的；没有出边时列讨论 / 实现 / 检视），不再列旧值', () => {
  const r = validateSuggestion(next('deploy'), facts())
  assert.ok(!r.ok && /可选行为：discuss、implement、verify/u.test(r.text), r.ok ? '' : r.text)
  const e = validateSuggestion(next('discuss'), facts({ version: DEV, node: 'implement' }))
  assert.ok(!e.ok && /可选行为：verify/u.test(e.text), e.ok ? '' : e.text)
})

test('F033 T041：成员建议非 done 时 instruction 必填（给下一成员、能独立读懂的信息），空白也不算；done 不要求；工具 schema 不改', () => {
  const member = { ...facts(), requireInstruction: true }
  const noInstruction: HandoffSuggestionArgs = { action: 'next_member', combo_ref: B, mode: 'verify', reason: 'r' }
  const r = validateSuggestion(noInstruction, member)
  assert.deepEqual(codes(r), ['instruction_missing'])
  assert.ok(!r.ok && /给下一(位)?成员/u.test(r.text) && /一两句话/u.test(r.text), r.ok ? '' : r.text)
  assert.deepEqual(codes(validateSuggestion({ ...noInstruction, instruction: '   ' }, member)), ['instruction_missing'])
  for (const action of ['pause_until_quota', 'suggest_downgrade'] as const) assert.ok(codes(validateSuggestion({ ...noInstruction, action }, member)).includes('instruction_missing'), action)
  assert.equal(validateSuggestion({ action: 'done', reason: '无' }, member).ok, true)
  assert.equal(validateSuggestion({ ...noInstruction, instruction: '检视安装段第 2 步' }, member).ok, true)
  assert.equal(validateSuggestion(noInstruction, facts()).ok, true, '协调推荐（不带 requireInstruction）不受此约束：它有自己的缺省指令')
})

// ---------------------------------------------------------------- F033 T052（FR-016 / AC-016）：按动作分表的可用性校验

describe('F033 T052：可用性三态——只有确定性结论才拒绝', () => {
  const C = 'codex/cli-login/gpt-x/'
  const CH = 'codex/cli-login/gpt-x/high'
  const O = 'opencode//glm/'
  const Z = 'zcode//z1/'
  /** codex 目录已验证（gpt-x，深度表未读到）；claude 目录未知（沿用旧目录出 B）；opencode 确定性离线；zcode 状态未知（从未验证）。 */
  const tri = (extra: Partial<SuggestionFacts> = {}): SuggestionFacts => ({
    combos: [
      { comboRef: C, available: true, availability: 'available', rateLimits: false },
      { comboRef: B, available: false, availability: 'unknown', reason: '目录未刷新：模型查询超时', catalogStale: true, rateLimits: false },
    ],
    tiers: new Map([[A, 'strong'], [B, 'economy'], [Z, 'economy']]), suggesterComboRef: A,
    unknownExecutors: new Map([['claude-code', '目录未刷新：模型查询超时'], ['zcode', '状态未知：探测超时（20000ms）']]),
    offlineExecutors: new Map([['opencode', 'not_signed_in：opencode 未登录']]),
    effortsKnown: new Map([['codex', []]]),
    ...extra,
  })
  const sug = (action: HandoffSuggestionArgs['action'], combo: string, mode = 'implement'): HandoffSuggestionArgs => ({ action, combo_ref: combo, mode: mode as never, instruction: 'i', reason: 'r' })

  test('next_member / suggest_downgrade：组合未知（沿用目录的组合、状态未知的执行器）→ 放行', () => {
    assert.equal(validateSuggestion(sug('next_member', B), tri()).ok, true)
    assert.equal(validateSuggestion(sug('next_member', Z), tri()).ok, true, '从未验证、本次未知：不臆造也不否决')
    assert.equal(validateSuggestion(sug('suggest_downgrade', B), tri()).ok, true)
    assert.equal(validateSuggestion(sug('suggest_downgrade', Z), tri()).ok, true, '降档仍按档次判（未知组合在档次表里）')
  })

  test('执行器确定性离线 → combo_unavailable，原因写「执行器离线 + 原因」', () => {
    const r = validateSuggestion(sug('next_member', O), tri())
    assert.deepEqual(codes(r), ['combo_unavailable'])
    assert.ok(!r.ok && /执行器离线/u.test(r.text) && /not_signed_in/u.test(r.text), r.ok ? '' : r.text)
  })

  test('目录已验证且缺该模型 → combo_unknown（目录里没有该组合）；深度表未读到时缺深度按未知放行', () => {
    const r = validateSuggestion(sug('next_member', 'codex/cli-login/gpt-old/'), tri())
    assert.deepEqual(codes(r), ['combo_unknown'])
    assert.ok(!r.ok && /目录里没有该组合/u.test(r.text), r.ok ? '' : r.text)
    assert.equal(validateSuggestion(sug('next_member', CH), tri()).ok, true, '深度表缺键：按未知')
    const known = tri({ effortsKnown: new Map([['codex', ['gpt-x']]]) })
    assert.deepEqual(codes(validateSuggestion(sug('next_member', CH), known)), ['combo_unknown'], '深度表已读到且缺该深度才拒')
  })

  test('pause_until_quota 遇未知仍拒（quota_unreadable），不退化成立即派工', () => {
    assert.deepEqual(codes(validateSuggestion(sug('pause_until_quota', B), tri())), ['quota_unreadable'])
    assert.deepEqual(codes(validateSuggestion(sug('pause_until_quota', Z), tri())), ['quota_unreadable'])
  })

  test('verify_single_combo 按「非不可用」计数：一个可用 + 一个未知 = 两个可选，不触发', () => {
    assert.equal(validateSuggestion(sug('next_member', B, 'verify'), tri()).ok, true)
    const single = tri({ combos: [{ comboRef: C, available: true, availability: 'available', rateLimits: false }, { comboRef: O, available: false, availability: 'unavailable', reason: '执行器离线：x', rateLimits: false }] })
    assert.ok(codes(validateSuggestion(sug('next_member', C, 'verify'), single)).includes('verify_single_combo'))
  })

  test('拒绝文本的可选组合包含未知组合并标注「目录未刷新」；离线组合不列为可选', () => {
    const r = validateSuggestion(sug('next_member', O), tri())
    assert.ok(!r.ok)
    const text = r.ok ? '' : r.text
    assert.ok(text.includes(`${B}（目录未刷新）`), text)
    assert.ok(!text.split('可选组合：')[1]?.includes(O), text)
  })

  test('出边校验在可用性之前且只对成员建议：不在出边上的建议即便组合未知也拒 edge_not_allowed', () => {
    const atImpl = tri({ nextEdges: nextEdgesOf(DEV, 'implement') })
    assert.deepEqual(codes(validateSuggestion(sug('next_member', B, 'implement'), atImpl)), ['edge_not_allowed'])
    assert.equal(validateSuggestion(sug('next_member', B, 'verify'), atImpl).ok, true)
  })

  test('validateConfirm：未知放行；离线 / 目录缺该组合才拒（原因由 comboStandingOf 给出）；verify 按非不可用计数', () => {
    const at = { now: 0 }
    assert.deepEqual(validateConfirm({ comboRef: B, mode: 'implement' }, tri(), at), { ok: true })
    assert.deepEqual(validateConfirm({ comboRef: Z, mode: 'implement' }, tri(), at), { ok: true })
    assert.deepEqual(validateConfirm({ comboRef: O, mode: 'implement' }, tri(), at), { ok: false, rule: 'combo_unavailable' })
    const off = comboStandingOf(O, tri())
    assert.match(off.kind === 'unavailable' ? off.reason : '', /执行器离线.*not_signed_in/u)
    assert.deepEqual(validateConfirm({ comboRef: 'codex/cli-login/gpt-old/', mode: 'implement' }, tri(), at), { ok: false, rule: 'combo_unknown' })
    assert.deepEqual(validateConfirm({ comboRef: B, mode: 'verify' }, tri(), at), { ok: true })
  })

  test('comboStandingOf 汇总四种结论；旧事实（不带三态字段）沿用 available 推断', () => {
    assert.equal(comboStandingOf(C, tri()).kind, 'available')
    assert.equal(comboStandingOf(B, tri()).kind, 'unknown')
    assert.equal(comboStandingOf(O, tri()).kind, 'unavailable')
    assert.equal(comboStandingOf('codex/cli-login/gpt-old/', tri()).kind, 'missing')
    assert.equal(comboStandingOf(A, facts()).kind, 'available')
    assert.equal(comboStandingOf('nope/x/y/', facts()).kind, 'missing')
    assert.equal(comboStandingOf(A, { ...facts(), combos: [{ comboRef: A, available: false, rateLimits: false }] }).kind, 'unavailable')
  })

  test('PROBE_DERIVED_CODES：凭探测事实得出的拒绝码（服务层据此决定拒绝前是否重探）', () => {
    for (const code of ['combo_unknown', 'combo_unavailable', 'quota_exhausted', 'quota_unreadable', 'verify_single_combo'] as const) assert.ok(PROBE_DERIVED_CODES.has(code), code)
    for (const code of ['missing_field', 'edge_not_allowed', 'instruction_missing', 'mode_unknown'] as const) assert.equal(PROBE_DERIVED_CODES.has(code), false, code)
  })
})

describe('F008 D1 ④：组合模型是 CLI 当前默认（zcode/·/default/<深度>），当前默认模型没有该深度', () => {
  const ZMAX = 'zcode//default/max'
  const ZDEF = 'zcode//default/'
  /** 用户把 zcode 默认模型换成只有 enabled / disabled 两档的模型：目录已验证，深度表已读到。 */
  const zfacts = (): SuggestionFacts => ({
    combos: [
      { comboRef: ZDEF, available: true, availability: 'available', rateLimits: false },
      { comboRef: 'zcode//default/enabled', available: true, availability: 'available', rateLimits: false },
    ],
    tiers: new Map(), suggesterComboRef: ZDEF,
    effortsKnown: new Map([['zcode', ['default']]]),
  })

  test('comboStandingOf → missing 且带补充原因（不改判成 unknown）', () => {
    assert.deepEqual(comboStandingOf(ZMAX, zfacts()), { kind: 'missing', reason: '当前默认模型没有深度 max' })
    // 非占位模型缺深度：照旧 missing，不带原因。
    assert.deepEqual(comboStandingOf('codex/cli-login/gpt-x/max', { ...zfacts(), combos: [{ comboRef: 'codex/cli-login/gpt-x/', available: true, availability: 'available', rateLimits: false }], effortsKnown: new Map([['codex', ['gpt-x']]]) }), { kind: 'missing' })
  })

  test('handoff 建议校验：combo_unknown，拒绝文本写「当前默认模型没有深度 max」而不是笼统的「目录里没有该组合」', () => {
    const r = validateSuggestion({ action: 'next_member', combo_ref: ZMAX, mode: 'implement', instruction: 'i', reason: 'r' }, zfacts())
    assert.deepEqual(codes(r), ['combo_unknown'])
    assert.ok(!r.ok && r.text.includes('当前默认模型没有深度 max') && !r.text.includes('目录里没有该组合'), r.ok ? '' : r.text)
  })

  test('确认时校验：同样判 combo_unknown（原因由调用方取 standing.reason 拼文案）', () => {
    assert.deepEqual(validateConfirm({ comboRef: ZMAX, mode: 'implement' }, zfacts(), { now: 0 }), { ok: false, rule: 'combo_unknown' })
  })
})
