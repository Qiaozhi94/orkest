/**
 * BUG-20261017015：空会话（居中输入框）里粘贴长文，输入框长高后发送键仍在视口内。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { mention, newTask, SKIP, useEnv } from './support/orkest.ts'

const env = useEnv()

test('BUG-20261017015：居中形态下长文撑高输入框，发送键不被挤出屏幕', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await page.setViewportSize({ width: 1280, height: 720 })
  await newTask(page, `居中长文 ${String(Date.now())}`)
  await page.locator('[data-room-hero]').waitFor({ timeout: 10_000 })
  await mention(page, 'c:e2e-full')
  await page.fill('[data-orkest-composer-input]', Array.from({ length: 40 }, (_, i) => `第 ${String(i + 1)} 行需求说明`).join('\n'))
  await page.waitForTimeout(500)
  const box = await page.locator('[data-send]').boundingBox()
  const vh = page.viewportSize()?.height ?? 0
  assert.ok(box !== null, '发送键已渲染')
  assert.ok(box.y >= 0 && box.y + box.height <= vh, `发送键在视口内（y=${String(box.y)}, h=${String(box.height)}, vh=${String(vh)}）`)
  await page.close()
})
