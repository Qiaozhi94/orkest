/**
 * BUG-20261017012：选中过一个任务后点「新建任务」，新建页右侧不再显示那个任务的轨迹 / 活动副栏。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { lastDispatch, newTask, send, SKIP, useEnv } from './support/orkest.ts'

const env = useEnv()

test('BUG-20261017012：新建页没有上一个任务的副栏', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, `副栏残留 ${String(Date.now())}`)
  await send(page, '先做一点', ['c:e2e-full'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 30_000 })
  await page.click('[data-layout-mode="inspect"]')
  await page.locator('[data-side-panel]').first().waitFor({ timeout: 10_000 })
  await page.click('[data-task-new]')
  await page.locator('[data-new-entry-card]').waitFor({ timeout: 10_000 })
  assert.equal(await page.locator('[data-side-panel]').count(), 0, '新建页没有副栏')
  await page.close()
})
