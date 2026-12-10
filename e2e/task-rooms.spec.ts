/**
 * F011 T026（`FR-005`、`FR-006`、`UX-003`、`AC-005`；基线 `f011-room-switch-*`）——任务会话 tab 的会话切换条：
 * 单会话只有「＋ 新会话」；点它进草稿（发出首条消息前不建会话），首条消息经 startRoom 建出第二个会话并切过去、任务列表不变；
 * 多会话逐个列出活跃 / 已结束；行菜单重命名、结束会话（先停再关确认框）；已结束的会话输入框只读。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { newTask, send, SKIP, useEnv } from './support/orkest.ts'

const env = useEnv()

test('单会话只给「＋ 新会话」；草稿发出首条消息后切换条多一个会话（标题取首行），任务列表不变；重命名；结束会话后只读', { skip: SKIP }, async () => {
  const page = await env.current.open()
  let releasePreview: () => void = () => {}
  try {
    await newTask(page, '多会话：调研与实现分开')
    const tasksBefore = await page.locator('[data-task-row]').count()
    await page.locator('[data-room-switch]').waitFor({ timeout: 10_000 })
    assert.equal(await page.locator('[data-room-chip]').count(), 0, '单会话不列会话行')
    await page.locator('[data-room-new]').click()
    await page.locator('[data-room-draft-note]').waitFor({ timeout: 5_000 })
    await send(page, '先调研一下缓存失效\n细节之后补', ['c:e2e-full'])
    await page.locator('[data-room-chip]').nth(1).waitFor({ timeout: 20_000 })
    // 新会话行经推送流先出现，startRoom 返回后才切过去（room-draft.ts「成功即切过去」）：等切换落定再取快照（BUG-20261123001）
    await page.waitForFunction(() => document.querySelectorAll('[data-room-chip]')[1]?.getAttribute('data-room-active') === 'true', undefined, { timeout: 10_000 }).catch(() => undefined)
    const chips = await page.locator('[data-room-chip]').evaluateAll(els => els.map(e => [e.getAttribute('data-room-state'), e.getAttribute('data-room-active'), e.textContent ?? '']))
    assert.equal(chips.length, 2)
    assert.equal(chips[1]?.[1], 'true', '切到了新会话')
    assert.match(chips[1]?.[2] ?? '', /先调研一下缓存失效/)
    assert.match(chips[1]?.[2] ?? '', /活跃/)
    assert.equal(await page.locator('[data-task-row]').count(), tasksBefore, '任务列表仍只有这些任务')
    await page.locator('[data-dispatch-row][data-dispatch-state="settled"]').first().waitFor({ timeout: 20_000 })

    const newRoom = await page.locator('[data-room-chip]').nth(1).getAttribute('data-room-chip')
    await page.locator(`[data-room-menu-toggle="${newRoom}"]`).click()
    await page.locator('[data-room-menu-item="rename"]').click()
    await page.fill(`[data-room-rename="${newRoom}"] input`, '缓存调研')
    await page.press(`[data-room-rename="${newRoom}"] input`, 'Enter')
    await page.locator(`[data-room-chip="${newRoom}"]:has-text("缓存调研")`).waitFor({ timeout: 10_000 })

    await page.locator(`[data-room-menu-toggle="${newRoom}"]`).click()
    const previewReleased = new Promise<void>(resolve => { releasePreview = resolve })
    await page.route('**/api/orkestRooms/previewWindDown', async route => {
      const response = await route.fetch()
      await previewReleased
      await route.fulfill({ response })
    })
    await page.locator('[data-room-menu-item="end"]').click()
    await page.locator('[data-wind-down][data-wind-down-action="end_room"]').waitFor({ timeout: 10_000 })
    assert.equal(await page.locator('[data-wind-down-confirm]').isEnabled(), false, 'dialog is mounted while the real preview response is withheld')
    releasePreview()
    await page.locator('[data-wind-down-confirm]:not([disabled])').waitFor({ timeout: 10_000 })
    assert.match(await page.locator('[data-wind-down-confirm]').innerText(), /结束会话/)
    await page.locator('[data-wind-down-confirm]').click()
    await page.locator(`[data-room-chip="${newRoom}"][data-room-state="ended"]`).waitFor({ timeout: 20_000 })
    assert.match(await page.locator('[data-composer-lock="room_ended"]').innerText(), /会话已结束/)
    assert.equal(await page.locator('[data-room-chip]').count(), 2, '结束的会话仍在切换条上')
  } finally {
    releasePreview()
    await page.unrouteAll({ behavior: 'wait' })
    await page.close()
  }
})

test('结束有成员在跑的会话：确认框列出在跑成员，「停止并结束」后成员停下、会话结束；主会话不受影响', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '多会话：结束在跑的会话')
  await page.locator('[data-room-new]').click()
  await send(page, '[hold] 一直在调研', ['c:e2e-full'])
  await page.locator('[data-dispatch-row][data-observed="running"]').waitFor({ timeout: 20_000 })
  const room = await page.locator('[data-room-chip][data-room-active="true"]').getAttribute('data-room-chip')
  await page.locator(`[data-room-menu-toggle="${room}"]`).click()
  await page.locator('[data-room-menu-item="end"]').click()
  await page.locator('[data-wind-down-member]').waitFor({ timeout: 10_000 })
  assert.equal(await page.locator('[data-wind-down-member]').getAttribute('data-wind-down-member-state'), 'running')
  assert.match(await page.locator('[data-wind-down-confirm]').innerText(), /停止并结束/)
  await page.locator('[data-wind-down-confirm]').click()
  await page.locator(`[data-room-chip="${room}"][data-room-state="ended"]`).waitFor({ timeout: 20_000 })
  await page.locator('[data-dispatch-row][data-observed="stopped"]').waitFor({ timeout: 10_000 })
  await page.locator('[data-room-chip]').first().locator('[data-room-pick]').click()
  assert.equal(await page.locator('[data-composer-lock]').count(), 0, '主会话照常可写')
  await page.close()
})
