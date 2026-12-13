/**
 * F004 T017 / T020 — 派工弹窗：行为选择与「会给它什么」、文件行置灰（spec UX-001 / UX-004、AC-001；对照基线稿 B3 / VS-09）。
 * F033 T039（`FR-014`）：「模式」改称「行为」；默认行为由投影给出（没有进行中的实例 → 实现）。F016 T017：选择器追加「执行」，不可用时置灰并写原因。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { lastDispatch, mention, newTask, send, SKIP, useEnv } from './support/orkest.ts'

const env = useEnv()

test('行为选择器可用：列讨论 / 实现 / 检视 / 执行（未装 Evidence 时执行置灰并写原因），首派默认「实现」并标 [默认]；按钮写「行为」；选了成员后「会给它」来自装配预览', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '派工弹窗：行为')
  const button = page.locator('[data-mode-button]')
  assert.equal(await button.getAttribute('aria-disabled'), null, '不再置灰')
  assert.equal(await button.getAttribute('data-mode-button'), 'implement')
  assert.match(await button.innerText(), /^行为：实现/)
  await button.click()
  await page.locator('[data-mode-choice="discuss"]').waitFor()
  assert.equal(await page.locator('[data-dispatch-panel]').count(), 0, '轻量切换不打开高级设置')
  await page.click('[data-context-settings]')
  const panel = page.locator('[data-dispatch-panel]')
  await panel.waitFor()
  const options = await panel.locator('[data-mode-option]').evaluateAll(els => els.map(e => e.getAttribute('data-mode-option')))
  assert.deepEqual(options, ['discuss', 'implement', 'verify', 'execute'])
  // F016 T017：e2e 缺省不装 Evidence → 执行置灰，原因「需要 Evidence 插件」。
  assert.equal(await panel.locator('[data-mode-option="execute"] input').isDisabled(), true)
  assert.match(await panel.locator('[data-mode-option="execute"] [data-mode-disabled-reason]').innerText(), /需要 Evidence 插件/)
  assert.match(await panel.locator('[data-mode-option="verify"]').innerText(), /检视/)
  assert.equal(await panel.locator('[data-mode-option="implement"] [data-mode-default]').count(), 1)
  await mention(page, 'c:e2e-full')
  // 2026-10-12：「会给它」「上下文与文件」收进行为旁的 `?` 卡片——面板默认只有行为列表
  assert.equal(await panel.locator('[data-mode-gives]').count(), 0, '默认不显示会给它')
  assert.equal(await panel.locator('[data-scope]').count(), 0)
  assert.equal(await panel.locator('[data-later="files"]').count(), 0)
  // 当前行为的 `?`：实际装配条目与可调范围；Esc 关闭
  await panel.locator('[data-mode-tip-button="implement"]').click()
  const tip = panel.locator('[data-mode-tip]')
  await tip.locator('[data-context-count]').filter({ hasText: /^\d+ 项$/u }).waitFor()
  assert.match(await tip.locator('[data-mode-gives]').innerText(), /会给它：目标/)
  assert.ok(await tip.locator('[data-scope-expand]').isVisible())
  await page.keyboard.press('Escape')
  assert.equal(await tip.count(), 0)
  // 未选中行为的 `?`：不列条目、不放固定说明（BUG-20261017008）；点外面关闭
  await panel.locator('[data-mode-tip-button="verify"]').click()
  await tip.waitFor()
  assert.equal(await tip.locator('[data-mode-gives]').count(), 0)
  assert.equal(await tip.locator('[data-scope]').count(), 0)
  await page.mouse.click(5, 5)
  assert.equal(await tip.count(), 0)
  await page.close()
})

test('BUG-20261211010：续聊沿用显式行为和上一位成员，移除 @ 后使用主理人', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '派工弹窗：提交行为')
  await page.click('[data-mode-button]')
  await page.click('[data-mode-choice="discuss"]')
  await send(page, '先聊聊怎么做', ['c:e2e-full'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  assert.equal(await lastDispatch(page).getAttribute('data-dispatch-mode'), 'discuss')
  assert.match(await lastDispatch(page).innerText(), /已指派 · .+ · 讨论 · /)
  assert.equal(await page.locator('[data-mode-button]').getAttribute('data-mode-button'), 'discuss')
  const original = await page.locator('[data-mention-chip]').getAttribute('data-mention-chip')
  assert.match(original ?? '', /^p:/u)
  await send(page, '直接追问', [])
  await page.locator('[data-dispatch-row]').nth(1).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  assert.equal(await lastDispatch(page).getAttribute('data-dispatch-mode'), 'discuss')
  assert.equal(await page.locator('[data-mention-chip]').getAttribute('data-mention-chip'), original)
  await page.locator('[data-mention-chip] button').click()
  assert.match(await page.locator('[data-orkest-composer-input]').getAttribute('placeholder') ?? '', /发送给主理人/u)
  await send(page, '清空 @ 后继续', [])
  await page.locator('[data-dispatch-row]').nth(2).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  assert.equal(await page.locator('[data-mention-chip]').getAttribute('data-mention-chip'), original)
  await send(page, '换人讨论', ['c:e2e-limited'])
  await page.locator('[data-dispatch-row]').nth(3).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  const newLead = await page.locator('[data-mention-chip]').getAttribute('data-mention-chip')
  assert.notEqual(newLead, original)
  await page.locator('[data-room-lead]').selectOption(newLead?.slice(2) ?? '')
  await page.locator('[data-mention-chip] button').click()
  await page.waitForFunction(() => document.querySelector('textarea')?.placeholder.includes('limited'))
  await send(page, '发给新的主理人', [])
  await page.locator('[data-dispatch-row]').nth(4).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  assert.equal(await page.locator('[data-mention-chip]').getAttribute('data-mention-chip'), newLead)
  await page.close()
})

test('文件行按 ADR-0010 层二置灰「暂未开放」，在行为的 `?` 卡片里可见不隐藏', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '派工弹窗：文件行')
  await page.click('[data-context-settings]')
  const files = page.locator('[data-dispatch-panel] [data-later="files"]')
  await page.locator('[data-dispatch-panel] [data-mode-tip-button="implement"]').click()
  assert.ok(await files.isVisible())
  assert.equal(await files.getAttribute('aria-disabled'), 'true')
  assert.equal(await files.getAttribute('title'), '文件 · 暂未开放')
  await page.close()
})
