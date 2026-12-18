/**
 * BUG-20261017006：独立会话首条消息之后，输入框的默认行为仍是「讨论」（原先变成「实现」）；任务会话不受影响。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { openSoloDraft, lastDispatch, newTask, send, SKIP, useEnv } from './support/orkest.ts'

const env = useEnv()

test('BUG-20261017006：独立会话默认讨论；任务会话默认实现', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await page.click('[data-rail-item="session"]')
  await page.locator('[data-threads-surface]').waitFor({ timeout: 10_000 })
  await openSoloDraft(page)
  await page.locator('[data-new-entry-card]').waitFor({ timeout: 10_000 })
  await page.fill('[data-new-entry-goal]', `聊聊缓存 ${String(Date.now())}`)
  await page.locator('[data-new-entry-send]').click()
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 30_000 })
  await page.locator('[data-mode-button]', { hasText: '讨论' }).waitFor({ timeout: 10_000 })

  await page.click('[data-rail-item="task"]')
  await newTask(page, `任务默认 ${String(Date.now())}`)
  await send(page, '先做一点 [handoff-done]', ['c:e2e-full'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 30_000 })
  assert.match(await page.locator('[data-mode-button]').innerText(), /实现|检视/u, '任务会话不按讨论')
  await page.close()
})
