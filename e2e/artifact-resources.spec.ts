/**
 * F015 T024 / T025（`FR-010`, `FR-012`, `AC-012`, `AC-014`）—— Artifact 插件的资源视图在真实 dsh 里渲染（插件交互稿 AV-01–AV-10）：
 * - profile 组合后有 `orkest-artifact` 行且未停用（T025：e2e 入口按 `artifact: true` 挂它）；
 * - 资源 tab 由 Core 呈形态 B，`task.view` 的 `resources` 条目渲染插件视图：两部分各自的空态文案；
 * - 夹具工作区是 Git 仓库：派工执行期间改一个文件 → 停止后「变更」区列出该派工与文件，展开是带行号的 hunk；
 *   「登记为产出」→「产出」区出现 r1（用户登记、派工后快照），正文可读；按钮主文案不含「恢复」「回滚」（UX-002）；
 * - 去掉这一行重启（卸载）→ 资源 tab 回到「未安装」态（AC-014 的缺失态一半；产出行 / 计数随 T015 / T016、T104 补）。
 * 默认跳过（同其它 e2e：`ORKEST_E2E=1`、隔离 `DSH_HOME`、随机端口）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { newTask, send, SKIP, stopViaComposer, useEnv } from './support/orkest.ts'
import { workspaceProjectId } from './support/remote.ts'

const env = useEnv({ artifact: true })

/** 把用例的工作区做成一个有一次提交的 Git 仓库（不碰本机任何真实仓库）。 */
function gitInit(dir: string): void {
  const git = (...args: string[]): void => { execFileSync('git', ['-C', dir, ...args], { stdio: 'pipe', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } }) }
  git('init', '-q')
  git('-c', 'user.name=e2e', '-c', 'user.email=e2e@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'init')
}

async function openResources(goal: string) {
  const page = await env.current.open()
  await newTask(page, goal)
  await page.locator('[data-tab="resources"]').click()
  return page
}

test('T025：profile 组合后有 orkest-artifact 行且未停用；启动日志零缺包', { skip: SKIP }, () => {
  const tree = env.current.dsh.dumpConfig()
  const at = tree.indexOf('id: orkest-artifact\n')
  assert.ok(at >= 0, 'orkest-artifact 不在组合后的 profile 树里')
  const block = tree.slice(at, tree.indexOf('\n- ', at + 1))
  assert.match(block, /name: '?@qiaozhi\/orkest-artifact'?/)
  assert.doesNotMatch(block, /disabled: true/)
  assert.doesNotMatch(env.current.dsh.log(), /orkest-artifact[^\n]*(failed to import|Cannot find module|did not activate)/i)
})

test('资源 tab：插件视图（形态 B）渲染「产出」「变更」两部分，新任务各自是空态文案', { skip: SKIP }, async () => {
  const page = await openResources('资源视图：空态')
  const host = page.locator('[data-plugin-view="resources"][data-plugin-state="available"]')
  await host.waitFor({ timeout: 20_000 })
  const outputs = host.locator('[data-view-part="outputs"][data-part-state="empty"]')
  const changes = host.locator('[data-view-part="changes"][data-part-state="empty"]')
  await outputs.waitFor({ timeout: 20_000 })
  await changes.waitFor({ timeout: 20_000 })
  assert.match(await outputs.innerText(), /还没有产出/)
  assert.match(await changes.innerText(), /这个任务还没有派工，没有可列的变更/)
  await page.close()
})

test('变更 → hunk → 登记为产出：派工期间改的文件按派工列出、带行号；登记后产出区出现 r1（用户登记、派工后快照）', { skip: SKIP }, async () => {
  const workspace = join(env.current.dsh.root, 'workspace')
  gitInit(workspace)
  const page = await env.current.open()
  await newTask(page, '资源视图：登记', await workspaceProjectId(page, workspace)) // F043：在夹具仓库里干活要挂项目
  await send(page, '[hold] 写个计划', ['c:e2e-full'])
  await page.locator('[data-dispatch-row][data-observed="running"]').waitFor({ timeout: 20_000 })
  // 执行期间（前快照之后）写一个文件：按派工前后快照比较，它归这次派工（spec 边界场景「用户在派工期间手改文件」）。
  await writeFile(join(workspace, 'plan.md'), '# 计划\n\n- 第一步\n- 第二步\n')
  await stopViaComposer(page)
  await page.locator('[data-dispatch-row][data-observed="stopped"]').waitFor({ timeout: 20_000 })
  await page.locator('[data-tab="resources"]').click()
  const host = page.locator('[data-plugin-view="resources"][data-plugin-state="available"]')
  const file = host.locator('[data-change-group] [data-change-file="plan.md"][data-change-status="added"]')
  for (let i = 0; i < 20 && await file.count() === 0; i++) {
    // 后快照在终态时入队，执行结束后的一小段时间里变更集还没闭合：重试读一次。
    await page.locator('[data-tab="overview"]').click()
    await page.locator('[data-tab="resources"]').click()
    await new Promise(r => setTimeout(r, 500))
  }
  await file.waitFor({ timeout: 10_000 })
  const group = host.locator('[data-change-group]').first()
  assert.equal(await group.getAttribute('data-snapshot-state'), 'ok')
  for (const label of await group.locator('button').allInnerTexts()) assert.doesNotMatch(label, /^(恢复|回滚)|回滚/, `按钮主文案不得暗示写回：${label}`)
  await file.locator('[data-change-toggle]').click()
  const added = file.locator('[data-hunk-row="add"]')
  await added.first().waitFor({ timeout: 10_000 })
  assert.equal(await added.first().getAttribute('data-new'), '1')
  assert.equal(await added.first().getAttribute('data-old'), '')
  await file.locator('[data-action="register"]').click()
  const toast = host.locator('[data-toast]')
  await toast.waitFor({ timeout: 10_000 })
  assert.match(await toast.innerText(), /已登记为产出：plan\.md r1/)
  const revision = host.locator('[data-view-part="outputs"] [data-revision][data-focused="true"]')
  await revision.waitFor({ timeout: 10_000 })
  const receipt = revision.locator('[data-receipt="r1"]')
  await receipt.waitFor({ timeout: 10_000 })
  assert.equal(await receipt.getAttribute('data-receipt-origin'), 'snapshot')
  assert.match(await receipt.innerText(), /用户登记/)
  await revision.locator('[data-content-view="markdown"]').waitFor({ timeout: 10_000 })
  assert.match(await revision.locator('[data-content-view="markdown"]').innerText(), /第一步/)
  await page.close()
})

test('卸载（去掉 orkest-artifact 行重启）→ 资源 tab 回到「未安装」态，不留空白', { skip: SKIP }, async () => {
  await env.current.dsh.setArtifact(false)
  await env.current.dsh.restart()
  try {
    const page = await openResources('资源视图：卸载')
    const absent = page.locator('[data-plugin-view="resources"][data-plugin-state="absent"]')
    await absent.waitFor({ timeout: 20_000 })
    assert.match(await absent.innerText(), /资源视图由 Artifact 提供，当前未安装/)
    await page.close()
  } finally {
    await env.current.dsh.setArtifact(true)
  }
})
