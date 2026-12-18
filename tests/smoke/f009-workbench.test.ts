/**
 * F009 T031 / T032 — 真实 CLI 冒烟（AC-001 / AC-007）：真实 dsh + 真实 claude / codex + 真实浏览器。
 *
 * 1. T031：claude 实现一版并按指令调用 `handoff` 建议交给 codex 验证 → 推荐卡出现（成员建议形态）→ 原样确认 →
 *    卡片换成派工行、codex 交付并完成回答；
 * 2. T032：在 Orkest `main` 面板内 retain 真实 CLI 执行会话并经 `conversation.content` 渲染轨迹（ADR-0009 修订记录里
 *    「会话在 Orkest 面板内的绑定渲染未验证」的验证）：轨迹工具栏可见、有高度、副栏内没有第二个输入框。
 * 花 CLI 额度（约 3 轮）：只在 `ORKEST_SMOKE=1` 时跑（ci:local 开启）。模型没调 handoff 时明确报失败原因（退化行出现），不静默通过。
 */
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import type { Browser, Page } from 'playwright'

import { openApprovalDetails, mention, mentionDefaults, mentionKeysOf, newTask, pickMode } from '../../e2e/support/orkest.ts'
import { e2eBuildMissing, startDsh } from '../../e2e/support/dsh.ts'
import type { Dsh } from '../../e2e/support/dsh.ts'
import { waitOrExplain } from './diagnostics.ts'
import { missingCli } from './cli-presence.ts'
import { realClaudeSkip } from '../../e2e/support/real-claude.ts'
import { SMOKE_DISABLED_REASON, SMOKE_ENABLED } from './f002-harness.ts'

const SKIP = realClaudeSkip('claude-code') ?? (!SMOKE_ENABLED ? SMOKE_DISABLED_REASON : e2eBuildMissing())
const ANSWER_MS = 300_000
const SHOT = process.env.ORKEST_SMOKE_SHOT

let dsh: Dsh | undefined
let browser: Browser | undefined

before(async () => {
  if (SKIP !== undefined) return
  dsh = await startDsh({ executors: 'real' })
  browser = await chromium.launch()
})
after(async () => {
  await browser?.close()
  await dsh?.stop()
})

async function open(): Promise<Page> {
  const page = await (browser as Browser).newPage({ viewport: { width: 1500, height: 950 } })
  await page.goto((dsh as Dsh).url)
  await page.click('[data-rail-item="task"]', { timeout: 30_000 })
  await page.waitForFunction(() => document.querySelector('[data-core-state="connecting"]') === null, undefined, { timeout: 30_000 })
  return page
}

async function comboRefs(page: Page, executorId: string): Promise<string[]> {
  await page.click('[data-mention-picker]')
  await page.locator(mentionDefaults(`c:${executorId}/`)).first().waitFor({ timeout: 90_000 }).catch(() => undefined)
  const options = await mentionKeysOf(page, `c:${executorId}/`)
  await page.click('[data-mention-picker]')
  return options.map(o => o.slice(2))
}

function pick(refs: readonly string[], preferred: readonly string[]): string {
  return preferred.map(m => refs.find(r => r.endsWith(`//${encodeURIComponent(m)}/`) || r.includes(`/${encodeURIComponent(m)}/`))).find(r => r !== undefined) ?? refs[0] as string
}

