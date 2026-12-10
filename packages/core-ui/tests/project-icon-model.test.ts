/**
 * F042 T016（`FR-009`、`AC-009`）—— 项目图标：预置项都合法、粘贴判定与服务端同一函数、徽标回落两字母符号、保存时 icon 的传法。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { isProjectIcon } from '@qiaozhi/orkest-core-domain'

import { PROJECT_ICON_PRESETS, iconInputOf, iconUpdateOf, projectBadgeOf } from '../src/client/views/project/project-icon-model.ts'

test('预置一行都是合法图标（与服务端写入校验同一函数）', () => {
  assert.ok(PROJECT_ICON_PRESETS.length >= 6)
  for (const e of PROJECT_ICON_PRESETS) assert.equal(isProjectIcon(e), true, e)
})

test('粘贴：去空白后恰好一个 emoji 才收；两个、文字、空都不收', () => {
  assert.deepEqual(iconInputOf(' 🦊 '), { ok: true, icon: '🦊' })
  assert.deepEqual(iconInputOf('👩‍💻'), { ok: true, icon: '👩‍💻' }, 'ZWJ 序列算一个字素')
  for (const bad of ['', 'ab', '🦊🦊', 'A', '1']) assert.equal(iconInputOf(bad).ok, false, bad)
})

test('徽标：有图标用图标，没有回落两字母符号', () => {
  assert.deepEqual(projectBadgeOf({ title: 'Orkest', icon: '🎨' }), { kind: 'icon', text: '🎨' })
  assert.deepEqual(projectBadgeOf({ title: 'reference-app' }), { kind: 'symbol', text: 'RA' })
})

test('保存时 icon 的传法：没动不传、设置传字符串、清除传 null', () => {
  assert.deepEqual(iconUpdateOf('🎨', '🎨'), {})
  assert.deepEqual(iconUpdateOf(undefined, undefined), {})
  assert.deepEqual(iconUpdateOf(undefined, '🦊'), { icon: '🦊' })
  assert.deepEqual(iconUpdateOf('🎨', '🦊'), { icon: '🦊' })
  assert.deepEqual(iconUpdateOf('🎨', undefined), { icon: null })
})
