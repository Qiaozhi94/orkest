/**
 * F052 T034（`FR-011`, `AC-008`；design §6「组合选择：严格档下 dsh 原生成员置灰，副行写原因」）—— 组合选择按作用域审批档置灰：
 * 组合带执行器描述的 `unsupportedTiers` 且作用域档位在其中 → 叶子与模型行置灰、副行「<档名>不可用：<执行器给的原因>」；
 * 别的档、没声明的执行器、没给档（新建页默认档还没读回）都照常可选。输入框与新建页共用同一份模型。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import type { ComboOption } from '@qiaozhi/orkest-core-service/types'

import { mentionTreeOf, pickerTreeOf } from '../src/client/views/combo-picker/combo-picker-model.ts'

const REASON = '严格档依赖的 hook 插件已被 dsh 挪进 experimental'
const native: ComboOption = { comboRef: 'dsh-native//deepseek%2Fv4/', comboLabel: 'dsh · deepseek · v4', executorId: 'dsh-native', model: 'deepseek/v4', availability: 'available', unsupportedTiers: ['strict'], unsupportedTierReasons: { strict: REASON } }
const nativeHigh: ComboOption = { ...native, comboRef: 'dsh-native//deepseek%2Fv4/high', comboLabel: 'dsh · deepseek · v4 · high', effort: 'high' }
const codex: ComboOption = { comboRef: 'codex//g6/', comboLabel: 'Codex · g6', executorId: 'codex', model: 'g6', availability: 'available' }
const executors = [{ executorId: 'dsh-native', displayName: 'dsh', online: true }, { executorId: 'codex', displayName: 'Codex', online: true }]
const inputs = [native, nativeHigh, codex].map(c => ({ id: c.comboRef, combo: c }))

test('严格档：dsh 原生的模型行与各深度叶子都置灰，副行写原因；Codex 照常', () => {
  const tree = pickerTreeOf(inputs, executors, [], 0, 'strict')
  const dsh = tree.groups.find(g => g.executorId === 'dsh-native')?.models[0]
  assert.ok(dsh)
  assert.equal(dsh.disabled, true)
  assert.equal(dsh.note, `严格档不可用：${REASON}`)
  assert.deepEqual(dsh.leaves.map(l => [l.disabled, l.availability, l.note]), [[true, 'unavailable', `严格档不可用：${REASON}`], [true, 'unavailable', `严格档不可用：${REASON}`]])
  const cx = tree.groups.find(g => g.executorId === 'codex')?.models[0]
  assert.deepEqual([cx?.disabled, cx?.note], [false, undefined])
})

test('标准 / 自动档与没给档：dsh 原生照常可选（只按描述与档判）', () => {
  for (const tier of ['standard', 'auto', undefined] as const) {
    const dsh = pickerTreeOf(inputs, executors, [], 0, tier).groups.find(g => g.executorId === 'dsh-native')?.models[0]
    assert.deepEqual([dsh?.disabled, dsh?.note], [false, undefined], String(tier))
  }
})

test('输入框（mentionTreeOf）按作用域档同样置灰；输入框与新建页把档传进模型', () => {
  const targets = [{ key: `c:${native.comboRef}`, label: 'dsh', executorId: 'dsh-native', comboRef: native.comboRef }]
  const leaf = mentionTreeOf(targets, [native], executors, 0, 'strict').groups[0]?.models[0]?.leaves[0]
  assert.deepEqual([leaf?.disabled, leaf?.note], [true, `严格档不可用：${REASON}`])
  const src = (f: string) => readFileSync(new URL(`../src/client/views/${f}`, import.meta.url), 'utf8')
  assert.match(src('composer.tsx'), /<MentionPicker [^>]*tier=\{view\.approvalTier\}/u, '输入框传 RoomView 的作用域档')
  assert.match(src('combo-picker/mention-picker.tsx'), /mentionTreeOf\(targets, combos, executors, Date\.now\(\), tier\)/u)
  assert.match(src('new-entry/new-entry-card.tsx'), /pickerTreeOf\([^\n]*p\.pickerTier\)/u, '新建页按 pickerTierOf 算好的档（各上下文的行为见 new-entry-picker-tier.test.ts）')
  assert.match(src('new-entry/new-entry-pane.tsx'), /pickerTier=\{pickerTierOf\(context, choice\.shown, /u)
})
