/**
 * F052 T060：dsh 0.2.2 竖栏设置入口改成账号菜单后，运行时页「dsh 原生」的「去配置」仍要打开设置（`dsh-settings-opener.ts`）。
 * 行为用 document 替身测；上游锚点（设置图标的 sprite id、账号菜单里「设置」行带设置图标）对钉住版本与源码镜像核对。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { openDshSettings, SETTINGS_MENU_ITEM, SETTINGS_TRIGGER } from '../src/client/dsh-settings-opener.ts'
import type { OpenerDocument } from '../src/client/dsh-settings-opener.ts'

interface Fake { doc: OpenerDocument; clicks: string[]; later: (fn: () => void, ms: number) => void; flush: () => void }

/** 触发按钮属性给定；`menuAfter` = 触发后再过几次重试菜单行才出现（undefined 表示永不出现）。 */
function fake(attrs: Record<string, string> | undefined, menuAfter?: number): Fake {
  const clicks: string[] = []
  let opened = false
  let polls = 0
  const queue: (() => void)[] = []
  const trigger = attrs === undefined ? null : { click: () => { clicks.push('trigger'); opened = true }, getAttribute: (n: string) => attrs[n] ?? null }
  const item = { click: () => { clicks.push('settings-item') }, getAttribute: () => null }
  const doc: OpenerDocument = {
    querySelector(sel) {
      if (sel === SETTINGS_TRIGGER) return trigger
      if (sel === SETTINGS_MENU_ITEM) {
        const open = opened || attrs?.['aria-expanded'] === 'true'
        if (!open || menuAfter === undefined) return null
        return polls++ >= menuAfter ? item : null
      }
      throw new Error(`未预期的选择器 ${sel}`)
    },
  }
  return { doc, clicks, later: fn => { queue.push(fn) }, flush: () => { while (queue.length > 0) queue.shift()?.() } }
}

test('0.2.1 形态（入口直接开设置弹窗）：只点入口一次，不找菜单', () => {
  const f = fake({ 'aria-haspopup': 'dialog' }, 0)
  assert.equal(openDshSettings(f.doc, f.later), true)
  f.flush()
  assert.deepEqual(f.clicks, ['trigger'])
})

test('0.2.2 形态（账号菜单）：点入口、等菜单出现后点「设置」行', () => {
  const f = fake({ 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, 3)
  assert.equal(openDshSettings(f.doc, f.later), true)
  assert.deepEqual(f.clicks, ['trigger'], '菜单还没出现时只点了入口')
  f.flush()
  assert.deepEqual(f.clicks, ['trigger', 'settings-item'])
})

test('账号菜单已开着：不再点入口（再点会关掉菜单），直接点「设置」行', () => {
  const f = fake({ 'aria-haspopup': 'menu', 'aria-expanded': 'true' }, 0)
  openDshSettings(f.doc, f.later)
  assert.deepEqual(f.clicks, ['settings-item'])
})

test('菜单行一直不出现：有限次重试后放弃，不抛错', () => {
  const f = fake({ 'aria-haspopup': 'menu' }, undefined)
  openDshSettings(f.doc, f.later)
  f.flush()
  assert.deepEqual(f.clicks, ['trigger'])
})

test('竖栏没有设置入口：返回 false、什么都不点', () => {
  const f = fake(undefined)
  assert.equal(openDshSettings(f.doc, f.later), false)
  assert.deepEqual(f.clicks, [])
})

test('upstream (F052)：钉住版本的 ui-primitives 有设置图标的 sprite symbol `dsw-icon-settings-outline-medium`（菜单行按它认）', () => {
  const require = createRequire(import.meta.url)
  const lib = join(dirname(require.resolve('@deepseek-ai/dsh-client-ui-primitives/package.json')), 'lib', 'index.js')
  const src = readFileSync(lib, 'utf8')
  assert.match(src, /dsw-icon-\$\{glyph\}-\$\{weight\}/u, 'symbol id 规则 dsw-icon-<glyph>-<weight>')
  assert.match(src, /["']settings-outline["']\s*:/u, '有 settings-outline 字形')
  assert.ok(SETTINGS_MENU_ITEM.includes('svg[data-icon^="dsw-icon-settings-outline"]'))
})

test('upstream (F052)：源码镜像里账号菜单的「设置」行带 IconSettingsOutlineMedium、入口是 aria-haspopup="menu"、产品图标渲染 data-icon', (t) => {
  const mirror = process.env.DSH_MIRROR
  if (mirror === undefined || !existsSync(join(mirror, 'packages'))) { t.diagnostic('DSH_MIRROR 未设为 dsh 源码检出：跳过'); return }
  const menu = readFileSync(join(mirror, 'packages', 'client', 'ui-settings-account', 'src', 'client', 'AccountMenu.tsx'), 'utf8')
  assert.match(menu, /\{\s*id:\s*'settings',\s*label:\s*t\('settings'\),\s*icon:\s*<IconSettingsOutlineMedium\b/u)
  assert.match(menu, /aria-haspopup="menu"/u)
  const icons = readFileSync(join(mirror, 'packages', 'client', 'ui-primitives', 'src', 'icons', 'index.tsx'), 'utf8')
  assert.match(icons, /export const IconSettingsOutlineMedium = productIcon\('settings-outline', 'medium'\)/u)
  assert.match(icons, /data-icon=\{id\}/u)
  const row = readFileSync(join(mirror, 'packages', 'client', 'ui-primitives', 'src', 'MenuRow.tsx'), 'utf8')
  assert.match(row, /role="menuitem"/u)
})
