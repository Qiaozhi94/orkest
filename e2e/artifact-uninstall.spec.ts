/**
 * T104 [TEST] · 旅程 J4 贡献点与卸载（spec US-005；AC-010、AC-011、AC-014；AC-012 的聚焦部分）。
 *
 * 真实 dsh（隔离 `DSH_HOME`、随机端口，见 e2e/README.md）+ 真实 Core + `@qiaozhi/orkest-artifact` 行 + 替身执行器。
 * 工作区是 harness 的 `<root>/workspace`，本用例先把它建成 Git 仓库。替身成员按 `[output:docs/plan.md]` 写文件并经 `handoff.outputs`
 * 声明（e2e/support/fake-executor），执行结束 → Core 结算 → 插件生成 r1、写 OutputRef 与 facet：
 * 1. Room 派工结果下方出现文件链接「plan.md · v1」，标题含 artifact；点击链接→ 切到资源 tab、资源视图聚焦到该 revision（AC-010 / AC-012）；
 * 2. 概览简况「产出 1」（来自插件贡献的 facet，AC-011）；
 * 3. 卸载 `orkest-artifact` 行（去掉行，不是 disabled）并重启 → 资源 tab 呈 absent（安装指引）；Room 产出行与概览计数仍在，禁用并提示「能力当前不可用」（AC-014）；
 * 4. 恢复该行并重启 → 资源视图里 r1 照常可读（内容即交付那一刻的文件）。
 *
 * 承接 T015（产出行）、T016（概览 facet）、T024（资源视图）、T025（profile 行）。在它们落地之前本旅程在第一条断言（profile 里没有该行）挂红。
 * 界面锚点里，产出行 / 资源视图内部的 `data-*` 由交互稿（T018 / T019）定；这里只用 Core 现有锚点（`data-tab`、`data-plugin-view`、
 * `data-overview-summary`、`data-dispatch-row`）与可见文案，新锚点集中在 {@link SEL}，交互稿定稿后只改这里。
 *
 * 执行：`pnpm run build:core-service && pnpm run build:client && DSH_HOME=$(mktemp -d) ORKEST_E2E=1 node --test e2e/artifact-uninstall.spec.ts`
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { Page } from 'playwright'

import { lastDispatch, send, SKIP, useEnv } from './support/orkest.ts'
import { callRemote, createTaskDirect, workspaceProjectId } from './support/remote.ts'

const env = useEnv({ artifact: true })

/** Artifact 插件在 profile 里的行（T025）。 */
const ARTIFACT_ROW = 'orkest-artifact'
const ARTIFACT_PACKAGE = '@qiaozhi/orkest-artifact'

/** 测试轨对新组件锚点的期望（交互稿 T018 / T019 定稿后对齐）。 */
const SEL = {
  /** Room 派工结果下方的产出行（标题 + kind + 打开）。 */
  outputRow: (scope: ReturnType<typeof lastDispatch>) => scope.locator('[data-output-row]').filter({ hasText: 'plan.md' }),
  outputOpen: '[data-output-open]',
  /** 资源视图里被 `focus` 定位的 revision。 */
  focusedRevision: '[data-plugin-view="resources"] [data-focused="true"]',
} as const

/** 把 harness 的工作区建成 Git 仓库（同一 spec 文件共用一个 dsh / 工作区，只建一次）。 */
function initRepo(dir: string): void {
  if (existsSync(join(dir, '.git'))) return
  mkdirSync(dir, { recursive: true })
  const git = (args: string[]) => {
    const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' } })
    assert.equal(r.status, 0, `fixture git ${args.join(' ')}: ${r.stderr}`)
  }
  git(['init', '-q', '-b', 'main'])
  writeFileSync(join(dir, 'README.md'), '# e2e 工作区\n')
  git(['add', '-A'])
  git(['commit', '-q', '-m', 'init'])
}

async function openTask(page: Page, taskId: string): Promise<void> {
  await page.locator(`[data-task-row="${taskId}"]`).click()
  await page.waitForSelector('[data-task-title]')
}

interface ChangeSetWire { readonly execution_id: string; readonly state: string; readonly files: readonly { path: string }[]; readonly declared_results?: readonly { path: string; origin?: string; rejected?: string }[] }

