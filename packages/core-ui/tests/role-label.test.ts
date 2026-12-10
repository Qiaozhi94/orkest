/**
 * F033 T040（`FR-015`, `AC-015`；design §2「标签映射（D-019）」）：「这次给了它什么」与派工弹窗预告按（角色, 行为）显示基线标签。
 *
 * - 检视：goal →「完成要求」、result →「产出与 diff」、history →「实现过程对话」，平时是隔离反证行
 *   「—（不提供）」，扩大覆盖时列出并降级；
 * - 实现（含历史返工派工）：result →「上次结果」；
 * - 不改角色枚举与存储，派工弹窗的「会给它：…」与事后标签用同一个映射。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { ContextPreview } from '@qiaozhi/orkest-core-service/types'

import { givesTextOf, missingCopyOf, MODES } from '../src/client/dispatch-model.ts'
import { emptyRoleTextOf, givenRolesOf, roleLabelOf } from '../src/client/role-label.ts'

const preview = (patch: Partial<ContextPreview>): ContextPreview => ({ ok: true, mode: 'verify', groups: [], missing: [], candidates: [], pasteHint: false, defaultMode: 'implement', ...patch })

test('检视派工：完成要求 / 产出与 diff / 实现过程对话', () => {
  assert.deepEqual((['goal', 'result', 'history'] as const).map(r => roleLabelOf(r, 'verify')), ['完成要求', '产出与 diff', '实现过程对话'])
})

test('实现与历史返工派工的 result 显示「上次结果」；其余行为与历史派工保持原标签', () => {
  assert.equal(roleLabelOf('result', 'implement'), '上次结果')
  assert.equal(roleLabelOf('result', 'rework'), '上次结果')
  assert.equal(roleLabelOf('goal', 'implement'), '目标')
  assert.equal(roleLabelOf('history', 'discuss'), '历史')
  assert.equal(roleLabelOf('result', undefined), '结果')
  assert.equal(roleLabelOf('verdict', 'rework'), '验证意见')
})

test('反证行：检视的「实现过程对话」没有来源时写「—（不提供）」；扩大覆盖时照常列出（由调用方标降级）；其余角色「—（本次无）」', () => {
  assert.equal(emptyRoleTextOf('history', 'verify'), '—（不提供）')
  assert.equal(emptyRoleTextOf('history', 'implement'), '—（本次无）')
  assert.equal(emptyRoleTextOf('plan', 'verify'), '—（本次无）')
})

test('检视派工的行固定出现完成要求、产出与 diff、实现过程对话（即使为空，也要有反证行）；协作元信息只在有时出现', () => {
  const rows = givenRolesOf('verify', [])
  for (const r of ['goal', 'result', 'history'] as const) assert.ok(rows.includes(r), r)
  assert.equal(rows.includes('collab_meta'), false)
  assert.ok(givenRolesOf('verify', ['collab_meta']).includes('collab_meta'))
})

test('预告与事后同一个映射：「会给它：…」用行为标签；没有预览时的静态说明也用基线标签', () => {
  const p = preview({ groups: [
    { role: 'goal', title: '', items: [{ kind: 'task', id: 't', role: 'goal', delivery: 'rendered', label: 'g' }] },
    { role: 'result', title: '', items: [{ kind: 'answer', id: 'a', role: 'result', delivery: 'rendered', label: 'a' }] },
  ] })
  assert.equal(givesTextOf(p, 'verify'), '完成要求 + 产出与 diff')
  assert.equal(givesTextOf(preview({ ...p, mode: 'implement' }), 'implement'), '目标 + 上次结果')
  assert.match(MODES.find(m => m.mode === 'verify')!.gives, /完成要求 \+ 产出与 diff/u)
  assert.match(MODES.find(m => m.mode === 'verify')!.gives, /实现过程对话/u)
  const missing = missingCopyOf(preview({ missing: [{ role: 'result', reason: 'no_candidate', required: true }] }), 'verify')
  assert.match(missing[0]!.text, /缺「产出与 diff」/u)
})
