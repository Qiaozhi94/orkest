/**
 * BUG-20261017014 / F062：实现做完后默认行为稳定保持「实现」（不再自动跳成「检视」），@ 已有成员直接续做原成员不派生 #2；
 * 仅当用户显式切到「检视」且 @ 常规成员时展示隔离提示，发出后路由到该组合的独立专职检视成员（`· 检视`）；
 * 推荐草稿带入的「检视」清空后恢复为 Host 默认行为「实现」。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { clearComposer, lastDispatch, newTask, send, SKIP, useEnv } from './support/orkest.ts'

const env = useEnv()

test('F062 / BUG-20261017014：实现结算后默认保持实现，@ 已有成员直接续做原成员、不派生编号成员', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, `续做稳定 ${String(Date.now())}`)
  await send(page, '先实现一版', ['c:e2e-full'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 30_000 })
  const firstName = await lastDispatch(page).locator('[data-member-name]').innerText()
  assert.equal(await page.locator('[data-mode-button]').getAttribute('data-mode-button'), 'implement')

  await page.click('[data-mention-picker]')
  await page.locator('[data-mention-option^="p:"]').first().click()
  assert.equal(await page.locator('[data-fresh-member-hint]').count(), 0)
  await page.fill('[data-orkest-composer-input]', '再跑一次测试确认')
  await page.click('[data-send]')
  await page.waitForFunction(() => document.querySelectorAll('[data-dispatch-row]').length >= 2, undefined, { timeout: 20_000 })
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 30_000 })
  assert.equal(await lastDispatch(page).locator('[data-member-name]').innerText(), firstName, '派给原成员，不派生编号成员')
  await page.close()
})

test('F062 / BUG-20261017014：显式选择检视并 @ 常规成员 → 展示隔离提示并路由到专职检视成员（不带 #2）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, `显式检视 ${String(Date.now())}`)
  await send(page, '先实现一版', ['c:e2e-full'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 30_000 })
  const firstName = await lastDispatch(page).locator('[data-member-name]').innerText()
  await page.click('[data-mention-picker]')
  await page.locator('[data-mention-option^="p:"]').first().click()
  await page.click('[data-mode-button]')
  await page.click('[data-mode-choice="verify"]')
  await page.locator('[data-reviewer-isolation-hint]').waitFor({ timeout: 10_000 })
  await page.locator('[data-dispatch-panel] [data-subject-select]').waitFor({ timeout: 10_000 })
  await page.fill('[data-orkest-composer-input]', '检视一下')
  await page.click('[data-send]')
  await page.waitForFunction(() => document.querySelectorAll('[data-dispatch-row]').length >= 2, undefined, { timeout: 20_000 })
  await lastDispatch(page).locator('[data-member-name]').waitFor({ timeout: 20_000 })
  const name = await lastDispatch(page).locator('[data-member-name]').innerText()
  assert.notEqual(name, firstName, '检视由独立检视成员执行')
  assert.match(name, / · 检视$/u, '使用专职检视标签，不派生 #n')
  await page.close()
})

test('F062 / BUG-20261017014 补：推荐草稿带入的「检视」清空后恢复默认「实现」，不滞留检视行为', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, `草稿带入检视 ${String(Date.now())}`)
  await send(page, '实现完交给检视 [handoff:e2e-full:verify]', ['c:e2e-full'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 30_000 })
  await page.locator('[data-mention-chip]').first().waitFor({ timeout: 15_000 })
  await clearComposer(page)
  await page.click('[data-mention-picker]')
  await page.locator('[data-mention-option^="p:"]').first().click()
  assert.equal(await page.locator('[data-mode-button]').getAttribute('data-mode-button'), 'implement')
  await page.close()
})
