/**
 * F040 T011 / UX-001 —— 深度子菜单「不准？」只给深度目录可重读的执行器（组合带 `effortsRefreshable`），且调用方给了重读入口；
 * 没有深度子菜单的模型不给；选中「不准？」解析回对应模型；解释文案一句、不含时间。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { ComboOption } from '@qiaozhi/orkest-core-service/types'

import { pickerTreeOf } from '../src/client/views/combo-picker/combo-picker-model.ts'
import type { PickerTree } from '../src/client/views/combo-picker/combo-picker-model.ts'
import { EFFORT_REFRESH_ITEM, effortRefreshExplain, refreshIdOf, refreshTargetOf } from '../src/client/views/combo-picker/effort-refresh-copy.ts'

const combo = (executorId: string, model: string, effort?: string, refreshable = false): ComboOption => ({
  comboRef: `c:${executorId}/${model}${effort === undefined ? '' : `@${effort}`}`, comboLabel: `${executorId} · ${model}${effort === undefined ? '' : ` · ${effort}`}`, executorId, model,
  ...(effort === undefined ? {} : { effort }), ...(refreshable ? { effortsRefreshable: true as const } : {}),
})
const treeOf = (combos: readonly ComboOption[]): PickerTree => pickerTreeOf(combos.map(c => ({ id: c.comboRef, combo: c })), [{ executorId: 'opencode', displayName: 'OpenCode' }])
const refreshIds = (tree: PickerTree, enabled: boolean): string[] => tree.groups.flatMap(g => g.models).map(m => refreshIdOf(m, enabled)).filter((id): id is string => id !== undefined)

test('F040 T011：可重读的执行器、有深度子菜单的模型 → 「不准？」；选中它解析回执行器与模型', () => {
  const tree = treeOf([combo('opencode', 'go/m1', undefined, true), combo('opencode', 'go/m1', 'high', true), combo('codex', 'g6'), combo('codex', 'g6', 'high')])
  assert.deepEqual(refreshIds(tree, true), ['m:opencode//go/m1#refresh'])
  assert.deepEqual(refreshTargetOf(tree, [{ executorId: 'opencode', displayName: 'OpenCode' }], 'm:opencode//go/m1#refresh'), { key: 'm:opencode//go/m1', executorId: 'opencode', executorName: 'OpenCode', model: 'go/m1' })
  assert.equal(refreshTargetOf(tree, [], 'c:opencode/go/m1@high'), undefined, '普通叶子不是「不准？」')
  assert.equal(EFFORT_REFRESH_ITEM, '不准？')
})

test('F040 T011：没给重读入口 / 模型没有深度子菜单 / 执行器不可重读 → 不给「不准？」', () => {
  assert.deepEqual(refreshIds(treeOf([combo('opencode', 'go/m1', undefined, true), combo('opencode', 'go/m1', 'high', true)]), false), [])
  assert.deepEqual(refreshIds(treeOf([combo('opencode', 'go/flat', undefined, true)]), true), [])
  assert.deepEqual(refreshIds(treeOf([combo('codex', 'g6'), combo('codex', 'g6', 'high')]), true), [])
})

test('F040 T011：解释文案一句、带执行器名、不含时间', () => {
  const text = effortRefreshExplain('OpenCode')
  assert.equal(text, '档位是第一次用这个模型时从 OpenCode 读来存下的；OpenCode 升级后可能有变化。')
  assert.doesNotMatch(text, /\d{1,2}:\d{2}|前|于 \d/u)
})
