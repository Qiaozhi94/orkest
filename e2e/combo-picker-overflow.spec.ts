/**
 * BUG-20261020002 —— 组合菜单在模型很多时不超出视口：替身 e2e-limited 追加 53 个模型（各带深度，dsh Menu 因此不滚动）。
 * - 打开即在视口内：每组前 3 项 + 「更多（N）…」，菜单卡片整体在视口里；
 * - 任一模型都能在视口内选到：逐个过滤 54 个模型，命中行都在视口内；选中走深度子菜单照常；
 * - 「更多（N）…」限定到该执行器（标签可清除），每组最多 8 项 + 「还有 K 项，继续输入」；
 * - Esc 先清过滤、再按一次关闭；刚选过的模型下次打开排进该组前 3 项（最近使用写入本浏览器）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Locator, Page } from 'playwright'

import { newTask, SKIP, useEnv } from './support/orkest.ts'

const env = useEnv({ bulkModels: { 'e2e-limited': 53 } })
const VIEWPORT_HEIGHT = 900
const BULK = Array.from({ length: 53 }, (_, i) => `bulk-model-${String(i).padStart(2, '0')}`)

async function inViewport(locator: Locator, what: string): Promise<void> {
  const box = await locator.boundingBox()
  assert.ok(box !== null, `${what}：没有布局`)
  assert.ok(box.y >= 0 && box.y + box.height <= VIEWPORT_HEIGHT, `${what} 在视口外：y=${String(box.y)} h=${String(box.height)}`)
}

const menu = (page: Page): Locator => page.locator('[role="menu"]').first()
const modelRow = (page: Page, model: string): Locator => page.locator(`[data-mention-model*="/${model}/"], [data-mention-option*="/${model}/"]:not([data-effort])`).first()

test('打开即在视口内：每组前 3 项 + 「更多（51）…」，菜单卡片整体在视口里', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '组合菜单：模型很多')
  await page.click('[data-mention-picker]')
  const more = page.locator('[data-combo-more="e2e-limited"]')
  await more.waitFor({ timeout: 30_000 })
  assert.equal(await more.innerText(), '更多（51）…')
  assert.equal(await page.locator('[data-mention-model^="c:e2e-limited/"]').count(), 3)
  await inViewport(menu(page), '菜单卡片')
  await inViewport(page.locator('[data-combo-filter-input]'), '过滤框')
  assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute('data-combo-filter-input')), true, '打开时焦点在过滤框')
  await page.keyboard.press('ArrowDown')
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('role')), 'menuitem', '↓ 从过滤框进入列表')
  await page.click('[data-mention-picker]')
  await page.close()
})

test('任一模型都能在视口内选到：逐个过滤 54 个模型，命中行都在视口内；选最后一个走深度子菜单照常进成员', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '组合菜单：逐个过滤')
  await page.click('[data-mention-picker]')
  const input = page.locator('[data-combo-filter-input]')
  await input.waitFor({ timeout: 30_000 })
  for (const model of ['limited-model', ...BULK]) {
    await input.fill(model)
    const row = modelRow(page, model)
    await row.waitFor({ timeout: 10_000 })
    await inViewport(row, model)
    await inViewport(menu(page), `过滤 ${model} 时的菜单卡片`)
  }
  await input.fill('bulk-model-52')
  const row = modelRow(page, 'bulk-model-52')
  const lead = await row.getAttribute('data-mention-model')
  assert.ok(lead !== null)
  await row.click()
  await page.locator(`[data-mention-option="${lead}"]`).click()
  await page.locator('[data-mention-chip]').first().waitFor({ timeout: 10_000 })
  assert.match(await page.locator('[data-mention-chip]').first().innerText(), /bulk-model-52/)
  // 刚选过：下次打开排进该组前 3 项。
  await page.click('[data-mention-picker]')
  await modelRow(page, 'bulk-model-52').waitFor({ timeout: 10_000 })
  await page.click('[data-mention-picker]')
  await page.close()
})

test('「更多（N）…」限定到该执行器：标签可清除，最多 8 项 + 「还有 K 项」；Esc 先清限定、再按一次关闭', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '组合菜单：更多')
  await page.click('[data-mention-picker]')
  await page.locator('[data-combo-more="e2e-limited"]').click()
  await page.locator('[data-combo-filter-scope]').waitFor({ timeout: 10_000 })
  assert.match(await page.locator('[data-combo-filter-scope]').innerText(), /e2e-limited|：/)
  assert.equal(await page.locator('[data-mention-model^="c:e2e-limited/"]').count(), 8)
  assert.match(await page.locator('[data-combo-narrow="e2e-limited"]').innerText(), /还有 46 项，继续输入/)
  assert.equal(await page.locator('[data-mention-option^="c:e2e-full/"]').count(), 0, '限定后只列该执行器')
  await inViewport(menu(page), '限定后的菜单卡片')
  await page.keyboard.press('Escape')
  await page.locator('[data-combo-filter-scope]').waitFor({ state: 'detached', timeout: 10_000 })
  assert.equal(await menu(page).count(), 1, '第一次 Esc 只清限定，菜单还开着')
  await page.locator('[data-combo-filter-input]').fill('bulk')
  await page.keyboard.press('Escape')
  assert.equal(await page.locator('[data-combo-filter-input]').inputValue(), '', 'Esc 先清过滤文字')
  assert.equal(await menu(page).count(), 1)
  await page.keyboard.press('Escape')
  await menu(page).waitFor({ state: 'detached', timeout: 10_000 })
  await page.close()
})

/** 过滤框没被列表盖住：两块不相交，输入框中心点上就是输入框本身（被盖住时是菜单行）。 */
async function filterVisible(page: Page, what: string): Promise<void> {
  const box = await page.locator('[data-combo-filter]').boundingBox()
  const list = await menu(page).boundingBox()
  assert.ok(box !== null && list !== null, `${what}：没有布局`)
  const overlap = box.x < list.x + list.width && list.x < box.x + box.width && box.y < list.y + list.height && list.y < box.y + box.height
  assert.equal(overlap, false, `${what}：列表压住了过滤框（框 y=${String(box.y)}..${String(box.y + box.height)}，列表 y=${String(list.y)}..${String(list.y + list.height)}）`)
  assert.equal(await page.evaluate(() => {
    const input = document.querySelector('[data-combo-filter-input]')!
    const r = input.getBoundingClientRect()
    return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === input
  }), true, `${what}：输入框中心点上不是输入框`)
  await inViewport(page.locator('[data-combo-filter]'), `${what}的过滤框`)
  await inViewport(menu(page), `${what}的列表`)
}

test('BUG-20261027001：会话新建页（触发键在视口中部偏下）——过滤框不被列表盖住；点「更多」后真用键盘输入，看得见、列表跟着过滤', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await page.click('[data-rail-item="session"]')
  await page.click('[data-threads-new]')
  await page.locator('[data-new-entry-combo-menu]').click()
  await page.locator('[data-combo-more="e2e-limited"]').waitFor({ timeout: 30_000 })
  await filterVisible(page, '刚打开')
  await page.locator('[data-combo-more="e2e-limited"]').click()
  await page.locator('[data-combo-filter-scope]').waitFor({ timeout: 10_000 })
  await filterVisible(page, '点「更多」后')
  await page.keyboard.type('model-4', { delay: 20 })
  assert.equal(await page.locator('[data-combo-filter-input]').inputValue(), 'model-4', '键盘输入进了过滤框')
  await page.locator('[data-combo-narrow="e2e-limited"]', { hasText: '还有 2 项' }).waitFor({ timeout: 10_000 })
  await filterVisible(page, '输入后')
  await page.close()
})
