/** BUG-20261211006: the approved panel stays in the viewport and keeps the full catalog scrollable. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openSoloDraft, newTask, SKIP, useEnv } from './support/orkest.ts'

const env = useEnv({ bulkModels: { 'e2e-limited': 53 } })
const panel = '[data-combo-panel]'
const input = '[data-combo-filter-input]'
const models = '[data-mention-model^="c:e2e-limited/"]'

test('模型目录全部可滚动，账号筛选与深度选择使用同一容器', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '模型选择面板：完整目录')
  await page.click('[data-mention-picker]')
  await page.locator('[data-combo-account="e2e-limited"]').click({ timeout: 30_000 })
  assert.equal(await page.locator(models).count(), 54)
  assert.equal(await page.locator('[data-combo-results]').evaluate(list => list.scrollHeight > list.clientHeight), true)
  const last = page.locator('[data-mention-model*="/bulk-model-52/"]')
  await last.click()
  const lead = await last.getAttribute('data-mention-model')
  assert.ok(lead)
  await page.locator(`[data-mention-option="${lead}"]`).click()
  assert.match(await page.locator('[data-mention-chip]').first().innerText(), /bulk-model-52/u)
  await page.click('[data-mention-picker]')
  assert.equal(await page.locator(models).first().getAttribute('data-mention-model'), lead)
  await page.keyboard.press('Escape')
  await page.locator(panel).waitFor({ state: 'detached' })
  await page.close()
})

test('新建会话窄屏面板保留搜索与关闭，筛选框可键盘操作', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await page.click('[data-rail-item="session"]')
  await openSoloDraft(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('[data-new-entry-combo-menu]').click()
  await page.locator(input).fill('bulk-model-52')
  const bounds = await page.locator(panel).boundingBox()
  assert.ok(bounds && bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= 390 && bounds.y + bounds.height <= 844, JSON.stringify(bounds))
  await page.locator('[data-new-entry-model*="/bulk-model-52/"]').waitFor({ timeout: 30_000 })
  assert.equal(await page.locator('[data-new-entry-model*="/bulk-model-52/"]').count(), 1)
  await page.keyboard.press('ArrowDown')
  assert.ok(await page.evaluate(() => document.activeElement?.closest('[data-combo-results]') !== null))
  await page.keyboard.press('Escape')
  await page.locator(panel).waitFor({ state: 'detached' })
  await page.close()
})
