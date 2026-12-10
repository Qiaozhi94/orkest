/**
 * F033 T063（`FR-018`，`AC-018`；D-024，BUG-20260929006）— 派工失败的提示可人工确认：
 * 点「知道了」后红色失败行收起为弱化的「（已确认）」一行并保留原因，任务列表不再标执行失败、不需要介入；派工仍是 failed。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { mention, newTask, pickMode, SKIP, useEnv } from './support/orkest.ts'

const env = useEnv()

test('失败提示点「知道了」：提示收起、保留原因，任务列表解除执行失败', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const goal = '失败确认：检视读不出的文件'
  await newTask(page, goal)
  await pickMode(page, 'verify')
  await mention(page, 'c:e2e-full')
  await page.fill('[data-dispatch-panel] [data-subject-paths]', 'docs/__并不存在__.md')
  await page.locator('[data-dispatch-panel] [data-precheck]').waitFor()
  await page.fill('[data-orkest-composer-input]', '检视这个文件')
  await page.click('[data-send]')
  const row = page.locator('[data-dispatch-row][data-dispatch-mode="verify"]')
  await row.locator('[data-dispatch-failure]').waitFor({ timeout: 20_000 })
  const taskRow = page.locator(`[data-task-row]:has-text("${goal}")`)
  const statusOf = (want: string) => page.waitForFunction(([g, w]) => [...document.querySelectorAll('[data-task-row]')].find(e => e.textContent?.includes(g as string))?.getAttribute('data-status') === w, [goal, want], { timeout: 10_000 })
  await statusOf('failed')
  assert.equal(await taskRow.getAttribute('data-attention'), 'true')

  await row.locator('[data-ack-failure]').click()
  const acked = row.locator('[data-failure-acked]')
  await acked.waitFor({ timeout: 10_000 })
  assert.match(await acked.innerText(), /指派失败（已确认）/)
  assert.match(await acked.innerText(), /读不出/, '保留失败原因')
  assert.equal(await row.locator('[data-dispatch-failure]').count(), 0)
  assert.equal(await row.locator('[data-ack-failure]').count(), 0)
  assert.equal(await row.getAttribute('data-dispatch-state'), 'failed', '派工仍是 failed')
  await statusOf('completed')
  assert.equal(await taskRow.getAttribute('data-attention'), 'false')
  await page.close()
})
