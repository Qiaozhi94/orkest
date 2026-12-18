/**
 * F015 T028 — 真实成员冒烟（AC-001 / AC-007；静默失效 #30–#32）：真实 dsh + 真实 Claude 成员 + Artifact 插件 + 真实浏览器。
 *
 * 工作区是临时 Git 仓库（有一次提交，另有一份用户自己的未提交改动）。派一次「实现」：让成员用文件工具新建
 * `docs/smoke-plan.md` 并经 `handoff.outputs` 声明它。断言（只从界面与文件系统观测）：
 * - 资源视图「变更」区列出 `docs/smoke-plan.md`（新增），用户此前的未提交改动不在其中；
 * - 「产出」区出现 r1，回执写明成员声明、内容取自快照；
 * - 用户仓库 `.git` 的文件集合与内容前后一致（不比 mtime，DQ-002）；用户的未提交文件内容不变。
 *
 * 花 CLI 额度：只在 `ORKEST_SMOKE=1` 时跑；隔离 `DSH_HOME`、随机端口（e2e 支架）。本机没有 claude 时明确跳过。
 */
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright'
import type { Browser, Page } from 'playwright'

import { openApprovalDetails, clearComposer, lastDispatch, mention, mentionDefaults, mentionKeysOf, newTask, pickMode } from '../../e2e/support/orkest.ts'
import { workspaceProjectId } from '../../e2e/support/remote.ts'
import { e2eBuildMissing, startDsh } from '../../e2e/support/dsh.ts'
import type { Dsh } from '../../e2e/support/dsh.ts'
import { fingerprint } from '../../packages/workspace-snapshot/tests/helpers.ts'
import { realClaudeSkip } from '../../e2e/support/real-claude.ts'
import { SMOKE_DISABLED_REASON, SMOKE_ENABLED } from './f002-harness.ts'
import { missingCli } from './cli-presence.ts'

const SKIP = realClaudeSkip('claude-code') ?? (!SMOKE_ENABLED ? SMOKE_DISABLED_REASON : e2eBuildMissing())
const ANSWER_MS = 300_000
const DRAFT = '用户自己的草稿（派工前的未提交改动）\n'

let dsh: Dsh | undefined
let browser: Browser | undefined

before(async () => {
  if (SKIP !== undefined) return
  dsh = await startDsh({ executors: 'real', artifact: true })
  browser = await chromium.launch()
})
after(async () => {
  await browser?.close()
  await dsh?.stop()
})

function gitInit(dir: string): void {
  const git = (...args: string[]): void => { execFileSync('git', ['-C', dir, ...args], { stdio: 'pipe', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } }) }
  git('init', '-q')
  writeFileSync(join(dir, 'README.md'), '# smoke\n')
  git('add', '-A')
  git('-c', 'user.name=smoke', '-c', 'user.email=smoke@example.invalid', 'commit', '-q', '-m', 'init')
  writeFileSync(join(dir, 'notes.md'), DRAFT)
}

async function pickClaude(page: Page): Promise<void> {
  await page.click('[data-mention-picker]')
  await page.locator(mentionDefaults('c:claude-code/')).first().waitFor({ timeout: 90_000 })
  const options = await mentionKeysOf(page, 'c:claude-code/')
  await page.click('[data-mention-picker]')
  const choice = ['haiku', 'sonnet'].map(m => options.find(o => o.includes(encodeURIComponent(m)))).find(o => o !== undefined) ?? options[0]!
  await mention(page, choice)
}

test('真实 Claude 成员：派工前后快照不动用户 .git；变更清单只含成员改动；声明的交付件生成带回执的 r1', { skip: SKIP }, async t => {
  const missing = await missingCli('claude-code')
  if (missing !== undefined) return t.skip(missing)
  const workspace = join((dsh as Dsh).root, 'workspace')
  mkdirSync(workspace, { recursive: true })
  gitInit(workspace)
  const gitBefore = fingerprint(join(workspace, '.git'))
  const page = await (browser as Browser).newPage({ viewport: { width: 1400, height: 900 } })
  await page.goto((dsh as Dsh).url)
  await page.click('[data-rail-item="task"]', { timeout: 30_000 })
  await newTask(page, 'F015 冒烟：交付件回执', await workspaceProjectId(page, workspace)) // F043：在夹具仓库里干活要挂项目
  await clearComposer(page)
  await pickClaude(page)
  await pickMode(page, 'implement')
  await page.fill('[data-orkest-composer-input]', [
    '请用文件写入工具在当前工作目录新建文件 docs/smoke-plan.md，内容只有一行：SMOKE-F015。',
    '然后调用 handoff 工具：action 用 next_member，mode 用 verify，combo_ref 任选清单里的一个，instruction 写「检视 docs/smoke-plan.md」，',
    'reason 写「完成」，并带上 outputs: [{ "path": "docs/smoke-plan.md", "title": "冒烟计划" }]。不要做别的事。',
  ].join(''))
  await page.click('[data-send]')
  const row = lastDispatch(page)
  const deadline = Date.now() + ANSWER_MS
  // 标准档下写文件可能出审批卡：逐张放行，直到回答落定。
  while (Date.now() < deadline && await row.locator('[data-answer]').count() === 0) {
    const card = page.locator('[data-approval-card][data-approval-status="pending"]').first()
    if (await card.count() > 0) {
      await openApprovalDetails(card)
      await card.locator('[data-approval-action="allow"]').click().catch(() => undefined)
    }
    await new Promise(r => setTimeout(r, 1_000))
  }
  await row.locator('[data-answer]').waitFor({ timeout: 5_000 })
  assert.ok(existsSync(join(workspace, 'docs', 'smoke-plan.md')), '成员确实写出了文件（否则后面的断言没有对象）')

  await page.locator('[data-tab="resources"]').click()
  const host = page.locator('[data-plugin-view="resources"][data-plugin-state="available"]')
  await host.waitFor({ timeout: 30_000 })
  const file = host.locator('[data-change-file="docs/smoke-plan.md"][data-change-status="added"]')
  const revision = host.locator('[data-revision]')
  for (let i = 0; i < 30 && (await file.count() === 0 || await revision.count() === 0); i++) {
    // 后快照与交付件结算在终态后进行：切 tab 重读。
    await page.locator('[data-tab="overview"]').click()
    await page.locator('[data-tab="resources"]').click()
    await new Promise(r => setTimeout(r, 1_000))
  }
  await file.waitFor({ timeout: 10_000 })
  assert.equal(await host.locator('[data-change-file="notes.md"]').count(), 0, '用户派工前的未提交改动不在变更清单里')
  await revision.first().waitFor({ timeout: 10_000 })
  const receiptText = await host.locator('[data-view-part="outputs"]').innerText()
  assert.match(receiptText, /smoke-plan\.md|冒烟计划/u, '产出区列出成员声明的交付件')
  await host.locator('[data-revision-toggle]').first().click()
  const origin = host.locator('[data-receipt-origin]').first()
  await origin.waitFor({ timeout: 10_000 })
  assert.equal(await origin.getAttribute('data-receipt-origin'), 'snapshot', '内容取自后快照（回执展开后可见）')

  assert.deepEqual(fingerprint(join(workspace, '.git')), gitBefore, '用户 .git 的文件集合与内容前后一致（不比 mtime）')
  assert.equal(readFileSync(join(workspace, 'notes.md'), 'utf8'), DRAFT, '用户的未提交文件不被 Orkest 改动')
  await page.close()
})
