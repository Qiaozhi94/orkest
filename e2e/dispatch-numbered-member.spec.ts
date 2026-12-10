/**
 * F004 T033 — 编号成员显示（design DQ-004；对照基线稿 B2 / VS-08 与 B5 / VS-10）：`<组合> #n` + 「由检视派工创建」。
 * F033 T039：「验证」改称「检视」，并行调研不再可选——第二个编号成员改由再发一次检视得到。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { lastDispatch, mention, newTask, pickMode, send, SKIP, useEnv } from './support/orkest.ts'

const env = useEnv()

test('检视派工的成员显示为 #2 并标「由检视派工创建」；再发一次检视得到 #3', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '编号成员')
  await pickMode(page, 'implement')
  await send(page, '先实现一版', ['c:e2e-full'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })

  await page.click('[data-mode-button]')
  await page.click('[data-mode-option="verify"] input')
  await mention(page, 'p:')
  await page.locator('[data-dispatch-panel] [data-subject-select]').waitFor()
  await page.fill('[data-orkest-composer-input]', '验证一下')
  await page.click('[data-send]')
  const verify = page.locator('[data-dispatch-row][data-dispatch-mode="verify"]')
  await verify.locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  assert.match(await verify.locator('[data-member-name]').innerText(), /#2$/)
  assert.equal(await verify.locator('[data-member-origin]').innerText(), '由检视派工创建')

  await page.click('[data-mode-button]')
  await page.click('[data-mode-option="verify"] input')
  await mention(page, 'p:')
  await page.locator('[data-dispatch-panel] [data-subject-select]').waitFor()
  await page.fill('[data-orkest-composer-input]', '再检视一下')
  await page.click('[data-send]')
  // 等第二条检视行出现再取：`.last()` 在新行渲染前会落到第一条（已完成的 #2）上。
  const again = page.locator('[data-dispatch-row][data-dispatch-mode="verify"]').nth(1)
  await again.locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  assert.match(await again.locator('[data-member-name]').innerText(), /#3$/)
  assert.equal(await again.locator('[data-member-origin]').innerText(), '由检视派工创建')

  await page.click('[data-mention-picker]')
  const options = page.locator('[data-mention-option^="p:"]')
  await options.filter({ hasText: '#2' }).waitFor({ timeout: 10_000 })
  await options.filter({ hasText: '#3' }).waitFor({ timeout: 10_000 })
  const labels = await options.allInnerTexts()
  assert.ok(labels.some(l => /#2/.test(l)) && labels.some(l => /#3/.test(l)), labels.join(' | '))
  await page.close()
})
