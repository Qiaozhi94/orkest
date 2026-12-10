/**
 * F043 T904（`US-004`、`FR-006`、`UX-001`、`AC-007`；`US-001`、`AC-001` 的真实宿主一半）—— 真实 dsh 里的工作目录行与草稿目录：
 * - 无项目新任务：派工前任务头是「草稿（首次派工时创建）」，不给可复制的路径；派工后变成「草稿」+ 路径，路径在隔离 `DSH_HOME`
 *   的 profile 数据根下、真实存在、不是全局目录；替身成员在那里干活。
 * - 复制路径：有剪贴板就复制，没有就退化为选中（两种结局都在 `data-copy-outcome` 上可见）。
 * - 项目任务没有这一行；独立会话头有这一行（派工后是草稿目录）。
 * 默认跳过（同其它 e2e：`ORKEST_E2E=1`、隔离 `DSH_HOME`、随机端口）。不可用与全局两态由 core-ui 单测与旅程覆盖（e2e 宿主总有 profile 数据根）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { openTask } from './support/evidence.ts'
import { send, SKIP, useEnv } from './support/orkest.ts'
import { createTaskDirect, startSoloRoom } from './support/remote.ts'
import { createProjectDirect } from './support/project-f042.ts'

const env = useEnv()

test('无项目新任务：派工前「首次派工时创建」、无路径；派工后「草稿」+ 路径（profile 数据根下、真实存在、不是全局目录）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const { task } = await createTaskDirect(page, `草稿目录 e2e ${String(Date.now())}`)
  await openTask(page, task.task_id)
  const line = page.locator('[data-task-header] [data-workspace-line]')
  await line.waitFor({ timeout: 10_000 })
  assert.equal(await line.getAttribute('data-workspace-line'), 'scratch_pending')
  assert.equal(await line.locator('[data-workspace-path]').count(), 0, '待创建时不显示一个尚不存在的路径')
  await send(page, '干活', ['c:e2e-full'])
  await page.locator('[data-dispatch-row][data-observed="completed"], [data-dispatch-row][data-observed="running"]').first().waitFor({ timeout: 30_000 })
  await page.locator('[data-task-header] [data-workspace-line="scratch"]').waitFor({ timeout: 20_000 })
  const shown = await page.locator('[data-task-header] [data-workspace-path]').innerText()
  assert.match(shown, new RegExp(`orkest/scratch/task-${task.task_id}$`, 'u'), '界面显示的就是该任务的草稿目录')
  assert.ok(existsSync(shown), `草稿目录已建：${shown}`)
  const home = process.env.DSH_HOME
  if (home !== undefined) assert.ok(shown.startsWith(realpathSync(home)) || shown.startsWith(home), `在隔离 DSH_HOME 下（profile 数据根）：${shown}`)
  assert.notEqual(realpathSync(shown), realpathSync(join(env.current.dsh.root, 'workspace')), '不是全局目录')
  await page.locator('[data-task-header] [data-workspace-copy]').click()
  await page.waitForFunction(() => (document.querySelector('[data-task-header] [data-workspace-copy]')?.getAttribute('data-copy-outcome') ?? '') !== '', undefined, { timeout: 5_000 })
  const outcome = await page.locator('[data-task-header] [data-workspace-copy]').getAttribute('data-copy-outcome')
  assert.ok(outcome === 'copied' || outcome === 'selected', `复制或退化为选中：${String(outcome)}`)
  await page.close()
})

test('项目任务没有工作目录行（所属项目行已表达）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'f043-e2e-proj-')))
  try {
    const project = await createProjectDirect(page, 'F043 项目', dir)
    const { task } = await createTaskDirect(page, `项目任务 ${String(Date.now())}`, project.project_id)
    await openTask(page, task.task_id)
    await page.locator('[data-task-header] [data-task-project]').waitFor({ timeout: 10_000 })
    assert.equal(await page.locator('[data-task-header] [data-workspace-line]').count(), 0)
  } finally {
    await page.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('独立会话头：派工后显示它自己的草稿目录（room-<id>）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const stamp = String(Date.now())
  const roomId = await startSoloRoom(page, `独立会话草稿 ${stamp}`)
  await page.click('[data-rail-item="session"]')
  await page.click('[data-threads-tab="solo"]')
  await page.locator(`[data-room-row="${roomId}"]`).click()
  const line = page.locator(`[data-room-head="${roomId}"] [data-workspace-line="scratch"]`)
  await line.waitFor({ timeout: 30_000 })
  const shown = await line.locator('[data-workspace-path]').innerText()
  assert.match(shown, new RegExp(`orkest/scratch/room-${roomId}$`, 'u'))
  assert.ok(existsSync(shown), `草稿目录已建：${shown}`)
  await page.close()
})
