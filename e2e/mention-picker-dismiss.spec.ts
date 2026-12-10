/**
 * BUG-20261017011：「@ 成员」列表点外面、按 Esc、切 tab 都会关闭；在列表里选人不受影响。
 * BUG-20261017004 起列表是 dsh `Menu`，关闭由 Menu 自己负责（本用例照旧守住行为）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { newTask, SKIP, useEnv } from './support/orkest.ts'

const env = useEnv()

test('BUG-20261017011：@ 列表 Esc / 点外面 / 切 tab 关闭，选人照常', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, `列表关闭 ${String(Date.now())}`)
  // BUG-20261017004：列表改为 dsh `Menu`（portal 到 body），以含 @ 选项的那张菜单为准；关闭规则沿用 Menu 自带的。
  const list = page.locator('[role="menu"]').filter({ has: page.locator('[data-mention-option], [data-mention-model]') })

  await page.click('[data-mention-picker]')
  await list.waitFor({ timeout: 5_000 })
  await page.keyboard.press('Escape')
  await list.waitFor({ state: 'detached', timeout: 3_000 })

  await page.click('[data-mention-picker]')
  await list.waitFor({ timeout: 5_000 })
  await page.mouse.click(700, 200)
  await list.waitFor({ state: 'detached', timeout: 3_000 })

  await page.click('[data-mention-picker]')
  await list.waitFor({ timeout: 5_000 })
  await page.click('[data-tab="overview"]')
  await list.waitFor({ state: 'detached', timeout: 3_000 })
  await page.click('[data-tab="room"]')

  await page.click('[data-mention-picker]')
  await page.locator('[data-mention-option^="c:e2e-full"]:not([data-effort])').first().click()
  assert.equal(await page.locator('[data-mention-chip]').count(), 1, '选人照常')
  await page.close()
})
