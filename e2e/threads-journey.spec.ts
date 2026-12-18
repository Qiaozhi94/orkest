/**
 * F011 T104 [TEST]（US-001 / US-003，AC-001 / AC-005 / AC-012）——会话工作面的浏览器旅程（真实 dsh 0.2.1、隔离 DSH_HOME、替身执行器）：
 * 竖栏「会话」→ 三分类计数 → 「＋」独立会话首条派工 → 转成任务 → 任务内恢复旧草稿→ 结束会话 → 打开已有的原生会话（不新建，BUG-20261025001）、
 * 左栏保留 → 刷新后选中项恢复。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { resumeTaskRoomDraft, openSoloDraft, createNativeSession, lastDispatch, openNativeSession, send, SKIP, useEnv } from './support/orkest.ts'

const env = useEnv()

test('T104 旅程：独立讨论 → 转成任务 → 任务内第二个会话 → 结束会话 → dsh 原生会话 → 刷新恢复', { skip: SKIP, timeout: 300_000 }, async () => {
  const page = await env.current.open()
  const stamp = String(Date.now())
  // 1. 竖栏「会话」进 Orkest 会话面，三个分类带计数
  await page.click('[data-rail-item="session"]')
  await page.locator('[data-threads-surface]').waitFor({ timeout: 10_000 })
  for (const tab of ['solo', 'task']) await page.locator(`[data-threads-tab="${tab}"]`).waitFor({ timeout: 5_000 })
  const soloHeading = page.locator('[data-threads-tab="solo"][title]')
  await soloHeading.waitFor({ timeout: 15_000 })
  const soloBefore = Number((await soloHeading.getAttribute('title'))?.split(' · ')[1])

  // 2. 「＋」独立会话：首条消息派工、成员作答
  await page.click('[data-threads-tab="solo"]')
  await openSoloDraft(page)
  await page.locator('[data-new-entry-card]').waitFor({ timeout: 10_000 })
  const goal = `旅程讨论 ${stamp}`
  await page.fill('[data-new-entry-goal]', goal)
  await page.locator('[data-new-entry-send]').click()
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 30_000 })
  await page.getByRole('button', { name: `独立会话 · ${String(soloBefore + 1)}`, exact: true }).waitFor({ timeout: 10_000 })
  const roomId = await page.locator('[data-room-row][aria-current="true"]').getAttribute('data-room-row')
  assert.ok(roomId !== null)

  // 3. 转成任务：同一会话进任务类
  await page.click('[data-room-menu-toggle]')
  await page.click('[data-room-convert]')
  await page.click('[data-convert-confirm]')
  await page.locator('[data-threads-surface][data-threads-category="task"]').waitFor({ timeout: 10_000 })
  await page.locator(`[data-room-row="${roomId}"]`).waitFor({ timeout: 10_000 })

  // 4. 去任务面：恢复这个任务的旧草稿，发送后开第二个会话
  await page.click('[data-rail-item="task"]')
  await page.locator(`[data-task-row]:has-text("${goal.slice(0, 10)}")`).first().click()
  await page.locator('[data-tab="room"]').click()
  await page.locator('[data-orkest-composer-input]').waitFor({ timeout: 10_000 })
  assert.equal(await page.locator('[data-room-switch]').count(), 0)
  await resumeTaskRoomDraft(page)
  await page.locator('[data-room-draft-note]').waitFor({ timeout: 5_000 })
  await send(page, `旅程调研 ${stamp}`, ['c:e2e-full'])
  // F052 T060 实测：`nth(1).waitFor()` 已通过、紧接着的 `count()` 却读到 0（chip 列表在新会话落地后被重新挂载的空档）。
  // 改为等到「恰好两个会话 chip」成立——含义不变（任务里两个会话），只是不在列表重新挂载的空档里取快照。
  await page.waitForFunction(() => document.querySelectorAll('[data-room-chip]').length === 2, undefined, { timeout: 20_000 })
    .catch(async () => { assert.fail(`任务里两个会话：实际 ${String(await page.locator('[data-room-chip]').count())} 个`) })

  // 5. 结束第二个会话（无在飞：普通确认）
  const second = await page.locator('[data-room-chip]').nth(1).getAttribute('data-room-chip')
  await page.locator('[data-dispatch-row][data-dispatch-state="settled"]').first().waitFor({ timeout: 20_000 })
  await page.locator(`[data-room-menu-toggle="${second}"]`).click()
  await page.locator('[data-room-menu-item="end"]').click()
  await page.locator('[data-wind-down-confirm]').click({ timeout: 10_000 })
  await page.locator(`[data-room-chip="${second}"][data-room-state="ended"]`).waitFor({ timeout: 15_000 })

  // 6. 「独立」档：打开已有的原生会话（会话面不新建原生会话，BUG-20261025001；经网关建出），左栏保留
  await page.click('[data-rail-item="session"]')
  await page.click('[data-threads-tab="solo"]')
  await page.locator('[data-native-filter="ready"]').waitFor({ timeout: 15_000 })
  const nativeId = await createNativeSession(page, `旅程原生会话 ${String(Date.now())}`)
  await openNativeSession(page, nativeId)
  assert.equal(await page.locator('[data-threads-pane]').isVisible(), true)

  // 7. 刷新：启动落在任务面；一级导航进新建页，点独立会话分组恢复选中项
  await page.reload()
  await page.locator('[data-orkest-workbench]').waitFor({ timeout: 30_000 })
  assert.equal(await page.locator('[data-rail-item="task"]').getAttribute('aria-current'), 'page')
  await page.click('[data-rail-item="session"]')
  await page.locator('[data-new-entry="solo"]').waitFor({ timeout: 10_000 })
  assert.equal(await page.locator('[data-native-pane]').count(), 0, 'F056-CODE-019 一级导航打开新建页')
  await page.locator('[data-threads-tab="solo"]').click()
  await page.locator(`[data-native-pane="${nativeId}"]`).waitFor({ timeout: 20_000 })
  await page.close()
})
