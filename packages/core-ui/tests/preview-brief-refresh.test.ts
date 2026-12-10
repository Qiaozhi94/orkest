/**
 * F016-CODE-083 —— 范围面板随草稿上「附 N 条 Finding」只读条刷新：
 * - 移除只读条后，预览带 `dropFindingBrief`（与发送同口径），面板不再把该组显示为固定勾选；换了草稿（另一条推荐）不沿用；
 * - `amendProposed` 晚于预览补附时，派工状态不变而 `finding_brief.ids` 变了——预览键也随之变，面板重取。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { previewBriefOf, previewDispatchKeyOf } from '../src/client/views/composer-model.ts'

test('F016-CODE-083：只读条对这条推荐移除时预览带 dropFindingBrief；未移除、换了推荐、不关联推荐都不带', () => {
  assert.deepEqual(previewBriefOf('dsp_rec', 'dsp_rec'), { dropFindingBrief: true })
  assert.deepEqual(previewBriefOf('dsp_rec', undefined), {})
  assert.deepEqual(previewBriefOf('dsp_other', 'dsp_rec'), {}, '换了草稿不沿用')
  assert.deepEqual(previewBriefOf(undefined, 'dsp_rec'), {}, '不再关联推荐')
})

test('F016-CODE-083：预览键含 finding_brief.ids——补附（状态不变）也让键变化', () => {
  const before = previewDispatchKeyOf([{ dispatch_id: 'dsp_rec', state: 'proposed' }])
  const amended = previewDispatchKeyOf([{ dispatch_id: 'dsp_rec', state: 'proposed', finding_brief: { ids: ['fnd_1', 'fnd_2'] } }])
  const more = previewDispatchKeyOf([{ dispatch_id: 'dsp_rec', state: 'proposed', finding_brief: { ids: ['fnd_1', 'fnd_2', 'fnd_3'] } }])
  assert.notDeepEqual(before, amended)
  assert.notDeepEqual(amended, more)
  assert.deepEqual(previewDispatchKeyOf([{ dispatch_id: 'dsp_rec', state: 'proposed', finding_brief: { ids: ['fnd_1', 'fnd_2'] } }]), amended, '同一份 brief 键稳定')
})

test('F016-CODE-083 接线（结构）：composer 的预览键纳入移除状态与 brief，预览入参带 previewBrief', () => {
  const src = readFileSync(new URL('../src/client/views/composer.tsx', import.meta.url), 'utf8')
  assert.match(src, /const previewBrief = previewBriefOf\(recommendationId, briefDroppedFor\)/u)
  assert.match(src, /const previewKey = JSON\.stringify\(\[[^\n]*previewBrief, previewDispatchKeyOf\(view\.dispatches\)\]\)/u)
  assert.match(src, /store\.previewContext\(\{[\s\S]*?\.\.\.previewBrief,\n\s*\}\)/u)
})
