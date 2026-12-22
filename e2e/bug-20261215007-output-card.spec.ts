/**
 * BUG-20261215007 端到端回归：派工产出 5 个文件时的精简 diff 卡片体验。
 * - 默认展示前 3 行，底部按钮「展开其余 2 个文件…」可展开全部 5 行并收起至前 3 行；
 * - 卡片头部显示「5 个产出文件」与汇总 `+N`，点击可整体折叠 / 展开；
 * - 取消独立「打开」按钮，每行右侧展示 `+N` diff 统计，点击文件行本身即跳转资源视图聚焦该产出。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { Page } from 'playwright'

import { lastDispatch, send, SKIP, useEnv } from './support/orkest.ts'
import { createTaskDirect, workspaceProjectId } from './support/remote.ts'

const env = useEnv({ artifact: true })

function initRepo(dir: string): void {
  if (existsSync(join(dir, '.git'))) return
  mkdirSync(dir, { recursive: true })
  const git = (args: string[]) => {
    const r = spawnSync('git', args, {
      cwd: dir,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_AUTHOR_NAME: 't',
        GIT_AUTHOR_EMAIL: 't@example.com',
        GIT_COMMITTER_NAME: 't',
        GIT_COMMITTER_EMAIL: 't@example.com',
      },
    })
    assert.equal(r.status, 0, `fixture git ${args.join(' ')}: ${r.stderr}`)
  }
  git(['init', '-q', '-b', 'main'])
  writeFileSync(join(dir, 'README.md'), '# e2e 007\n')
  git(['add', '-A'])
  git(['commit', '-q', '-m', 'init'])
}

async function openTask(page: Page, taskId: string): Promise<void> {
  await page.locator(`[data-task-row="${taskId}"]`).click()
  await page.waitForSelector('[data-task-title]')
}

test('BUG-20261215007：5 个产出文件默认展示前 3 行、支持展开收起与整体折叠、整行点击打开并展示 diff 行数', { skip: SKIP }, async () => {
  const workspace = join(env.current.dsh.root, 'workspace')
  initRepo(workspace)

  const page = await env.current.open()
  const { task } = await createTaskDirect(page, 'BUG-20261215007 精简产出卡片', await workspaceProjectId(page, workspace))
  await openTask(page, task.task_id)

  await send(
    page,
    '交付五份文件 [output:docs/a.md] [output:docs/b.md] [output:src/c.ts] [output:src/d.ts] [output:src/e.ts] [handoff:e2e-limited:verify]',
    ['c:e2e-full'],
  )

  const dispatch = lastDispatch(page)
  const card = dispatch.locator('[data-output-card]')
  await card.waitFor({ timeout: 30_000 })

  // 等待全部 5 个产出结算完成
  await page.waitForFunction(
    () => document.querySelector('[data-output-card-header]')?.textContent?.includes('5 个产出文件') ?? false,
    undefined,
    { timeout: 30_000 },
  )

  const header = card.locator('[data-output-card-header]')
  assert.match(await header.innerText(), /5 个产出文件/u)
  assert.match(await header.locator('[data-output-summary-diff]').innerText(), /\+\d+/u)

  // 默认仅展示前 3 行
  const rows = card.locator('[data-output-row]')
  assert.equal(await rows.count(), 3)
  assert.equal(await card.locator('button', { hasText: /^打开$/u }).count(), 0)
  assert.match(await rows.first().locator('[data-output-diff]').innerText(), /\+\d+/u)

  // 展开其余 2 个文件
  const expand = card.locator('[data-output-expand]')
  assert.match(await expand.innerText(), /展开其余 2 个文件/u)
  await expand.click()
  assert.equal(await rows.count(), 5)
  assert.match(await expand.innerText(), /收起至前 3 个文件/u)

  // 收起回前 3 行
  await expand.click()
  assert.equal(await rows.count(), 3)

  // 点击头部整体折叠与展开
  await header.click()
  assert.equal(await card.locator('[data-output-list]').count(), 0)
  await header.click()
  assert.equal(await card.locator('[data-output-list]').count(), 1)

  // 整行点击直接跳转资源 tab 并聚焦该产出
  const firstRowBtn = rows.first().locator('[data-output-open]')
  await firstRowBtn.click()
  await page.locator('[data-tab="resources"][aria-selected="true"]').waitFor({ timeout: 10_000 })
  await page.locator('[data-plugin-view="resources"][data-plugin-state="available"] [data-focused="true"]').waitFor({ timeout: 15_000 })

  await page.close()
})
