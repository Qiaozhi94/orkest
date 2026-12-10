/**
 * BUG-20261017014：实现做完后缺省行为推进到「检视」；此时 @ 已有成员，输入框上方提示「会新开一位独立成员」，
 * 点「改为续做」后派给原成员（不出现编号成员）。不点则照旧新开编号成员（检视的独立性不放宽）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { clearComposer, lastDispatch, newTask, send, SKIP, useEnv } from './support/orkest.ts'

const env = useEnv()

test('BUG-20261017014：缺省检视 + @ 已有成员 → 提示并可一键改为续做，派给原成员', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, `续做提示 ${String(Date.now())}`)
  await send(page, '先实现一版', ['c:e2e-full'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 30_000 })
  const firstName = await lastDispatch(page).locator('[data-member-name]').innerText()
  await page.locator('[data-mode-button]', { hasText: '检视' }).waitFor({ timeout: 15_000 })

  await page.click('[data-mention-picker]')
  await page.locator('[data-mention-option^="p:"]').first().click()
  const hint = page.locator('[data-fresh-member-hint]')
  await hint.waitFor({ timeout: 10_000 })
  assert.match(await hint.innerText(), /检视会新开一位独立成员，不是 .+ 本人/u)

  await page.click('[data-fresh-member-continue]')
  assert.equal(await hint.count(), 0, '改为续做后提示消失')
  assert.match(await page.locator('[data-mode-button]').innerText(), /实现/u)
  await page.fill('[data-orkest-composer-input]', '再跑一次测试确认')
  await page.click('[data-send]')
  await page.waitForFunction(() => document.querySelectorAll('[data-dispatch-row]').length >= 2, undefined, { timeout: 20_000 })
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 30_000 })
  assert.equal(await lastDispatch(page).locator('[data-member-name]').innerText(), firstName, '派给原成员，不是编号成员')
  await page.close()
})

test('BUG-20261017014：不点「改为续做」照旧按检视新开编号成员（检视的独立性不放宽）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, `照旧检视 ${String(Date.now())}`)
  await send(page, '先实现一版', ['c:e2e-full'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 30_000 })
  const firstName = await lastDispatch(page).locator('[data-member-name]').innerText()
  await page.locator('[data-mode-button]', { hasText: '检视' }).waitFor({ timeout: 15_000 })
  await page.click('[data-mention-picker]')
  await page.locator('[data-mention-option^="p:"]').first().click()
  await page.locator('[data-fresh-member-hint]').waitFor({ timeout: 10_000 })
  await page.fill('[data-orkest-composer-input]', '检视一下')
  await page.click('[data-send]')
  await page.waitForFunction(() => document.querySelectorAll('[data-dispatch-row]').length >= 2, undefined, { timeout: 20_000 })
  await lastDispatch(page).locator('[data-member-name]').waitFor({ timeout: 20_000 })
  const name = await lastDispatch(page).locator('[data-member-name]').innerText()
  assert.notEqual(name, firstName, '检视新开了成员')
  assert.match(name, /#\d+$/u, '新成员带编号')
  await page.close()
})

test('BUG-20261017014 补：推荐草稿带入的「检视」不算用户选的——清空草稿再 @ 原成员仍提示', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, `草稿带入检视 ${String(Date.now())}`)
  await send(page, '实现完交给检视 [handoff:e2e-full:verify]', ['c:e2e-full'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 30_000 })
  await page.locator('[data-mention-chip]').first().waitFor({ timeout: 15_000 })
  await clearComposer(page)
  await page.click('[data-mention-picker]')
  await page.locator('[data-mention-option^="p:"]').first().click()
  await page.locator('[data-fresh-member-hint]').waitFor({ timeout: 10_000 })
  await page.close()
})
