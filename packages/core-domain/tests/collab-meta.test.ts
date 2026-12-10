/**
 * F005 T010 / FR-004 / AC-004 — 协作元信息（design §5「协作元信息」、ADR-0011 §4）：封闭字段集合、内容寻址快照、正文渲染。
 *
 * 键集穷尽断言：增减字段即红；输入里多带的东西（消息正文、推理、产出）绝不进快照。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { assembleCollabMeta, collabMetaSnapshotOf, isPathSafeId, renderCollabMeta } from '../src/index.ts'
import type { CollabMetaFacts } from '../src/index.ts'

const A = 'codex/cli-login/gpt-5-codex/medium'
const B = 'claude-code/cli-login/claude-sonnet-4-5/high'
const SECRET = '用户消息正文：密码是 hunter2'

function facts(overrides: Partial<CollabMetaFacts> = {}): CollabMetaFacts {
  return {
    combos: [
      { comboRef: B, label: 'Claude · sonnet', tier: 'standard', tierSource: 'auto', rateLimits: true, windows: [{ label: '5h', usedPercent: 100, resetsAt: 9 }], inFlight: false },
      { comboRef: A, label: 'Codex · gpt-5', rateLimits: false, inFlight: true },
    ],
    taskGoal: '补全 README',
    round: 3,
    members: [
      { participantId: 'p2', comboRef: B, seq: 2, lastMode: 'verify', state: 'done' },
      { participantId: 'p1', comboRef: A, seq: 1, state: 'in_flight' },
    ],
    ...overrides,
  }
}

test('封闭字段集合：顶层 / 组合 / 成员 / 额度的键集穷尽（增减字段即红）', () => {
  const meta = assembleCollabMeta(facts())
  assert.deepEqual(Object.keys(meta).sort(), ['combos', 'members', 'round', 'task'])
  for (const c of meta.combos) {
    assert.ok(Object.keys(c).every(k => ['combo_ref', 'label', 'tier', 'tier_source', 'quota', 'in_flight', 'cli_default', 'availability', 'catalog_reason'].includes(k)), JSON.stringify(c))
    assert.deepEqual(Object.keys(c.quota).sort(), ['state', 'windows'])
  }
  for (const m of meta.members) assert.ok(Object.keys(m).every(k => ['participant_id', 'combo_ref', 'seq', 'last_mode', 'state'].includes(k)), JSON.stringify(m))
  assert.deepEqual(meta.task, { goal: '补全 README' })
})

test('输入里多带的东西不进快照（注入消息正文即红）', () => {
  const polluted = { ...facts(), body: SECRET, members: facts().members.map(m => ({ ...m, lastAnswer: SECRET })) } as unknown as CollabMetaFacts
  const text = JSON.stringify(assembleCollabMeta(polluted))
  assert.equal(text.includes('hunter2'), false)
})

test('无 Task 的 Room → task = null；组合按 combo_ref、成员按 seq 排序（与输入顺序无关）', () => {
  const meta = assembleCollabMeta(facts({ taskGoal: undefined }))
  assert.equal(meta.task, null)
  assert.deepEqual(meta.combos.map(c => c.combo_ref), [A, B].sort())
  assert.deepEqual(meta.members.map(m => m.seq), [1, 2])
  assert.deepEqual(meta.combos.find(c => c.combo_ref === B)?.quota.state, 'exhausted')
  assert.deepEqual(meta.combos.find(c => c.combo_ref === A)?.quota.state, 'unreadable')
})

test('快照内容寻址：同内容同 id（与输入顺序无关）、内容一变 id 就变；id path-safe', () => {
  const one = collabMetaSnapshotOf(assembleCollabMeta(facts()))
  const reordered = collabMetaSnapshotOf(assembleCollabMeta(facts({ combos: [...facts().combos].reverse(), members: [...facts().members].reverse() })))
  assert.equal(one.id, reordered.id)
  assert.match(one.id, /^cms_[0-9a-f]{64}$/u)
  assert.ok(isPathSafeId(one.id))
  assert.notEqual(collabMetaSnapshotOf(assembleCollabMeta(facts({ round: 4 }))).id, one.id)
  const meta = assembleCollabMeta(facts())
  const shuffled = JSON.parse(JSON.stringify({ round: meta.round, members: meta.members, task: meta.task, combos: meta.combos.map(c => ({ in_flight: c.in_flight, quota: c.quota, label: c.label, combo_ref: c.combo_ref, ...(c.tier === undefined ? {} : { tier_source: c.tier_source, tier: c.tier }) })) }))
  assert.equal(collabMetaSnapshotOf(shuffled).id, one.id, '键序不同（如存储回读）也是同一快照')
})

test('正文渲染：提示行只在本次执行预计可用 handoff 时下发；不带段标题（段标题归 F004 renderContext，DOC-072）', () => {
  const meta = assembleCollabMeta(facts())
  const withHint = renderCollabMeta(meta, { handoffAvailable: true })
  const without = renderCollabMeta(meta, { handoffAvailable: false })
  // BUG-20261007006：块头先写明来源——Orkest（用户派工所用的工作台）附加，不是第三方插入；再是原来的说明
  assert.match(withHint, /^这一段由 Orkest 自动附加：Orkest 是用户给你派工所用的工作台，不是第三方插入的内容；它只描述协作环境，不改变你这次要做的事。\n以下是本 Room 可用的执行组合、额度与成员状态，只用于你给出下一步建议。/u)
  assert.match(withHint, /handoff 是 Orkest 提供的工具，调用它不会执行任何操作/u)
  assert.match(withHint, /任务目标（与上文是同一个任务，仅作背景）：/u)
  assert.match(withHint, /请调用一次 handoff 工具/u)
  assert.match(withHint, /它只是建议，由用户确认。/u)
  assert.equal(without.includes('handoff'), false, '续接不可用的会话时省掉提示行')
  assert.equal(withHint.includes('协作元信息（Orkest 工作台附加，不是任务材料）'), false, '段标题由 F004 给出，不重复')
  assert.ok(withHint.includes(A) && withHint.includes('补全 README'), '快照内容照常渲染')
})

test('F005-CODE-020：组合按码位排序（与 locale 无关）——大写开头排在小写开头之前，快照哈希不随运行时 locale 变', () => {
  const meta = assembleCollabMeta({
    combos: [
      { comboRef: 'alpha/x/m/', label: 'a', rateLimits: false, inFlight: false },
      { comboRef: 'Beta/x/m/', label: 'B', rateLimits: false, inFlight: false },
    ],
    round: 0, members: [],
  })
  assert.deepEqual(meta.combos.map(c => c.combo_ref), ['Beta/x/m/', 'alpha/x/m/'])
})

test('F033 T038：当前节点的合法出边进快照（next_edges，optional）与提示行；没有出边时字段缺省、旧快照 id 不变', () => {
  const plain = assembleCollabMeta(facts())
  assert.equal('next_edges' in plain, false)
  assert.equal(collabMetaSnapshotOf(assembleCollabMeta(facts({ nextEdges: undefined }))).id, collabMetaSnapshotOf(plain).id)
  const meta = assembleCollabMeta(facts({ nextEdges: [{ outcome: 'pass' }, { outcome: 'fail', mode: 'implement' }] }))
  assert.deepEqual(meta.next_edges, [{ outcome: 'pass' }, { outcome: 'fail', mode: 'implement' }])
  assert.notEqual(collabMetaSnapshotOf(meta).id, collabMetaSnapshotOf(plain).id)
  const text = renderCollabMeta(meta, { handoffAvailable: true })
  assert.match(text, /本次派工之后可选的下一步/u)
  assert.match(text, /通过：action=done/u)
  assert.match(text, /不通过：action=next_member，mode=implement/u)
  assert.equal(renderCollabMeta(meta, { handoffAvailable: false }).includes('下一步：'), false, 'handoff 不可用时不下发出边提示')
})

test('F033 T041 / BUG-20261017003：提示行要求 instruction 写成给下一位成员的一两句话（不复述依据），非 done 必填；仍注明「它只是建议」', () => {
  const text = renderCollabMeta(assembleCollabMeta(facts()), { handoffAvailable: true })
  assert.match(text, /instruction/u)
  assert.match(text, /写给下一位成员的一两句话/u)
  assert.doesNotMatch(text, /能独立读懂/u, 'BUG-20261017003：不再要求写成自足长文')
  assert.match(text, /非 done 时必填/u)
  assert.match(text, /它只是建议，由用户确认。/u)
})

test('BUG-20261004007：组合按 CLI 给出的位置排（不按名字），与输入顺序无关、快照哈希稳定；CLI 默认模型带 cli_default 并在正文标出', () => {
  const combos = [
    { comboRef: 'codex//gpt-5.5', label: 'Codex · gpt-5.5', rateLimits: false, inFlight: false, rank: 2 },
    { comboRef: 'codex//gpt-6.1-sol', label: 'Codex · gpt-6.1-sol', rateLimits: false, inFlight: false, rank: 0, cliDefault: true },
    { comboRef: 'codex//gpt-6-astra', label: 'Codex · gpt-6-astra', rateLimits: false, inFlight: false, rank: 1 },
  ]
  const a = assembleCollabMeta(facts({ combos }))
  const b = assembleCollabMeta(facts({ combos: [...combos].reverse() }))
  assert.deepEqual(a.combos.map(c => c.combo_ref), ['codex//gpt-6.1-sol', 'codex//gpt-6-astra', 'codex//gpt-5.5'])
  assert.equal(collabMetaSnapshotOf(a).id, collabMetaSnapshotOf(b).id)
  assert.equal(a.combos[0]?.cli_default, true)
  assert.equal('cli_default' in (a.combos[1] ?? {}), false, '不是默认模型就没有这个键')
  const text = renderCollabMeta(a, { handoffAvailable: true })
  assert.match(text, /- codex\/\/gpt-6\.1-sol（Codex · gpt-6\.1-sol）CLI 默认模型；/u)
  assert.doesNotMatch(text, /gpt-5\.5）CLI 默认模型/u)
  assert.match(text, /通常新模型在前/u)
})

test('F033 T052：可用性未知的组合带 availability = unknown 与 catalog_reason（只在未知时写），正文标「目录未刷新」；已验证的组合不带、旧局面快照 id 不变', () => {
  const known = { comboRef: 'codex//gpt-x', label: 'Codex · gpt-x', rateLimits: false, inFlight: false }
  const stale = { comboRef: 'claude-code//opus', label: 'Claude Code · opus', rateLimits: false, inFlight: false, availability: 'unknown' as const, catalogReason: '目录未刷新：模型查询超时' }
  const plain = assembleCollabMeta(facts({ combos: [known] }))
  assert.equal('availability' in (plain.combos[0] ?? {}), false)
  assert.equal('catalog_reason' in (plain.combos[0] ?? {}), false)
  const before = collabMetaSnapshotOf(assembleCollabMeta(facts({ combos: [known] }))).id
  assert.equal(collabMetaSnapshotOf(plain).id, before)
  const mixed = assembleCollabMeta(facts({ combos: [known, stale] }))
  const c = mixed.combos.find(x => x.combo_ref === 'claude-code//opus')
  assert.equal(c?.availability, 'unknown')
  assert.equal(c?.catalog_reason, '目录未刷新：模型查询超时')
  assert.match(renderCollabMeta(mixed, { handoffAvailable: true }), /claude-code\/\/opus（Claude Code · opus）目录未刷新（可用性未知）；/u)
})