test('J4.0 前提（真实宿主的 Core 一段）：替身成员写文件并经 handoff 声明 → 真实 dsh 里 Core 拍前后快照（ctx.subprocess）、交付件按后快照结算', { skip: SKIP }, async () => {
  const workspace = join(env.current.dsh.root, 'workspace')
  initRepo(workspace)
  const page = await env.current.open()
  const { task } = await createTaskDirect(page, 'F015 J4.0 Core 结算', await workspaceProjectId(page, join(env.current.dsh.root, 'workspace')))
  await openTask(page, task.task_id)
  await send(page, '写实施计划 [output:docs/plan.md] [handoff:e2e-limited:verify]', ['c:e2e-full'])
  let sets: readonly ChangeSetWire[] = []
  for (let i = 0; i < 100; i++) {
    sets = await callRemote<readonly ChangeSetWire[]>(page, 'orkestWorkspace/listChangeSets', { input: { taskId: task.task_id } })
    if (sets[0]?.declared_results !== undefined) break
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  const set = sets[0]
  assert.ok(set, `该任务有一组变更：${JSON.stringify(sets)}`)
  assert.equal(set.state, 'ok')
  assert.deepEqual(set.files.map(f => f.path), ['docs/plan.md'])
  assert.deepEqual(set.declared_results?.map(r => [r.path, r.origin, r.rejected]), [['docs/plan.md', 'snapshot', undefined]])
  await page.close()
})

test('J4 产出行聚焦资源视图、概览「产出 1」；卸载 orkest-artifact 重启 → 资源 tab absent、产出行与计数仍在且提示能力不可用；恢复后 r1 可读', { skip: SKIP }, async t => {
  // 前提（T025）：e2e profile 的组合结果里有 Artifact 插件的行；没有就到此为止，后面的步骤都依赖它。
  assert.ok(env.current.dsh.dumpConfig().includes(ARTIFACT_PACKAGE), `e2e profile 含 ${ARTIFACT_PACKAGE} 行（行 id ${ARTIFACT_ROW}，T025）`)
  initRepo(join(env.current.dsh.root, 'workspace'))

  let page = await env.current.open()
  const { task } = await createTaskDirect(page, 'F015 J4 贡献点与卸载', await workspaceProjectId(page, join(env.current.dsh.root, 'workspace')))
  await openTask(page, task.task_id)
  await send(page, '写实施计划 [output:docs/plan.md] [handoff:e2e-limited:verify]', ['c:e2e-full'])

  await t.test('Room：派工结果下方出现精简产出卡片（含文件名、版本与变更行数，无冗余打开按钮）；点击整行切到资源 tab 并聚焦到 r1（AC-010 / AC-012）', async () => {
    const row = SEL.outputRow(lastDispatch(page))
    await row.waitFor({ timeout: 30_000 })
    assert.match(await row.innerText(), /plan\.md/u)
    assert.match(await row.innerText(), /v1/u)
    assert.match(await row.locator('[data-output-diff]').innerText(), /\+\d+/u)
    assert.equal(await row.locator('button', { hasText: /^打开$/u }).count(), 0)
    assert.match(await row.locator(SEL.outputOpen).getAttribute('title') ?? '', /artifact/u)
    await row.locator(SEL.outputOpen).click()
    await page.locator('[data-tab="resources"][aria-selected="true"]').waitFor({ timeout: 10_000 })
    const view = page.locator('[data-plugin-view="resources"][data-plugin-state="available"]')
    await view.waitFor({ timeout: 15_000 })
    const focused = page.locator(SEL.focusedRevision)
    await focused.waitFor({ timeout: 10_000 })
    await focused.locator('[data-artifact-preview-rev="1"]').waitFor({ timeout: 10_000 })
    assert.match(await focused.innerText(), /plan\.md/u)
  })

  await t.test('概览简况「产出 1」来自插件贡献的 facet（AC-011）', async () => {
    await page.locator('[data-tab="overview"]').click()
    const summary = page.locator('[data-overview-summary]')
    await summary.waitFor({ timeout: 10_000 })
    assert.match(await summary.innerText(), /产出 1/u)
  })
  await page.close()

  await env.current.dsh.setArtifact(false) // 卸载 = 去掉行（停用 disabled: true 按 ADR-0010 是 blocked(disabled)，不是 absent）
  await env.current.dsh.restart()
  page = await env.current.open()
  await openTask(page, task.task_id)

  await t.test('卸载插件重启：资源 tab 呈 absent（安装指引），不留空白（AC-014）', async () => {
    await page.locator('[data-tab="resources"]').click()
    const absent = page.locator('[data-plugin-view="resources"][data-plugin-state="absent"]')
    await absent.waitFor({ timeout: 15_000 })
    assert.match(await absent.innerText(), /资源视图由 Artifact 提供，当前未安装/u)
  })

  await t.test('卸载插件重启：Room 产出行仍显示标题与类型，禁用并提示「能力当前不可用」；概览计数仍在并附说明（AC-014 / UX-004）', async () => {
    await page.locator('[data-tab="room"]').click()
    const row = SEL.outputRow(page.locator('[data-dispatch-row]').first())
    await row.waitFor({ timeout: 15_000 })
    assert.match(await row.innerText(), /plan\.md/u)
    assert.ok(await row.locator(SEL.outputOpen).isDisabled())
    assert.match(await row.locator('[data-output-note]').innerText(), /能力当前不可用/u)
    await page.locator('[data-tab="overview"]').click()
    const summary = page.locator('[data-overview-summary]')
    await summary.waitFor({ timeout: 10_000 })
    assert.match(await summary.innerText(), /产出 1/u)
    assert.match(await page.locator('[data-overview]').innerText(), /能力当前不可用/u)
  })
  await page.close()

  await env.current.dsh.setArtifact(true)
  await env.current.dsh.restart()
  page = await env.current.open()
  await openTask(page, task.task_id)

  await t.test('恢复插件重启：资源视图里 r1 照常可读，内容是交付那一刻的文件（AC-014 / FR-012）', async () => {
    await page.locator('[data-tab="resources"]').click()
    const view = page.locator('[data-plugin-view="resources"][data-plugin-state="available"]')
    await view.waitFor({ timeout: 15_000 })
    await view.locator('[data-artifact-file="docs/plan.md"]').click()
    await view.locator('[data-artifact-preview-rev="1"]').waitFor({ timeout: 10_000 })
    await view.getByText('替身成员写的交付件').first().waitFor({ timeout: 10_000 })
  })
  await page.close()
})
