/**
 * F009 T030 · 提醒行与排期行（spec FR-003 / FR-005；AC-003 / AC-005；基线 VS-19 / VS-20）：
 * - 成员完成但没给建议 → 退化行（派工 / 请协调者分析）；协调载体是替身组合（不支持封闭执行），协调调用失败 → coordinator_failed 行「再请一次」；
 * - 讨论结束（F033 T039）→ 弱提醒行：中性行首、「派工」「请协调者分析」，点「派工」聚焦唯一输入框；
 * - 额度打满时成员建议排期 → 排期行只有「取消」，文案不暗示自动执行；取消后推荐卡显示「已拒绝」。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { newTask, pickMode, send, SKIP, useEnv } from './support/orkest.ts'

// 协调载体指到替身组合：替身不支持封闭执行，协调调用立即失败（确定、不出网）。
const env = useEnv({ coordinatorCarrier: 'e2e-full//full-model/' })

test('未给建议 → 退化行；请协调者分析 → 失败时出现 coordinator_failed 行（再请一次），全程不写「自动执行」', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '提醒：未给建议')
  await send(page, '做完就停，不给建议', ['c:e2e-full'])
  const row = page.locator('[data-attention-row="member_done_no_suggestion"]')
  await row.waitFor({ timeout: 30_000 })
  assert.match(await row.innerText(), /已完成，等你决定下一步/)
  assert.deepEqual(await row.locator('[data-action]').evaluateAll(els => els.map(e => e.getAttribute('data-action'))), ['local', 'ask'])
  await row.locator('[data-action="ask"]').click()
  const failed = page.locator('[data-attention-row="coordinator_failed"]')
  await failed.waitFor({ timeout: 30_000 })
  assert.equal(await failed.locator('[data-action="ask"]').count(), 1, '「再请一次」')
  for (const text of await page.locator('[data-attention-row]').allInnerTexts()) assert.doesNotMatch(text, /自动执行|自动提交/)
  await page.close()
})

test('F033：讨论结束 → 弱提醒行（中性行首、不标需要介入），保留「派工」「请协调者分析」；点「派工」聚焦唯一输入框', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '提醒：讨论结束')
  await pickMode(page, 'discuss')
  await send(page, '聊完就停 [handoff-done]', ['c:e2e-full'])
  const row = page.locator('[data-attention-row="member_done_discussion"]')
  await row.waitFor({ timeout: 30_000 })
  assert.equal(await row.getAttribute('data-attention-weak'), '')
  assert.match(await row.innerText(), /^ⓘ .*讨论已结束/)
  assert.deepEqual(await row.locator('[data-action]').evaluateAll(els => els.map(e => e.getAttribute('data-action'))), ['local', 'ask'])
  await row.locator('[data-action="local"]').click()
  assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute('data-orkest-composer-input') ?? false), true)
  await page.close()
})

test('额度打满时排期 → 排期行只有「取消」、不暗示自动执行；取消后推荐卡「已拒绝」', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '提醒：排期')
  // F033：实现节点只允许交给检视，排期到点再实现的建议在讨论之后才在出边上。
  await pickMode(page, 'discuss')
  await send(page, '规划一下 [pause:e2e-maxed]', ['c:e2e-full'])
  const row = page.locator('[data-attention-row="scheduled"]')
  await row.waitFor({ timeout: 30_000 })
  // 替身额度在一小时后重置：23 点后运行时跨天，时刻带「M月D日」前缀（momentText，F009-CODE-015 / 023）。
  assert.match(await row.innerText(), /已排期 · 等 .+ 额度 (\d{1,2}月\d{1,2}日 )?\d{2}:\d{2} 恢复后提交/)
  assert.doesNotMatch(await row.innerText(), /自动/)
  assert.deepEqual(await row.locator('[data-action]').evaluateAll(els => els.map(e => e.getAttribute('data-action'))), ['cancel_schedule'])
  await row.locator('[data-action="cancel_schedule"]').click()
  await page.locator('[data-recommendation-row][data-state="rejected"]').waitFor({ timeout: 20_000 })
  await page.close()
})
