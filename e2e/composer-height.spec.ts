/**
 * 输入框随内容自动长高（2026-10-12 用户选定，照 dsh 原生；取代 BUG-20261012004 的拖动调高度）：空着约 2 行，跟内容长、
 * 14 行封顶并在框内滚动；发出后缩回。发送键在输入框卡片内的右下角。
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

test('自动长高：空着约 2 行；6 行内容长到 6 行；40 行封顶 14 行并在框内滚动；发出后缩回 2 行', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '输入框自动长高')
  await page.locator(INPUT).waitFor({ timeout: 20_000 })
  assert.equal(await page.locator('[data-composer-resize]').count(), 0, '不再有拖动分隔线')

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
  assert.equal(rows(await metricsOf(page)), 2, '发出后缩回 2 行')
  await page.close()
})
