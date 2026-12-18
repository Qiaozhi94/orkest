/**
 * 空会话保留两行，底部会话四行起步，手动高度和自动长高共存。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { Page } from 'playwright'

import { newTask, send, SKIP, useEnv } from './support/orkest.ts'

const env = useEnv()

const INPUT = '[data-orkest-composer-input]'

async function metricsOf(page: Page): Promise<{ height: number; line: number; pad: number; scrolls: boolean }> {
  return page.locator(INPUT).evaluate(el => {
    const s = getComputedStyle(el)
    return {
      height: Math.round(el.getBoundingClientRect().height),
      line: Number.parseFloat(s.lineHeight),
      pad: Number.parseFloat(s.paddingTop) + Number.parseFloat(s.paddingBottom),
      scrolls: el.scrollHeight > el.clientHeight + 1 && s.overflowY === 'auto',
    }
  })
}

const lines = (n: number): string => Array.from({ length: n }, (_, i) => `第 ${String(i + 1)} 行`).join('\n')

test('自动长高：空着约 2 行；6 行内容长到 6 行；40 行封顶 14 行并在框内滚动；发出后进入底部 4 行', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '输入框自动长高')
  await page.locator(INPUT).waitFor({ timeout: 20_000 })
  assert.equal(await page.locator('[data-composer-resize]').count(), 0, '居中页不显示拖动手柄')

  const empty = await metricsOf(page)
  const rows = (m: { height: number; line: number; pad: number }): number => Math.round((m.height - m.pad) / m.line)
  assert.equal(rows(empty), 2, '空着约 2 行')

  await page.fill(INPUT, lines(6))
  assert.equal(rows(await metricsOf(page)), 6, '跟内容长到 6 行')

  await page.fill(INPUT, lines(40))
  const capped = await metricsOf(page)
  assert.equal(rows(capped), 14, '14 行封顶')
  assert.equal(capped.scrolls, true, '超出部分在框内滚动')

  // 发送键在卡片内、编辑区右下方。
  const card = await page.locator('[data-composer-card]').boundingBox()
  const key = await page.locator('[data-send]').boundingBox()
  const input = await page.locator(INPUT).boundingBox()
  assert.ok(card !== null && key !== null && input !== null)
  assert.ok(key.x + key.width <= card.x + card.width && key.y + key.height <= card.y + card.height, '发送键在卡片内')
  assert.ok(key.y >= input.y + input.height - 1 && key.x + key.width > card.x + card.width * 0.8, '发送键在右下角')

  await send(page, lines(3), ['c:e2e-full'])
  await page.locator('[data-dispatch-row]').first().waitFor({ timeout: 20_000 })
  assert.equal(rows(await metricsOf(page)), 4, '发出后进入底部输入区')
  await page.close()
})

test('BUG-20261012004：底部输入区可拖高并记忆，保留自动增长与发送键间距', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await page.setViewportSize({ width: 1440, height: 900 })
  await newTask(page, '输入区拖动')
  await send(page, '建立会话', ['c:e2e-full'])
  await page.locator('[data-dispatch-row]').first().waitFor()
  const input = page.locator(INPUT)
  await input.fill('两行\n草稿')
  assert.equal((await metricsOf(page)).height, 98)
  const grip = page.locator('[data-composer-resize]')
  const pos = await grip.boundingBox()
  assert.ok(pos)
  const x = pos.x + pos.width / 2
  const y = pos.y + pos.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x, y - 66, { steps: 4 })
  await page.mouse.up()
  assert.equal((await metricsOf(page)).height, 164)
  assert.equal(await input.inputValue(), '两行\n草稿')
  const taskId = await page.locator('[data-task-row][aria-current="true"]').getAttribute('data-task-row')
  assert.ok(taskId)
  await page.reload()
  await page.locator(`[data-task-row="${taskId}"]`).click()
  await grip.waitFor({ timeout: 10000 })
  assert.equal((await metricsOf(page)).height, 164)
  await input.fill(lines(10))
  assert.equal((await metricsOf(page)).height, 230)
  await input.fill('短文')
  assert.equal((await metricsOf(page)).height, 164)
  await grip.dblclick()
  assert.equal((await metricsOf(page)).height, 98)
  const rect = await input.boundingBox()
  const tools = await page.locator('[data-composer-toolbar]').boundingBox()
  assert.ok(rect && tools)
  assert.equal(tools.y - rect.y - rect.height, 12)
  await page.setViewportSize({ width: 390, height: 600 })
  await input.fill(lines(20))
  const key = await page.locator('[data-send]').boundingBox()
  assert.ok(key && key.y + key.height <= 600, '窄窗长文下发送键完整可见')
  await page.close()
})
