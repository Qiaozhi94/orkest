/**
 * CODE-011 — 放弃 unknown 后的呈现（spec §5 终态映射表「Room 呈现：已放弃」、FR-009 派生表「执行失败 / 中断，
 * 以及用户放弃后的 unreachable」）：Room 行写「已放弃」，不再写「执行可能仍在进行」；任务列表标执行失败（需要介入）。
 * 重启期间让替身续接失败，接管必然失败、稳定落 unknown（见 room-timeline.spec.ts 首条的说明）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { newTask, send, SKIP, useEnv } from './support/orkest.ts'

const env = useEnv()

test('放弃 unknown：Room 行写「已放弃」而非「可能仍在进行」，任务列表标「执行失败」', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '放弃：不可达的执行')
  await send(page, '[hold] 做到一半', ['c:e2e-full'])
  await page.locator('[data-dispatch-row][data-observed="running"]').waitFor({ timeout: 20_000 })
  await page.close()
  // 重启后接管必然失败 → 落 unknown（原来靠启动 claim 与对账接管撞车，BUG-20261005001 合流后不再撞）。
  await env.current.dsh.setResumeFailure('e2e-full', '替身：续接失败')
  await env.current.dsh.restart()
  const again = await env.current.open()
  await again.click('[data-task-row]:has-text("放弃：不可达的执行")')
  await again.locator('[data-dispatch-row][data-observed="unknown"]').waitFor({ timeout: 20_000 })
  await again.locator('[data-member-header] [data-abandon]').click()
  const row = again.locator('[data-dispatch-row][data-dispatch-state="failed"]')
  await row.waitFor({ timeout: 10_000 })
  const text = await row.innerText()
  assert.match(text, /已放弃/)
  assert.doesNotMatch(text, /可能仍在进行/)
  assert.equal(await again.locator('[data-member-ops]').count(), 0, '放弃后消息头不再有处置按钮')
  const listRow = again.locator('[data-task-row]:has-text("放弃：不可达的执行")')
  await again.waitForFunction(() => document.querySelector('[data-task-row][data-status="failed"]') !== null, undefined, { timeout: 10_000 })
  assert.equal(await listRow.getAttribute('data-attention'), 'true')
  await again.close()
})
