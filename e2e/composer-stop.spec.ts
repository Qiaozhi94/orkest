/**
 * F033 T058 / FR-017 / AC-017 —— 停止在发送键位置（在飞区已撤掉，用户裁决 2026-10-04）：
 * 两位成员在跑、未 @ 且输入为空 → 「■ 停止」弹出在跑成员列表，选中谁就停谁，另一位照常跑；有字即发送。
 * 单人 @ 的停止与「不支持停止」置灰见 composer.spec.ts、disabled-affordances.spec.ts。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { clearComposer, newTask, send, SKIP, useEnv } from './support/orkest.ts'

const env = useEnv()

test('多人在跑未选人：停止弹出在跑成员列表，选中谁就停谁；输入框有字时发送键恢复为发送', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '发送键：多人在跑')
  await send(page, '[hold] 甲做着', ['c:e2e-full'])
  await page.locator('[data-dispatch-row][data-observed="running"]').waitFor({ timeout: 20_000 })
  await send(page, '[hold] 乙也做着', ['c:e2e-limited'])
  await page.locator('[data-dispatch-row][data-observed="running"]').nth(1).waitFor({ timeout: 20_000 })
  await clearComposer(page)
  const key = page.locator('[data-send-key]')
  assert.equal(await key.getAttribute('data-send-key'), 'stop_menu')
  assert.match(await key.innerText(), /■ 停止/)
  await page.fill('[data-orkest-composer-input]', '有字')
  assert.equal(await key.getAttribute('data-send-key'), 'send', '有字 → 发送')
  await page.fill('[data-orkest-composer-input]', '')
  await page.locator('[data-send-key="stop_menu"]').click()
  const full = page.locator('[data-stop-option]', { hasText: 'full-model' })
  await full.waitFor({ timeout: 5_000 })
  const fullId = await full.getAttribute('data-stop-option')
  await full.click()
  await page.locator(`[data-dispatch-row="${fullId}"][data-observed="stopped"]`).waitFor({ timeout: 20_000 })
  const rows = await page.locator('[data-dispatch-row]').evaluateAll(els => els.map(e => [e.getAttribute('data-dispatch-row'), e.getAttribute('data-observed')]))
  assert.deepEqual(rows.filter(([id]) => id !== fullId).map(([, s]) => s), ['running'], '只停选中的那位，另一位照常跑')
  await page.close()
})
