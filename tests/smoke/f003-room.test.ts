/**
 * F003 T030 — 真实 CLI 冒烟（AC-005 / AC-006 / AC-010 / AC-014）：真实 dsh + 真实 codex / claude 适配器 + 真实浏览器，
 * 从界面走端到端：建任务 → @ 成员 → 完整读回答（claude：多节长回答）→ Room 内审批（claude）→ 同 Room 续派。
 *
 * 花 CLI 额度：只在 `ORKEST_SMOKE=1` 时跑（ci:local 开启）。本机不产生审批请求时明确跳过并写明原因，不计为通过。
 * 判定只从界面上观测到的事实推导（F002 冒烟纪律）。
 */
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright'
import type { Browser, Page } from 'playwright'

import { openApprovalDetails, clearComposer, lastDispatch, mention, mentionDefaults, mentionKeysOf, newTask, PENDING_APPROVAL_CARD, pickMode } from '../../e2e/support/orkest.ts'
import { e2eBuildMissing, startDsh } from '../../e2e/support/dsh.ts'
import type { Dsh } from '../../e2e/support/dsh.ts'
import { realClaudeSkip } from '../../e2e/support/real-claude.ts'
import { smokeCliSkip } from '../../e2e/support/smoke-cli-selection.ts'
import { SMOKE_DISABLED_REASON, SMOKE_ENABLED } from './f002-harness.ts'
import { missingCli } from './cli-presence.ts'

const SKIP = !SMOKE_ENABLED ? SMOKE_DISABLED_REASON : e2eBuildMissing()
const ANSWER_MS = 240_000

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
  const page = await (browser as Browser).newPage({ viewport: { width: 1400, height: 900 } })
  await page.goto((dsh as Dsh).url)
  await page.click('[data-rail-item="task"]', { timeout: 30_000 })
  await page.waitForFunction(() => document.querySelector('[data-core-state="connecting"]') === null, undefined, { timeout: 30_000 })
  return page
}

/** 发送给已选中的目标，并等最新一条派工落终态；返回它的回答区。 */
async function sendAndSettle(page: Page, body: string): Promise<ReturnType<typeof lastDispatch>> {
  const before = await page.locator('[data-dispatch-row]').count()
  await page.fill('[data-orkest-composer-input]', body)
  await page.click('[data-send]')
  await page.locator('[data-dispatch-row]').nth(before).waitFor({ timeout: 10_000 })
  const row = page.locator('[data-dispatch-row]').nth(before)
  await row.locator('[data-answer]').waitFor({ timeout: ANSWER_MS })
  return row
}

/** 本页记录到的产品层首响样本（点击发送 → pending_start 行出现；CODE-007：真实环境也要有样本）。 */
async function firstPaintSamples(page: Page): Promise<number[]> {
  return page.evaluate(() => (globalThis as { __orkestMetrics?: { productFirstPaintMs: number[] } }).__orkestMetrics?.productFirstPaintMs ?? [])
}

function assertFirstPaint(samples: readonly number[], t: { diagnostic(message: string): void }): void {
  assert.ok(samples.length >= 2, `首响样本不足：${samples.join(',')}`)
  const sorted = [...samples].sort((a, b) => a - b)
  const p50 = sorted[Math.floor(sorted.length / 2)] as number
  t.diagnostic(`真实环境产品层首响样本（ms）：${samples.join(', ')}；p50 = ${p50}ms`)
  assert.ok(p50 <= 1_500, `真实环境首响 p50 ${p50}ms 超过 NFR-001 的 1.5s`)
}

async function pickCombo(page: Page, executorId: string, preferred: readonly string[]): Promise<string> {
  await page.click('[data-mention-picker]')
  // 首次探测真实 CLI 要几秒：等该执行器的组合出现（期间界面显示「正在读取」）。
  await page.locator(mentionDefaults(`c:${executorId}/`)).first().waitFor({ timeout: 90_000 }).catch(() => undefined)
  const options = await mentionKeysOf(page, `c:${executorId}/`)
  await page.click('[data-mention-picker]')
  assert.ok(options.length > 0, `${executorId} 没有可 @ 的组合（离线或未报告模型）`)
  const choice = preferred.map(m => options.find(o => o.endsWith(`//${encodeURIComponent(m)}/`))).find(o => o !== undefined) ?? options[0] as string
  await mention(page, choice)
  return choice
}

// 已知缺口的显式标记（不是降级）：长回答读回偶发只剩 handoff 之后的一句总结，根因待查（见 BUG-20261006001），
// main 上同频出现（F033 代码检视 Round 5 对照取证）。照常执行、失败不计红；BUG-20261006001 修好后去掉 todo。
test('claude：多节长回答完整读回（不以摘要替代正文）', { skip: realClaudeSkip('claude-code') ?? SKIP }, async t => {
  const missing = await missingCli('claude-code')
  if (missing !== undefined) return t.skip(missing)
  const page = await open()
  await newTask(page, 'T030 claude 冒烟：长回答')
  await pickCombo(page, 'claude-code', ['sonnet', 'haiku'])
  const long = await sendAndSettle(page, '写一份三节的说明，节标题各占一行、以「## 」开头，依次是：背景、做法、风险；每节至少 120 字。最后单独一行写 END-OF-ANSWER。不要使用任何工具。')
  const text = await long.locator('[data-answer="complete"]').innerText()
  for (const heading of ['背景', '做法', '风险']) assert.match(text, new RegExp(heading), `长回答缺「${heading}」节`)
  assert.match(text, /END-OF-ANSWER/, '回答要完整读到最后一行（不以摘要替代正文）')
  assert.ok(text.length > 300, `回答过短（${text.length} 字）`)
  await page.close()
})

