/**
 * BUG-20261004006 — 任务工作面三栏：左栏与副栏可拖动，会话占剩余宽度；三栏有最小宽度；宽度记在本机、双击复原；
 * 副栏折叠时没有右分隔线，展开后宽度不变。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { Locator, Page } from 'playwright'

import { newTask, SKIP, useEnv } from './support/orkest.ts'

const env = useEnv()

async function widthOf(locator: Locator): Promise<number> {
  const box = await locator.boundingBox()
  assert.ok(box !== null, '元素可见')
  return Math.round(box.width)
}

/** 按住分隔线水平拖动 dx 像素。 */
async function drag(page: Page, which: 'left' | 'right', dx: number): Promise<void> {
  const box = await page.locator(`[data-pane-splitter="${which}"]`).boundingBox()
  assert.ok(box !== null, `${which} 分隔线可见`)
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx, y, { steps: 8 })
  await page.mouse.up()
}

test('BUG-20261004006：拖动两根分隔线调宽、受三栏最小宽度约束；刷新后保持；双击复原；副栏折叠再展开宽度不变', { skip: SKIP }, async () => {
  const page = await env.current.open()
  // 1400px 视口里工作面约 1120px：默认宽度下会话只剩约 550px，放不下下面的拖动幅度。
  await page.setViewportSize({ width: 1900, height: 900 })
  await newTask(page, '三栏宽度')
  // F056（FR-004 / T020）：默认标准模式收起右侧副栏，先切到「查证」模式再测三栏分隔线拖拽。
  await page.click('[data-layout-mode="inspect"]')
  const list = page.locator('[data-task-pane]')
  const side = page.locator('[data-side-panel="轨迹"]')
  const center = page.locator('[data-orkest-workbench] > main')
  await side.waitFor({ timeout: 20_000 })
  assert.equal(await widthOf(list), 258, '左栏默认 258px（基线）')
  assert.equal(await widthOf(side), 310, '副栏默认 310px（基线）')

  await drag(page, 'left', 100)
  assert.equal(await widthOf(list), 358, '左分隔线右拖 100px')
  await drag(page, 'right', -80)
  assert.equal(await widthOf(side), 390, '右分隔线左拖 80px')

  await drag(page, 'left', -1000)
  assert.equal(await widthOf(list), 200, '左栏最小 200px')
  await drag(page, 'right', 1000)
  assert.equal(await widthOf(side), 260, '副栏最小 260px')
  await drag(page, 'left', 3000)
  assert.equal(await widthOf(center), 480, '会话最小 480px：左栏拖到头为止')
  const leftMax = await widthOf(list)
  assert.equal(await page.locator('[data-pane-splitter="left"]').getAttribute('aria-valuenow'), String(leftMax))

  await page.reload()
  await page.click('[data-rail-item="task"]', { timeout: 30_000 })
  await page.locator('[data-task-row]').first().click()
  await side.waitFor({ timeout: 20_000 })
  assert.equal(await widthOf(list), leftMax, '刷新后左栏宽度保持（本机记忆）')
  assert.equal(await widthOf(side), 260, '刷新后副栏宽度保持')

  await page.locator('[data-pane-splitter="left"]').dblclick()
  assert.equal(await widthOf(list), 258, '双击左分隔线恢复默认')
  await page.locator('[data-pane-splitter="right"]').dblclick()
  assert.equal(await widthOf(side), 310, '双击右分隔线恢复默认')

  await drag(page, 'right', -40)
  await page.click('[aria-label="关闭过程栏"]')
  assert.equal(await page.locator('[data-pane-splitter="right"]').count(), 0, '副栏折叠时没有右分隔线')
  // F056（FR-004 / T020）：收起副栏切回标准模式，切回查证模式展开副栏后宽度保持不变。
  await page.click('[data-layout-mode="inspect"]')
  assert.equal(await widthOf(side), 350, '展开后宽度不变')
  await page.close()
})

test('BUG-20261004006：分隔线可用键盘调整（聚焦后方向键每次 16px）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '三栏宽度：键盘')
  await page.click('[data-layout-mode="inspect"]')
  await page.locator('[data-side-panel="轨迹"]').waitFor({ timeout: 20_000 })
  const splitter = page.locator('[data-pane-splitter="left"]')
  await splitter.dblclick()
  await splitter.focus()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  assert.equal(await widthOf(page.locator('[data-task-pane]')), 258 + 32)
  assert.equal(await splitter.getAttribute('role'), 'separator')
  await splitter.dblclick()
  await page.close()
})

test('BUG-20261004006：窗口变窄先压会话，会话到 480px 后再压两侧；变宽恢复期望宽度', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await page.setViewportSize({ width: 1900, height: 900 })
  await newTask(page, '三栏宽度：窗口变窄')
  await page.click('[data-layout-mode="inspect"]')
  const list = page.locator('[data-task-pane]')
  const side = page.locator('[data-side-panel="轨迹"]')
  const center = page.locator('[data-orkest-workbench] > main')
  await side.waitFor({ timeout: 20_000 })
  await drag(page, 'left', 100)
  await drag(page, 'right', -80)
  // F033 T023：竖栏改为 56px 收起轨道后，工作面多出约 200px；视口取 1200 才让 358 + 390 + 480 放不下、触发挤压（原为 1400）。
  await page.setViewportSize({ width: 1200, height: 900 })
  await page.waitForFunction(() => Math.round(document.querySelector('[data-orkest-workbench] > main')?.getBoundingClientRect().width ?? 0) === 480, undefined, { timeout: 5_000 })
  assert.equal(await widthOf(center), 480, '会话压到最小为止')
  assert.ok(await widthOf(list) < 358 && await widthOf(list) >= 200, '左栏被压，但不低于最小')
  assert.ok(await widthOf(side) < 390 && await widthOf(side) >= 260, '副栏被压，但不低于最小')
  await page.setViewportSize({ width: 1900, height: 900 })
  await page.waitForFunction(() => Math.round(document.querySelector('[data-task-pane]')?.getBoundingClientRect().width ?? 0) === 358, undefined, { timeout: 5_000 })
  assert.equal(await widthOf(side), 390, '窗口变宽后恢复用户拖出的宽度')
  await page.close()
})