test('T031：claude 调用 handoff 建议交给 codex 验证 → 推荐卡 → 原样确认 → codex 交付完成', { skip: SKIP }, async t => {
  const missing = await missingCli('claude-code', 'codex')
  if (missing !== undefined) return t.skip(missing)
  const page = await open()
  await newTask(page, 'F009 冒烟：推荐确认')
  const claudeRefs = await comboRefs(page, 'claude-code')
  const codexRefs = await comboRefs(page, 'codex')
  // 分开断言：两侧哪一侧没有组合要能一眼看出（codex 的模型目录与额度查询同一进程，T031 排查）。
  assert.ok(claudeRefs.length > 0, 'claude-code 没有可 @ 的组合（离线或未报告模型）')
  assert.ok(codexRefs.length > 0, 'codex 没有可 @ 的组合（离线或未报告模型）')
  const codexRef = pick(codexRefs, ['gpt-5.6-luna', 'gpt-5.5'])
  await pickMode(page, 'implement')
  await mention(page, `c:${pick(claudeRefs, ['haiku', 'sonnet'])}`)
  await page.fill('[data-orkest-composer-input]', `只用文字回答、不要改任何文件：给出一行安装本项目依赖的命令（用 pnpm）。回答完成后，调用 handoff 工具：action 为 next_member，combo_ref 为 ${codexRef}，mode 为 verify，instruction 写「检查这条安装命令是否可用」，reason 写「需要独立验证」。`)
  await page.click('[data-send]')
  // F033 T043：推荐卡改为推荐行 + 输入框草稿，原样发出草稿即确认。
  const card = page.locator('[data-recommendation-row][data-form="member"][data-state="pending"]')
  const fallback = page.locator('[data-attention-row="member_done_no_suggestion"]')
  // 模型偶尔先跑只读命令看工作区（指令写了「只用文字回答」也会，2026-10-06 haiku 连续两次 `ls`）：审批与本用例要验的
  // handoff → 推荐 → 确认链无关，等待期间出现待批准的审批卡就允许（命令都在临时工作区里），不让它把整轮挂到超时。
  const pending = page.locator('[data-approval-card][data-approval-status="pending"]').first()
  const approve = async () => {
    if (await pending.count() === 0) return
    await openApprovalDetails(pending)
    await pending.locator('[data-approval-action="allow"]').click().catch(() => undefined)
  }
  await waitOrExplain(page, async () => {
    const deadline = Date.now() + ANSWER_MS
    while (Date.now() < deadline) {
      if (await card.count() > 0 || await fallback.count() > 0) return
      await approve()
      await page.waitForTimeout(2000)
    }
    throw new Error(`${ANSWER_MS}ms 内没有出现推荐卡或退化行`)
  }, 'T031 等推荐卡或退化行')
  if (await card.count() === 0) assert.fail(`claude 没有调用 handoff（出现退化行：${await fallback.innerText()}）`)
  t.diagnostic(`推荐卡：${(await card.innerText()).replace(/\s+/g, ' ')}`)
  assert.match(await card.locator('[data-card-target]').innerText(), /Codex/)
  const id = await card.getAttribute('data-recommendation-row')
  await page.locator(`[data-draft-note="${id}"]`).waitFor({ timeout: 10_000 })
  await page.click('[data-send-key="send"]')
  const row = page.locator(`[data-dispatch-row="${id}"]`)
  await waitOrExplain(page, () => row.waitFor({ timeout: 30_000 }), 'T031 等确认后的派工行')
  // codex 检视「这条安装命令是否可用」时偶尔真去装依赖、再要求 `rm -rf` 清掉装出来的文件（2026-10-08 ci:local 连续两次）：
  // 同上，等待期间出现待批准的审批卡就允许（都在临时工作区里），不让它把整轮挂到超时。
  await waitOrExplain(page, async () => {
    const deadline = Date.now() + ANSWER_MS
    while (Date.now() < deadline) {
      if (await row.locator('[data-answer]').count() > 0) return
      await approve()
      await page.waitForTimeout(2000)
    }
    throw new Error(`${ANSWER_MS}ms 内 codex 没有回答`)
  }, 'T031 等 codex 回答')
  assert.equal(await row.locator('[data-answer]').getAttribute('data-answer'), 'complete')
  await page.close()
})

test('T032：Orkest 面板内渲染真实 CLI 会话的轨迹（conversation.content 固定 trajectory），副栏内没有第二个输入框', { skip: SKIP }, async t => {
  const missing = await missingCli('claude-code')
  if (missing !== undefined) return t.skip(missing)
  const page = await open()
  await newTask(page, 'F009 冒烟：轨迹')
  await mention(page, `c:${pick(await comboRefs(page, 'claude-code'), ['haiku', 'sonnet'])}`)
  await page.fill('[data-orkest-composer-input]', '只用文字回答、不要改任何文件：回复「OK」。')
  await page.click('[data-send]')
  await waitOrExplain(page, () => page.locator('[data-dispatch-row] [data-answer]').first().waitFor({ timeout: ANSWER_MS }), 'T032 等回答')
  const run = page.locator('[data-trajectory-panel] [data-trajectory-run]')
  await run.waitFor({ timeout: 20_000 })
  await run.locator('[data-conversation-content]').waitFor({ timeout: 30_000 })
  await run.locator('[role="toolbar"][aria-label="Trajectory toolbar"]').waitFor({ state: 'visible', timeout: 30_000 })
  const box = await run.locator('[data-conversation-content]').boundingBox()
  assert.ok(box !== null && box.height > 100, `轨迹视图要有可见高度，实际 ${box?.height}`)
  const seats = page.locator('[data-trajectory-panel] [data-composer-seat]')
  for (let i = 0; i < await seats.count(); i++) assert.equal(await seats.nth(i).isVisible(), false)
  assert.equal(await page.locator('[data-orkest-composer-input]:visible, [data-composer-input]:visible').count(), 1)
  t.diagnostic(`会话 ${await run.getAttribute('data-trajectory-run')}；轨迹高度 ${box?.height}`)
  if (SHOT !== undefined) await page.screenshot({ path: SHOT })
  await page.close()
})
