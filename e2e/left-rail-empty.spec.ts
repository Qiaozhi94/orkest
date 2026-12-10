/**
 * F038 [TEST] T101 / T102（US-001 / US-004）—— 空态：没有置顶、没有归档时左栏各节写明空态（UX-002，不以空白表达缺失）。
 * 单独一个 spec = 单独一个干净的 dsh（别的用例的任务 / 会话不会混进来）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { SKIP, useEnv } from './support/orkest.ts'

const env = useEnv()

test('任务面：首次使用引导；有任务后「置顶」节写「暂无置顶任务」；归档视图写「暂无归档任务」（计数 0）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await page.locator('[data-issue-first]').waitFor({ timeout: 10_000 })
  await page.locator('[data-rail-archive]').click()
  await page.locator('[data-rail-archive-header]').waitFor({ timeout: 10_000 })
  assert.match(await page.locator('[data-rail-archive-header]').innerText(), /归档任务 · 0$/u)
  assert.match(await page.locator('[data-rail-pane="task"] [data-rail-empty]').innerText(), /暂无归档任务/u, '归档空态，不是首次使用引导')
  assert.equal(await page.locator('[data-issue-first]').count(), 0)
  await page.locator('[data-rail-archive-back]').click()
  await page.locator('[data-task-new]').click()
  await page.fill('[data-new-entry-goal]', `空态旅程 ${String(Date.now())}`)
  await page.locator('[data-new-entry-more]').click()
  await page.locator('[data-new-entry-create]').click()
  await page.locator('[data-task-row]').first().waitFor({ timeout: 20_000 })
  assert.match(await page.locator('[data-rail-section="pinned"] [data-rail-empty]').innerText(), /暂无置顶任务/u)
  await page.close()
})

test('会话面：「置顶」节写「暂无置顶会话」、归档视图写「暂无归档会话」（计数 0）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await page.click('[data-rail-item="session"]')
  await page.locator('[data-threads-surface]').waitFor({ timeout: 10_000 })
  await page.click('[data-threads-tab="solo"]')
  assert.match(await page.locator('[data-rail-pane="thread"] [data-rail-section="pinned"] [data-rail-empty]').innerText(), /暂无置顶会话/u)
  await page.locator('[data-threads-archived]').click()
  await page.locator('[data-threads-archive-header]').waitFor({ timeout: 10_000 })
  assert.match(await page.locator('[data-threads-archive-header]').innerText(), /归档会话 · 0$/u)
  assert.match(await page.locator('[data-rail-pane="thread"] [data-rail-empty]').innerText(), /暂无归档会话/u)
  await page.close()
})