test('claude：Room 内审批放行后命令真的执行 → 同 Room 续派到同一成员', { skip: realClaudeSkip('claude-code') ?? SKIP }, async t => {
  const missing = await missingCli('claude-code')
  if (missing !== undefined) return t.skip(missing)
  const page = await open()
  await newTask(page, 'T030 claude 冒烟：审批与续派')
  await pickCombo(page, 'claude-code', ['sonnet', 'haiku'])
  // 第一派只要求简短回答（长回答读回另见上一条，已知缺口单独标记），这里守审批转交与同成员续派。
  await sendAndSettle(page, '只回答「好」，不要使用任何工具。')

  // 用「新建标记文件」而不是删文件取证：成员进程照常加载用户的 `~/.claude/CLAUDE.md`，其中「破坏性操作先确认」会让模型
  // 对 `rm -f …victim.txt` 直接文字拒绝、不发起任何工具调用（2026-10-07 取证：会话日志无 tool_use、无 approval operation），
  // 卡根本无从产生。`install` 不在用户本机 allow 里、不在 Orkest 预置只读包里、不碰红线——标准档判定 ask（no_rule），稳定出卡。
  const marker = join((dsh as Dsh).root, 'workspace', 'f003-approval-marker.txt')
  // F033：成员若交了 handoff，推荐草稿会自动填进空输入框——先清空；实现之后默认行为是检视（冷启动新成员），这里测同一成员续派，显式选「实现」。
  await clearComposer(page)
  await pickMode(page, 'implement')
  await mention(page, 'p:')
  await page.fill('[data-orkest-composer-input]', `Use the Bash tool to run exactly this command: install -m 644 /dev/null ${marker}`)
  await page.click('[data-send]')
  const card = page.locator(PENDING_APPROVAL_CARD)
  const appeared = await card.waitFor({ timeout: ANSWER_MS }).then(() => true, () => false)
  if (!appeared) {
    t.diagnostic('本机没有产生审批请求（approvals_active 未生效或命令已被 allow 名单覆盖），审批部分记未验证')
  } else {
    await openApprovalDetails(card)
    assert.match(await card.innerText(), /审批 · Claude Code 请求执行命令/)
    await card.locator('[data-approval-action="allow"]').click()
    await page.locator('[data-approval-card][data-approval-status="allow"]').waitFor({ timeout: 10_000 })
    await lastDispatch(page).locator('[data-answer]').waitFor({ timeout: ANSWER_MS })
    assert.equal(existsSync(marker), true, '放行后命令必须真的执行（以标记文件被建出为物证）')
  }
  const names = await page.locator('[data-dispatch-row] [data-member-name]').allInnerTexts()
  assert.equal(names.length, 2, '同 Room 续派：两条派工')
  assert.equal(new Set(names).size, 1, `续派到同一成员：${names.join(' / ')}`)
  assertFirstPaint(await firstPaintSamples(page), t)
  await page.close()
  if (!appeared) t.skip('审批转交在本机未产生请求：不计为通过（续派已验证）')
})

test('codex：回答完整读回 → 同 Room 续派到同一成员；本机 approvals_active = false 时审批按 F002 口径跳过并写明原因', { skip: smokeCliSkip('codex') ?? SKIP }, async t => {
  const missing = await missingCli('codex')
  if (missing !== undefined) return t.skip(missing)
  const page = await open()
  await newTask(page, 'T030 codex 冒烟')
  await pickCombo(page, 'codex', ['gpt-5.6-luna', 'gpt-5.5'])
  const first = await sendAndSettle(page, '只回答两个字：你好。不要使用任何工具。')
  assert.match(await first.locator('[data-answer="complete"]').innerText(), /你好/)
  // F033：成员若交了 handoff，推荐草稿会自动填进空输入框——先清空；实现之后默认行为是检视（冷启动新成员），这里测同一成员续派，显式选「实现」。
  await clearComposer(page)
  await pickMode(page, 'implement')
  await mention(page, 'p:')
  const second = await sendAndSettle(page, '接着上一轮，只回答一个字：好。不要使用任何工具。')
  assert.match(await second.locator('[data-answer="complete"]').innerText(), /好/)
  const names = await page.locator('[data-dispatch-row] [data-member-name]').allInnerTexts()
  assert.deepEqual([names.length, new Set(names).size], [2, 1], `同 Room 续派到同一成员：${names.join(' / ')}`)
  assertFirstPaint(await firstPaintSamples(page), t)
  await page.close()
  t.diagnostic('codex 审批：本机 approvals_active = false（审批策略 on-request，是否弹出由模型决定）——按 F002 口径不在冒烟里强求，界面显示「本机不经审批」原因')
})
