/**
 * BUG-20261017013（补）：会话列表行菜单里有「重命名」，就地改名后列表与会话头同步；与任务列表行菜单一致。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { openThreadMenu, SKIP, useEnv } from './support/orkest.ts'
import { startSoloRoom } from './support/remote.ts'

const env = useEnv()

test('BUG-20261017013：会话行菜单「重命名」就地改名', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const roomId = await startSoloRoom(page, `行内改名 ${String(Date.now())}`)
  await page.click('[data-rail-item="session"]')
  await page.locator(`[data-room-row="${roomId}"]`).waitFor({ timeout: 15_000 })
  await openThreadMenu(page, roomId)
  await page.locator(`[data-room-rename-item="${roomId}"]`).click()
  const name = `新名字 ${String(Date.now())}`
  await page.locator(`[data-room-rename-row="${roomId}"] input`).fill(name)
  await page.keyboard.press('Enter')
  await page.locator(`[data-room-row="${roomId}"]`, { hasText: name }).waitFor({ timeout: 15_000 })
  assert.equal(await page.locator(`[data-room-rename-row="${roomId}"]`).count(), 0, '保存后回到普通行')
  await page.close()
})
