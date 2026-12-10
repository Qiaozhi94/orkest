/**
 * F012 [TEST] T104（`US-004`，`AC-009`）—— 两处左栏按项目分节；没有项目时与现状相同。
 * 真机 e2e，`ORKEST_E2E=1` 才跑。用例有先后：第一条在建任何项目之前跑。
 */
import { randomUUID } from 'node:crypto'
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import type { Page } from 'playwright'

import { SKIP, useEnv } from './support/orkest.ts'
import { callRemote, createTaskDirect } from './support/remote.ts'

const env = useEnv()
const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'orkest-f012-sections-')))
after(() => { rmSync(root, { recursive: true, force: true }) })

const sectionsOf = (page: Page, pane: string): Promise<readonly (readonly [string, string])[]> =>
  page.locator(`${pane} [data-rail-section]`).evaluateAll(els => els.map(e => [e.getAttribute('data-rail-section') ?? '', e.querySelector('[data-rail-section-title]')?.textContent ?? ''] as const))

async function createProject(page: Page, name: string): Promise<string> {
  const dir = path.join(root, name)
  mkdirSync(dir, { recursive: true })
  const project = await callRemote<{ project_id: string }>(page, 'orkestProjects/createProject', { input: { path: dir, idempotencyKey: randomUUID() } })
  assert.ok(typeof project.project_id === 'string')
  return project.project_id
}

const taskInProject = (page: Page, goal: string, projectId: string): Promise<{ task: { task_id: string } }> =>
  callRemote(page, 'orkestTasks/createTask', { input: { goal, idempotencyKey: randomUUID(), projectId } })

async function openTaskCategory(page: Page): Promise<void> {
  await page.click('[data-rail-item="session"]')
  await page.locator('[data-threads-tab="task"]').click()
  await page.locator('[data-threads-surface][data-threads-category="task"]').waitFor({ timeout: 10_000 })
}

test('没有项目：两处左栏与现状相同，不出现「未归属项目」', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const { task } = await createTaskDirect(page, '没有项目的任务')
  await page.locator(`[data-task-row="${task.task_id}"]`).waitFor({ timeout: 10_000 })
  assert.deepEqual((await sectionsOf(page, '[data-task-pane]')).map(s => s[0]), ['pinned', 'tasks'])
  assert.doesNotMatch(await page.locator('[data-task-pane]').innerText(), /未归属项目/u)
  await openTaskCategory(page)
  assert.deepEqual((await sectionsOf(page, '[data-threads-pane]')).map(s => s[0]), ['pinned', 'sessions'])
  assert.doesNotMatch(await page.locator('[data-threads-pane]').innerText(), /未归属项目/u)
  await page.close()
})

test('有项目：置顶 → 项目分节（按最近活动倒序）→ 未归属项目；两处各测', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const older = await createProject(page, 'older-project')
  const newer = await createProject(page, 'newer-project')
  const a = await taskInProject(page, '老项目的任务', older)
  await page.waitForTimeout(20) // 活动时间要分得出先后
  const b = await taskInProject(page, '新项目的任务', newer)
  const expected = [`project:${newer}`, `project:${older}`]

  await page.locator(`[data-task-row="${b.task.task_id}"]`).waitFor({ timeout: 10_000 })
  await page.locator(`[data-task-row="${a.task.task_id}"]`).waitFor({ timeout: 10_000 })
  const left = await sectionsOf(page, '[data-task-pane]')
  assert.deepEqual(left.map(s => s[0]), ['pinned', ...expected, 'tasks'])
  assert.deepEqual(left.slice(1).map(s => s[1]), ['newer-project', 'older-project', '未归属项目'])
  assert.equal(await page.locator(`[data-task-pane] [data-rail-section="project:${older}"] [data-task-row="${a.task.task_id}"]`).count(), 1, '任务在自己项目的分节里')

  await openTaskCategory(page)
  const threads = await sectionsOf(page, '[data-threads-pane]')
  assert.deepEqual(threads.map(s => s[0]), ['pinned', ...expected, 'sessions'])
  assert.deepEqual(threads.slice(1).map(s => s[1]), ['newer-project', 'older-project', '未归属项目'])
  await page.close()
})
