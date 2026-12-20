/**
 * F004 T018 — 覆盖入口与后果提示、验证态（spec UX-002、AC-004；对照基线稿 B5 / VS-10）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { openMemberProcess, lastDispatch, mention, newTask, pickMode, send, SKIP, useEnv } from './support/orkest.ts'

const env = useEnv()

async function implemented(page: Parameters<typeof send>[0], goal: string): Promise<void> {
  await newTask(page, goal)
  await pickMode(page, 'implement') // 任务首派默认「规划」（Q-004），验证要先有一版实现
  await send(page, '先实现一版', ['c:e2e-full'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
}

test('验证态：新开会话预告、同组合注记；扩大覆盖就地出降级提示；提交带上所示的被验证对象', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await implemented(page, '派工弹窗：验证态')
  await page.click('[data-context-settings]')
  await page.click('[data-mode-option="verify"] input')
  await mention(page, 'p:')
  const panel = page.locator('[data-dispatch-panel]')
  await panel.locator('[data-fresh-notice]').waitFor()
  assert.match(await panel.locator('[data-fresh-notice]').innerText(), /将新开独立检视会话|将新开会话/)
  assert.equal(await panel.locator('[data-numbered-preview]').count(), 0, 'BUG-20261017008：不再预告成员列表')
  await panel.locator('[data-subject-select]').waitFor()
  const shownSubject = await panel.locator('[data-subject-select]').inputValue()
  await panel.locator('[data-correlated-note]').waitFor()
  await panel.locator('[data-mode-tip-button="verify"]').click() // 2026-10-12：范围在当前行为的 `?` 卡片里
  await panel.locator('[data-scope-expand] input').check()
  await panel.locator('[data-degrade-warning]').waitFor()
  await panel.locator('[data-scope-expand] input').uncheck()
  assert.equal(await panel.locator('[data-degrade-warning]').count(), 0, '只收窄 / 不覆盖不出降级提示')
  await page.fill('[data-orkest-composer-input]', '验证安装段')
  await page.click('[data-send]')
  await page.locator('[data-dispatch-row][data-dispatch-mode="verify"] [data-answer="complete"]').waitFor({ timeout: 20_000 })
  const verify = page.locator('[data-dispatch-row][data-dispatch-mode="verify"]')
  const verifyPanel = await openMemberProcess(verify)
  assert.equal(await verifyPanel.locator('[data-independence]').getAttribute('data-independence'), 'correlated')
  // F004-CODE-008：提交带上的正是弹窗里显示的那条被验证对象（不只断言「有下拉框」）。
  assert.ok(shownSubject.length > 0)
  assert.equal(await verifyPanel.locator('[data-given-role="result"] [data-given-item]').getAttribute('data-given-item'), shownSubject)
  await page.close()
})

test('收窄：去掉一项后写明后果；提交后派工记录为收窄（「这次给了它什么」里看不到该项）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await implemented(page, '派工弹窗：收窄')
  await page.click('[data-context-settings]')
  await page.click('[data-mode-option="discuss"] input')
  await mention(page, 'c:e2e-limited')
  const panel = page.locator('[data-dispatch-panel]')
  await panel.locator('[data-mode-tip-button="discuss"]').click() // 2026-10-12：范围在当前行为的 `?` 卡片里
  await panel.locator('[data-scope-expand]').waitFor()
  const answerItem = panel.locator('[data-scope-group="history"] [data-scope-item^="dsp_"]').first()
  const removedId = await answerItem.getAttribute('data-scope-item')
  // BUG-20261020003：去掉之后预览按覆盖重算，这一项从原分组挪到「已去掉」——不能用 uncheck()（它点完会回头核对同一个元素的状态，
  // 预览刷新先到时元素已不在原处，就一直等原定位器重新出现、30 s 超时）。点一下，再等它在「已去掉」里、未勾选。
  await answerItem.locator('input').click()
  const removed = panel.locator(`[data-scope-removed="${removedId ?? ''}"] input`)
  await removed.waitFor()
  assert.equal(await removed.isChecked(), false)
  assert.match(await panel.locator('[data-override-consequence]').innerText(), /已收窄：去掉 1 项/)
  await page.fill('[data-orkest-composer-input]', '不看它的回答再聊')
  await page.click('[data-send]')
  const row = page.locator('[data-dispatch-row][data-dispatch-mode="discuss"]')
  await row.locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  const rowPanel = await openMemberProcess(row)
  assert.equal(await rowPanel.locator(`[data-given-item="${removedId}"]`).count(), 0)
  await page.close()
})

test('F004-CODE-004：切换模式清空覆盖——讨论模式勾的「扩大」不被带进验证模式（否则验证被判降级）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await implemented(page, '派工弹窗：切模式清覆盖')
  await page.click('[data-context-settings]')
  await page.click('[data-mode-option="discuss"] input')
  await mention(page, 'c:e2e-limited')
  const panel = page.locator('[data-dispatch-panel]')
  await panel.locator('[data-mode-tip-button="discuss"]').click() // 2026-10-12：范围在当前行为的 `?` 卡片里
  await panel.locator('[data-scope-expand]').waitFor()
  await panel.locator('[data-scope-expand] input').check()
  await panel.locator('[data-override-consequence]').waitFor()
  await page.click('[data-mode-option="verify"] input')
  await panel.locator('[data-fresh-notice]').waitFor()
  assert.equal(await panel.locator('[data-override-consequence]').count(), 0, '换模式后覆盖已清空')
  assert.equal(await panel.locator('[data-degrade-warning]').count(), 0)
  await page.fill('[data-orkest-composer-input]', '验证安装段')
  await page.click('[data-send]')
  const verify = page.locator('[data-dispatch-row][data-dispatch-mode="verify"]')
  await verify.locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  const verifyPanel = await openMemberProcess(verify)
  assert.notEqual(await verifyPanel.locator('[data-independence]').getAttribute('data-independence'), 'degraded')
  await page.close()
})
