/**
 * F038 T101/T102 与 F056：省略空置顶节，会话分类与归档仍显示空态。
 * 单独一个 spec = 单独一个干净的 dsh（别的用例的任务 / 会话不会混进来）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { newTask, SKIP, useEnv } from './support/orkest.ts'

const env = useEnv()

test('任务面：首次使用引导；无置顶时只显示最近；归档视图没有匹配结果时仍能清除筛选', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await page.locator('[data-issue-first]').waitFor({ timeout: 10_000 })
  await page.locator('[data-rail-archive]').click()
  assert.equal(await page.locator('[data-rail-archive]').getAttribute('title'), '归档任务 · 0')
  assert.match(await page.locator('[data-rail-pane="task"] [data-rail-empty]').innerText(), /没有匹配结果/u)
  await page.getByRole('button', { name: '清除筛选' }).click()
  assert.equal(await page.locator('[data-issue-first]').count(), 0)
  await page.locator('[data-rail-archive-back]').click()
  await newTask(page, `空态旅程 ${String(Date.now())}`)
  await page.locator('[data-task-row]').first().waitFor({ timeout: 20_000 })
  assert.deepEqual(await page.locator('[data-rail-section-title]').allTextContents(), ['最近'])
  await page.close()
})

test('会话面：省略空置顶节，保留独立会话和归档的空态（归档计数 0）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await page.click('[data-rail-item="session"]')
  await page.locator('[data-threads-surface]').waitFor({ timeout: 10_000 })
  await page.click('[data-threads-tab="solo"]')
  const rail = page.locator('[data-rail-pane="thread"]')
  assert.match(await rail.locator('[data-rail-section="sessions"] [data-rail-empty]').innerText(), /这一类下还没有会话/u)
  assert.equal(await rail.locator('[data-rail-section="pinned"]').count(), 0)
  await page.locator('[data-threads-archived]').click()
  await page.locator('[data-threads-archive-header]').waitFor({ timeout: 10_000 })
  assert.match(await page.locator('[data-threads-archive-header]').innerText(), /归档会话 · 0$/u)
  assert.match(await page.locator('[data-rail-pane="thread"] [data-rail-empty]').innerText(), /暂无归档会话/u)
  await page.close()
})
