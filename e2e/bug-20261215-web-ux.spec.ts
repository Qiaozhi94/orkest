/**
 * Web 前端体验三单 E2E 回归（隔离 DSH_HOME + 替身执行器）：
 * - BUG-20261215003：行为菜单浮动弹出不挤走工具栏按钮；DispatchPanel 去重并直显上下文范围
 * - BUG-20261215001（Web 侧）：推荐创建时间超过 3 秒后采纳，PendingRow 仍从 confirmed_at 倒计时且可撤销
 * - BUG-20261215005（Web 独立会话）：已交付成员回复不再在上方重复渲染「✓ 已指派」行，成员头紧凑显示行为标签
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { lastDispatch, newTask, openSoloDraft, send, SKIP, useEnv } from './support/orkest.ts'

const env = useEnv()

test('BUG-20261215001：采纳 4 秒前生成的派工推荐，倒计时按 confirmed_at 计算且窗口内可撤销', { skip: SKIP }, async t => {
  const page = await env.current.open()
  t.after(async () => { await page.close() })
  await newTask(page, 'Web 采纳倒计时回归')
  await send(page, '实现完成后请建议检视 [handoff:e2e-limited:verify]', ['c:e2e-full'])
  const offer = page.locator('[data-recommendation-row][data-state="pending"]')
  await offer.waitFor({ timeout: 20_000 })
  // 等 4 秒确保 Date.now() - Date.parse(created_at) > START_WINDOW_MS (3000ms)
  await page.waitForTimeout(4_000)
  await offer.locator('[data-action="confirm"]').click()
  const pending = lastDispatch(page).locator('[data-pending-row]')
  await pending.waitFor({ timeout: 5_000 })
  const left = Number(await pending.locator('[data-countdown]').getAttribute('data-countdown'))
  assert.ok(left >= 1, `采纳推荐后倒计时应 ≥ 1s，实际 ${String(left)}s`)
  const undo = pending.locator('[data-undo]')
  assert.equal(await undo.isDisabled(), false, '窗口内撤销按钮应可点击')
  await undo.click()
  await lastDispatch(page).locator('text=⊘ 已撤销 · 未产生执行记录').waitFor({ timeout: 5_000 })
})

test('BUG-20261215003 / BUG-20261215005：独立会话行为浮层零位移、面板去重、已交付回复无重复「✓ 已指派」行', { skip: SKIP }, async t => {
  const page = await env.current.open()
  t.after(async () => { await page.close() })
  await page.click('[data-rail-item="session"]')
  await page.locator('[data-threads-surface]').waitFor({ timeout: 10_000 })
  await openSoloDraft(page)
  await page.locator('[data-new-entry-card]').waitFor({ timeout: 10_000 })
  const body = `独立会话去重回归 ${String(Date.now())}`
  await page.fill('[data-new-entry-goal]', body)
  await page.locator('[data-new-entry-send]').click()
  const row = lastDispatch(page)
  await row.locator('[data-answer="complete"]').waitFor({ timeout: 30_000 })

  // BUG-20261215005：独立会话已有执行记录后，不再渲染独立「✓ 已指派」行；成员头含行为标签，悬停保留回执
  assert.equal(await row.locator('text=✓ 已指派').count(), 0, '已有执行记录时不得在成员消息上方重复渲染「✓ 已指派」行')
  const modeBadge = row.locator('[data-member-mode], .reply-head .tag').first()
  await modeBadge.waitFor({ timeout: 5_000 })
  assert.ok((await modeBadge.innerText()).trim().length > 0, '独立会话成员头应显示紧凑行为标签')
  const receiptTitle = await row.locator('.nameplate, [data-member-name]').first().getAttribute('title') ?? ''
  assert.match(receiptTitle, /✓ 已指派/u, '成员头悬停提示保留完整派工回执')

  // BUG-20261215003：独立会话工具栏点击行为按钮弹出浮层，右侧按钮零位移
  const modeBtn = page.locator('[data-mode-button]')
  const ctxBtn = page.locator('[data-context-settings]')
  const before = await ctxBtn.boundingBox()
  await modeBtn.click()
  const menu = page.locator('.orkest-mode-menu')
  await menu.waitFor({ timeout: 5_000 })
  const after = await ctxBtn.boundingBox()
  assert.ok(before !== null && after !== null)
  assert.equal(Math.round(after.x), Math.round(before.x), '独立会话行为浮层不得横向挤走上下文按钮')
  assert.equal(Math.round(after.y), Math.round(before.y), '独立会话行为浮层不得纵向挤走上下文按钮')
  await page.keyboard.press('Escape')
  assert.equal(await menu.count(), 0)

  await ctxBtn.click()
  const panel = page.locator('[data-dispatch-panel]')
  await panel.waitFor({ timeout: 5_000 })
  assert.equal(await panel.locator('[data-mode-option]').count(), 0, '派工预览面板不再重复行为单选')
  assert.ok(await panel.locator('[data-mode-gives]').isVisible(), '会给它摘要直接可见')
  assert.ok(await panel.locator('[data-scope]').isVisible(), '上下文范围直接可见')
})
