/**
 * F016 T006（`FR-011`, `DR-002`, `IR-005`, `AC-013`；design §4「`handoff` 的 `evidence` 参数」）——Core 对 `evidence` 只校验形状与上限。
 *
 * - 不合 schema 的条目逐条拒绝（`invalid_shape`，含多余字段），超出条数上限的合并为一条（`over_limit`，F016-CODE-044），其余照收；
 * - `commands` 只在「验证」实例的 `design` / `impl` 节点收（否则 `commands_not_allowed`）；`failure_class` 只在执行派工收
 *   （`failure_class_not_allowed`）；独立 Room（无任务）整体 `no_task`；
 * - 结果随该次调用记在 `HandoffSuggestion.evidence`——建议本身被拒也照记；应答逐条写被拒条目与原因、收下的「将在本轮结束后登记」；
 * - `handoff` 工具 schema 带 `evidence`（全部对象 `additionalProperties: false`）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { HostToolCall } from '@qiaozhi/orkest-contracts'
import { BEHAVIOR_COMBO, executionIdOf, handoffSuggestionIdOf } from '@qiaozhi/orkest-core-domain'

import { HANDOFF_TOOL, HandoffIntake } from '../src/logic.ts'
import { evidenceNote, evidenceOf } from '../src/handoff-evidence.ts'
import { CLAUDE, DEFAULT_FACTS, dispatchHarness } from './support/dispatch-harness.ts'
import { delivered } from './support/mode-harness.ts'

const call = (executionId: string, callSeq: number, args: unknown): HostToolCall => ({ executionId, toolName: 'handoff', callSeq, args, via: 'callback' })
const plain = { hasTask: true, mode: 'implement' as const }

test('形状：逐条拒绝不合 schema 的条目（多余字段、缺必填、超长、超出条数），其余照收', () => {
  const r = evidenceOf({
    findings: [
      { severity: 'major', body: 'ok', path: 'src/a.ts', lines: { start: 3, end: 5 } },
      { severity: 'huge', body: 'x' },
      { severity: 'minor', body: 'x', extra: 1 },
      { severity: 'minor', body: 'x'.repeat(4001) },
    ],
    claim_results: [{ claim_id: 'clm_1', rev: 1, result: 'pass', refs: ['dispatch:dsp_1'] }, { claim_id: 'clm_1', rev: 0, result: 'pass' }],
    finding_updates: Array.from({ length: 51 }, (_, i) => ({ id: `fnd_${String(i)}`, state: 'acknowledged' })),
    surprise: [],
  }, plain)
  assert.ok(r !== undefined)
  assert.deepEqual(r.accepted.findings?.length, 1)
  assert.deepEqual(r.accepted.claim_results?.length, 1)
  assert.equal(r.accepted.finding_updates?.length, 50)
  assert.deepEqual(r.rejected.map(x => [x.field, x.index, x.reason]), [
    ['evidence', undefined, 'invalid_shape'],
    ['findings', 1, 'invalid_shape'], ['findings', 2, 'invalid_shape'], ['findings', 3, 'invalid_shape'],
    ['finding_updates', 50, 'over_limit'],
    ['claim_results', 1, 'invalid_shape'],
  ])
  assert.equal(evidenceOf(undefined, plain), undefined, '没有 evidence：记录里不写')
  assert.deepEqual(evidenceOf('nope', plain)?.rejected, [{ field: 'evidence', reason: 'invalid_shape' }])
})

test('F016-CODE-044：超出条数上限的条目合并为一条 over_limit（成员无视上限时被拒数组与应答正文有界）', () => {
  const r = evidenceOf({ findings: Array.from({ length: 1000 }, () => ({ severity: 'minor', body: 'x' })) }, plain)
  assert.equal(r?.accepted.findings?.length, 30)
  assert.deepEqual(r?.rejected, [{ field: 'findings', reason: 'over_limit', index: 30 }])
  assert.match(evidenceNote(r), /findings\[30\]（超出条数上限，自此往后全部未接收）/u)
})

test('F016-CODE-037：空 / 纯空白的清单命令按形状不合拒收（否则匹配任意调用为 modified 或空调用 passed）', () => {
  const r = evidenceOf({ commands: [{ command: '' }, { command: ' \t\n ' }, { command: 'npm test' }] }, { hasTask: true, mode: 'implement', node: { comboId: 'verify', nodeId: 'design' } })
  assert.deepEqual(r?.accepted.commands, [{ command: 'npm test' }])
  assert.deepEqual(r?.rejected.map(x => [x.field, x.index, x.reason]), [['commands', 0, 'invalid_shape'], ['commands', 1, 'invalid_shape']])
})

test('节点限定：commands 只在验证实例 design / impl 收；failure_class 只在执行派工收；独立 Room 整体 no_task', () => {
  const ev = { commands: [{ command: 'npm test', claim_ids: ['clm_1'] }], failure_class: { class: 'test_error', reason: '断言写反' } }
  const atImpl = evidenceOf(ev, { hasTask: true, mode: 'implement', node: { comboId: 'verify', nodeId: 'impl' } })
  assert.deepEqual([atImpl?.accepted.commands?.length, atImpl?.rejected.map(x => x.reason)], [1, ['failure_class_not_allowed']])
  const inDevelop = evidenceOf(ev, { hasTask: true, mode: 'implement', node: { comboId: 'develop', nodeId: 'implement' } })
  assert.deepEqual(inDevelop?.rejected.map(x => [x.field, x.reason]), [['commands', 'commands_not_allowed'], ['failure_class', 'failure_class_not_allowed']])
  const exec = evidenceOf(ev, { hasTask: true, mode: 'execute', node: { comboId: 'verify', nodeId: 'execute' } })
  assert.deepEqual([exec?.accepted.failure_class?.class, exec?.rejected.map(x => x.reason)], ['test_error', ['commands_not_allowed']])
  const room = evidenceOf({ findings: [{ severity: 'info', body: 'x' }] }, { hasTask: false, mode: 'implement' })
  assert.deepEqual([room?.accepted, room?.rejected], [{}, [{ field: 'evidence', reason: 'no_task' }]])
})

test('受理：evidence 记在该次调用的建议上（建议被拒也照记）；应答逐条写被拒原因、收下的说明登记时机', async () => {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  try {
    const d = await delivered(h, 'm-1', 'implement')
    const intake = new HandoffIntake({ ...h.f, comboFacts: async () => DEFAULT_FACTS, isReady: () => true })
    const exe = executionIdOf(d.dispatch_id)
    const evidence = { findings: [{ severity: 'major', body: 'ok' }, { severity: 'bad', body: 'x' }] }
    // 实现节点之后只能交给检视：这条建议（交给讨论）会被拒，evidence 照记。
    const v = await intake.onCall(call(exe, 1, { action: 'next_member', combo_ref: CLAUDE.comboRef, mode: 'discuss', instruction: 'i', reason: 'r', evidence }))
    assert.equal(v.ok, false)
    assert.match(v.text, /evidence 以下条目未接收：findings\[1\]（形状不合要求）/u)
    assert.match(v.text, /收下的 evidence 将在本轮结束后登记/u)
    const s = h.f.store.get('handoff_suggestions', handoffSuggestionIdOf(exe, 1))
    assert.deepEqual([s?.verdict, s?.evidence?.accepted.findings?.length, s?.evidence?.rejected.length], ['rejected', 1, 1])
    const again = await intake.onCall(call(exe, 1, { action: 'done', reason: 'r' }))
    // 重放按记录回应答（被拒建议的正文本来就比首次简短，F005 起如此）——evidence 说明照带。
    assert.match(again.text, /evidence 以下条目未接收：findings\[1\]/u)
  } finally { await h.f.close() }
})

test('工具 schema：evidence 各数组带上限、对象不收多余字段', () => {
  const ev = (HANDOFF_TOOL.inputSchema as { properties: Record<string, { properties: Record<string, { maxItems?: number; items?: { additionalProperties?: boolean } }>; additionalProperties?: boolean }> }).properties.evidence
  assert.ok(ev)
  assert.equal(ev.additionalProperties, false)
  assert.deepEqual(Object.fromEntries(Object.entries(ev.properties).filter(([, v]) => v.maxItems !== undefined).map(([k, v]) => [k, v.maxItems])),
    { findings: 30, finding_updates: 50, claim_results: 50, claim_proposals: 20, commands: 20 })
  for (const [k, v] of Object.entries(ev.properties)) if (v.items !== undefined) assert.equal(v.items.additionalProperties, false, k)
  void BEHAVIOR_COMBO
})
