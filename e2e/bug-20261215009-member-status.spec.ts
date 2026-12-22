/**
 * BUG-20261215009 真实执行记录复验（隔离 DSH_HOME + 替身执行器）：
 * 同一任务会话内，无需展开「过程」，每位成员回复头独立呈现各自的真实执行状态与耗时：
 * 并发「执行中」vs「已完成」、主动「已停止」、「等待审批」→「已完成」、以及「失败」。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { FULL, LIMITED, sendVia, waitTerminal } from './support/evidence.ts'
import { openNewTask } from './support/notify.ts'
import { SKIP, stopViaComposer, useEnv } from './support/orkest.ts'

const env = useEnv()

test('BUG-20261215009：并发成员各自独立显示执行中/已完成，且已停止、等待审批、失败均无需展开过程即可读出', { skip: SKIP }, async t => {
  const page = await env.current.open()
  t.after(async () => { await page.close() })
  const { roomId } = await openNewTask(page, 'BUG-20261215009 成员独立状态')

  // 1. 并发：成员 A（full）挂起保持「执行中」，成员 B（limited）立即完成为「已完成」
  const dispatchA = await sendVia(page, roomId, { body: '[hold] 成员 A 长执行', comboRef: FULL, mode: 'implement' })
  const dispatchB = await sendVia(page, roomId, { body: '[no-hold] 成员 B 快速完成', comboRef: LIMITED, mode: 'implement' })
  assert.equal((await waitTerminal(page, roomId, dispatchB)).state, 'settled')

  const rowA = page.locator(`[data-dispatch-row="${dispatchA}"]`)
  const rowB = page.locator(`[data-dispatch-row="${dispatchB}"]`)
  await rowA.locator('[data-member-reply-status]').filter({ hasText: /执行中/u }).waitFor({ timeout: 20_000 })
  await rowB.locator('[data-member-reply-status]').filter({ hasText: /已完成/u }).waitFor({ timeout: 20_000 })
  assert.equal(await rowA.locator('[data-member-spinner]').count(), 1, '运行中成员应带转圈指示')
  assert.equal(await rowB.locator('[data-member-spinner]').count(), 0, '已完成成员不应带转圈指示')
  assert.ok((await rowA.locator('[data-member-reply-elapsed]').innerText()).trim().length > 0, '运行中成员显示耗时')
  assert.ok((await rowB.locator('[data-member-reply-elapsed]').innerText()).trim().length > 0, '已完成成员显示耗时')

  // 2. 停止成员 A → 回复头转为「已停止」
  await stopViaComposer(page)
  await rowA.locator('[data-member-reply-status]').filter({ hasText: /已停止/u }).waitFor({ timeout: 20_000 })

  // 3. 等待审批 → 回复头独立显示「等待审批」，允许后转为「已完成」
  const dispatchApproval = await sendVia(page, roomId, { body: '[approval] 需要审批的操作', comboRef: FULL, mode: 'implement' })
  const rowApproval = page.locator(`[data-dispatch-row="${dispatchApproval}"]`)
  await rowApproval.locator('[data-member-reply-status]').filter({ hasText: /等待审批/u }).waitFor({ timeout: 20_000 })
  await rowApproval.locator('[data-approval-disclosure] > summary').first().click()
  await rowApproval.locator('[data-approval-allow]').first().click()
  await rowApproval.locator('[data-member-reply-status]').filter({ hasText: /已完成/u }).waitFor({ timeout: 20_000 })

  // 4. 失败 → 回复头直接显示「失败」
  const dispatchFail = await sendVia(page, roomId, { body: '[fail] 触发执行失败', comboRef: FULL, mode: 'implement' })
  const rowFail = page.locator(`[data-dispatch-row="${dispatchFail}"]`)
  await rowFail.locator('[data-member-reply-status]').filter({ hasText: /失败/u }).waitFor({ timeout: 20_000 })
})
