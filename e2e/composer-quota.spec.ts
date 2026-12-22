/**
 * T040 — 输入框额度三态（spec FR-012 / AC-019）：有数值 / `unknown` + 口径 / 离线 + 原因；窗口已用 100% 时写明后果；
 * 任何额度状态下都不拦派工、不换组合。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { lastDispatch, mention, newTask, send, SKIP, useEnv } from './support/orkest.ts'
import { backToTasks, openRuntime, recheckAll, waitText } from './support/runtime.ts'

const env = useEnv()

test('有数值：按窗口结构化显示「5H:22%(HH:MM) 7D:23%(M/D HH:MM)」', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '额度：可读')
  await mention(page, 'c:e2e-full')
  const quota = page.locator('[data-quota]')
  await quota.waitFor()
  assert.equal(await quota.getAttribute('data-quota'), 'readable')
  // 同一天只显示 HH:MM、跨天加 M/D（copy.ts 的重置时刻格式）；5H 窗口的重置时刻在夜间会跨到次日。
  assert.match(await quota.innerText(), /5H:22%\((\d{1,2}\/\d{1,2} )?\d{2}:\d{2}\)/)
  assert.match(await quota.innerText(), /7D:23%\(\d{1,2}\/\d{1,2} \d{2}:\d{2}\)/)
  assert.equal(await page.locator('[data-quota-consequence]').count(), 0)
  await page.close()
})

test('窗口打满：打满的窗口标出来并写明后果，但照样能派工、组合不变', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '额度：打满')
  await mention(page, 'c:e2e-maxed')
  await page.locator('[data-quota="readable"]').waitFor()
  assert.match(await page.locator('[data-quota-window="full"]').innerText(), /^5H:100%/)
  assert.equal(await page.locator('[data-quota-consequence]').innerText(), '⚠ 提交将以失败告终 · 不自动更换组合')
  await page.fill('[data-orkest-composer-input]', '照样派')
  await page.click('[data-send]')
  await lastDispatch(page).waitFor({ timeout: 5_000 })
  assert.equal(await page.locator('[data-rejection]').count(), 0, '额度不拦派工')
  await lastDispatch(page).locator('[data-member-name]').waitFor({ timeout: 20_000 })
  assert.equal(await lastDispatch(page).locator('[data-member-name]').innerText(), 'maxed-model', '不自动更换组合')
  await page.close()
})

test('unknown：执行器不提供读数时只显示「—」，口径说明只在悬停提示里（BUG-20261017008）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '额度：读不出')
  await mention(page, 'c:e2e-limited')
  const quota = page.locator('[data-quota]')
  await quota.waitFor()
  assert.equal(await quota.getAttribute('data-quota'), 'unknown')
  assert.match(await quota.innerText(), /—/)
  assert.equal(await quota.getAttribute('title'), '额度读不出：替身未提供只读额度接口')
  assert.equal(await page.locator('[data-quota-note]').count(), 0, '口径说明不常显')
  await page.close()
})

test('离线：运行时继续标明状态，模型下拉隐藏该 CLI 的已有成员', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '额度：离线')
  await send(page, '先派一次', ['c:e2e-full'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  await env.current.dsh.setOffline('e2e-full', '替身未登录')
  try {
    await openRuntime(page)
    await recheckAll(page)
    // F055 T010：离线家族归入离线折叠组（默认折叠，展开后可见离线卡片与原因）
    await page.locator('[data-rt-offline-group]').waitFor({ timeout: 30_000 })
    if (await page.locator('[data-rt-offline-group]').getAttribute('data-expanded') === 'false') {
      await page.locator('[data-rt-offline-group] button').first().click()
    }
    await waitText(page, '[data-runtime-family-card="e2e-full"]', /离线|替身未登录/u, 30_000)
    await backToTasks(page)
    await page.locator('[data-task-row]').filter({ hasText: '额度：离线' }).click()
    await page.click('[data-mention-picker]')
    await page.locator('[data-combo-account="e2e-limited"]').waitFor({ timeout: 10_000 })
    assert.equal(await page.locator('[data-combo-account="e2e-full"], [data-mention-option^="p:"]').count(), 0)
  } finally {
    await env.current.dsh.setOffline('e2e-full', undefined)
  }
  await page.close()
})
