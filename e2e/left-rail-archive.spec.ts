/**
 * F038 [TEST] T102（US-004 / AC-005）—— 旅程 J2：任务面归档视图（标题「已归档」，归档按钮带计数并可返回、只列已归档、行内恢复、空态）。
 * 真机 e2e，`ORKEST_E2E=1` 才跑。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { Page } from 'playwright'

import { newTask, SKIP, useEnv } from './support/orkest.ts'
import { archiveRoomDirect, archiveTaskDirect, callRemote, createTaskDirect, endRoomDirect, startSoloRoom, startTaskRoom } from './support/remote.ts'

const env = useEnv()

test('J2 任务面归档视图：只列已归档、标题计数、恢复（US-004 / AC-005）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const { task } = await createTaskDirect(page, `归档旅程 ${String(Date.now())}`)
  const id = task.task_id   // 按建出的任务 id 定位（同一 dsh 里别的用例的任务可能排在最前）
  await page.locator(`[data-task-row="${id}"]`).waitFor({ timeout: 10_000 })

  await page.locator(`[data-row-menu="${id}"] button[aria-label="任务操作"]`).click()
  await page.locator('[data-row-menu-item="archive"]').click()
  await page.locator('[data-wind-down-confirm]').click()
  await page.locator(`[data-task-row="${id}"]`).waitFor({ state: 'detached', timeout: 20_000 })

  await page.locator('[data-rail-archive]').click()
  await page.locator('[data-rail-archive-header]').waitFor({ timeout: 10_000 })
  assert.equal(await page.locator('[data-rail-archive-header]').innerText(), '已归档')
  assert.equal(await page.locator('[data-rail-archive]').getAttribute('title'), '归档任务 · 1')
  await page.locator(`[data-rail-section] [data-task-row="${id}"]`).waitFor({ timeout: 10_000 })
  assert.equal(await page.locator('[data-rail-section] [data-task-row]').count(), 1, '只列已归档（视图里只有这一个任务，等它出现后再数）')

  // 已归档行菜单是「恢复」
  await page.locator(`[data-row-menu="${id}"] button[aria-label="任务操作"]`).click()
  await page.locator('[data-row-menu-item="archive"]').click()
  await page.locator(`[data-rail-section] [data-task-row="${id}"]`).waitFor({ state: 'detached', timeout: 10_000 })
  await page.close()
})

// ---------------------------------------------------------------- 会话面归档视图（CODE-005 / FR-005 的四种原因）

const openThreads = async (page: Page, tab: 'solo' | 'task'): Promise<void> => {
  await page.click('[data-rail-item="session"]')
  await page.locator('[data-threads-surface]').waitFor({ timeout: 10_000 })
  await page.click(`[data-threads-tab="${tab}"]`)
}
const archiveView = async (page: Page): Promise<void> => {
  await page.locator('[data-threads-archived]').click()
  await page.locator('[data-threads-archive-header]').waitFor({ timeout: 10_000 })
}

test('J2 会话面归档视图（独立档）：自身归档逐行标明、计数按行、恢复按钮悬停才出现；恢复走 restoreRoom，回正常视图；空态（FR-005）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const roomId = await startSoloRoom(page, `归档旅程独立 ${String(Date.now())}`)
  await endRoomDirect(page, roomId)
  await archiveRoomDirect(page, roomId)
  await openThreads(page, 'solo')
  assert.equal(await page.locator(`[data-room-row="${roomId}"]`).count(), 0, '正常视图不含已归档会话')
  await archiveView(page)
  const row = page.locator(`[data-room-row="${roomId}"]`)
  await row.waitFor({ timeout: 10_000 })
  assert.match(await page.locator('[data-threads-archive-header]').innerText(), /归档会话 · 1$/u)
  assert.match(await row.innerText(), /会话已归档/u, '标明原因')
  // 恢复按钮平时不显示（opacity 0），悬停整行才出现；按钮始终在 DOM 里、可聚焦
  const restore = page.locator(`[data-room-restore="${roomId}"]`)
  assert.equal(await restore.evaluate(el => getComputedStyle(el).opacity), '0')
  await row.hover()
  await page.waitForFunction(id => { const el = document.querySelector(`[data-room-restore="${id}"]`); return el !== null && getComputedStyle(el).opacity === '1' }, roomId, { timeout: 3_000 })
  assert.equal(await restore.innerText(), '取消归档')
  assert.equal(await page.locator(`[data-thread-menu-toggle="${roomId}"]`).count(), 0, '归档行没有行菜单（不给置顶 / 归档）')
  assert.equal(await page.locator(`[data-room-pin="${roomId}"]`).count(), 0, '归档行不给置顶')
  await restore.click()
  await row.waitFor({ state: 'detached', timeout: 10_000 })
  const view = await callRemote<{ room: { archived_at?: string } | null }>(page, 'orkestProjection/roomView', { input: { roomId } })
  assert.equal(view.room?.archived_at, undefined, 'restoreRoom 清掉了会话自身的归档')
  assert.match(await page.locator('[data-rail-pane="thread"] [data-rail-empty]').innerText(), /暂无归档会话/u, '没有归档项时写空态')
  await page.locator('[data-threads-archive-back]').click()
  await page.locator(`[data-room-row="${roomId}"]`).waitFor({ timeout: 10_000 })
  await page.close()
})

test('J2 会话面归档视图（任务档）：随任务归档 → 确认后 restoreTask（不调 restoreRoom）；两者都归档 → 先恢复所属任务，之后仍按自身归档留在视图里再取消归档（FR-005）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const a = await createTaskDirect(page, `归档随任务 ${String(Date.now())}`)
  const b = await createTaskDirect(page, `归档两者 ${String(Date.now())}`)
  const second = await startTaskRoom(page, b.task.task_id, `两者的第二会话 ${String(Date.now())}`)
  await endRoomDirect(page, second)
  await archiveRoomDirect(page, second)   // 会话自身归档
  await archiveTaskDirect(page, a.task.task_id)
  await archiveTaskDirect(page, b.task.task_id)   // 所属任务也归档 → second 是「两者都归档」
  await openThreads(page, 'task')
  await archiveView(page)

  // 随任务归档：任务 A 的主会话
  const rowA = page.locator(`[data-room-row="${a.room.room_id}"]`)
  await rowA.waitFor({ timeout: 10_000 })
  assert.match(await rowA.innerText(), /随任务归档/u)
  assert.equal(await page.locator(`[data-room-restore="${a.room.room_id}"]`).innerText(), '恢复所属任务')
  const rowBoth = page.locator(`[data-room-row="${second}"]`)
  assert.match(await rowBoth.innerText(), /会话与任务都已归档/u)
  assert.equal(await page.locator(`[data-room-restore="${second}"]`).innerText(), '先恢复所属任务')
  assert.match(await page.locator('[data-threads-archive-header]').innerText(), /归档会话 · 3$/u, '计数按行：A 主会话 + B 主会话 + B 第二会话（一个会话只计一次）')

  // 取消确认 → 什么都不发生
  page.once('dialog', d => { void d.dismiss() })
  await rowA.hover()
  await page.locator(`[data-room-restore="${a.room.room_id}"]`).click()
  await page.waitForTimeout(500)
  assert.equal(await rowA.count(), 1, '取消确认：行还在')
  // 确认 → restoreTask：整个任务及其会话回来
  let message = ''
  page.once('dialog', d => { message = d.message(); void d.accept() })
  await page.locator(`[data-room-restore="${a.room.room_id}"]`).click()
  await rowA.waitFor({ state: 'detached', timeout: 10_000 })
  assert.match(message, /整个任务及其会话/u)
  const tasks = await callRemote<readonly { taskId: string; lifecycle: string }[]>(page, 'orkestProjection/taskList', { _input: {} })
  assert.equal(tasks.find(t => t.taskId === a.task.task_id)?.lifecycle, 'open', '任务 A 已恢复')

  // 两者都归档：先恢复所属任务 → 该会话仍按自身归档留在视图里 → 再「取消归档」
  page.once('dialog', d => { void d.accept() })
  await rowBoth.hover()
  await page.locator(`[data-room-restore="${second}"]`).click()
  await page.locator(`[data-room-restore="${second}"]:has-text("取消归档")`).waitFor({ timeout: 10_000 })
  assert.match(await rowBoth.innerText(), /会话已归档/u)
  // 回读 Core：任务已恢复，但会话仍有自身的归档时刻（restoreTask 不动 restoreRoom 管的东西）
  const bothView = await callRemote<{ room: { archived_at?: string } | null; taskLifecycle?: { lifecycle: string } }>(page, 'orkestProjection/roomView', { input: { roomId: second } })
  assert.ok(bothView.room?.archived_at !== undefined, '会话自身仍是归档的')
  assert.equal(bothView.taskLifecycle?.lifecycle, 'open', '所属任务已恢复')
  await page.locator(`[data-room-restore="${second}"]`).click()
  await rowBoth.waitFor({ state: 'detached', timeout: 10_000 })
  const done = await callRemote<{ room: { archived_at?: string } | null }>(page, 'orkestProjection/roomView', { input: { roomId: second } })
  assert.equal(done.room?.archived_at, undefined, '取消归档后 Core 里也清掉了')
  await page.close()
})

test('J2 旧控件已移除：任务面没有「☐ 已归档」复选框，会话头没有「归档 / 恢复」文字按钮（FR-005）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '旧控件移除')
  assert.equal(await page.locator('[data-rail-pane="task"] input[type="checkbox"]').count(), 0, '任务面没有复选框')
  assert.equal(await page.locator('[data-archived-toggle]').count(), 0)
  const roomId = await startSoloRoom(page, `旧控件会话 ${String(Date.now())}`)
  await openThreads(page, 'solo')
  await page.locator(`[data-room-row="${roomId}"]`).click()
  await page.locator('[data-room-head]').waitFor({ timeout: 10_000 })
  assert.equal(await page.locator('[data-room-head] button', { hasText: /^(归档|恢复)$/u }).count(), 0, '会话头没有归档 / 恢复按钮')
  assert.equal(await page.locator('[data-rail-pane="thread"] input[type="checkbox"]').count(), 0, '会话面没有复选框')
  await page.close()
})
