/**
 * F004 T023 — 真实 CLI 冒烟（AC-005 / AC-006、SC-002）：真实 dsh + 真实 claude / codex + 真实浏览器，从界面走一次
 * 「实现（claude）→ 验证（codex）→ 返工（claude）」三段式。
 *
 * 判定只取可观测的事实（Core 在临时存储根里的持久记录 + 界面）：
 * - 验证段是新会话：验证派工与实现派工的 ExecutionRef 会话 id 不同；
 * - Core 下发给验证段的输入不含实现过程：验证派工 rendered 的来源里没有实现派工的触发消息、没有任何历史消息，
 *   只有被验证派工的回答（dsh 会话日志运行中未必落明文，不以它为判据）；
 * - 验证派工的「这次给了它什么」没有「历史」，独立性为「成立」（组合不同）；返工拿到了验证意见。
 * 花 CLI 额度（约 3 轮）：只在 `ORKEST_SMOKE=1` 时跑（ci:local 开启）。
 *
 * **局限（F004-CODE-014）**：本冒烟以 Core 自写的 context_refs / context_sources 判定「下发了什么」，证明的是装配与
 * 会话选择在真实 CLI 链路上成立；渲染层若把未列入 refs 的内容拼进 prompt，本冒烟看不出来。「执行器实际收到的输入里
 * 没有实现过程」由断言假执行器实收 prompt 的用例锁住：旅程 J1.2 / J5.1（tests/journeys/f004）与
 * packages/core-service/tests/context-render.test.ts。不读 CLI 的本地会话存档（~/.codex、~/.claude 的私有格式）。
 */
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright'
import type { Browser, Page } from 'playwright'

import { openMemberProcess, clearComposer, mention, mentionDefaults, mentionKeysOf, newTask, pickMode } from '../../e2e/support/orkest.ts'
import { e2eBuildMissing, startDsh } from '../../e2e/support/dsh.ts'
import type { Dsh } from '../../e2e/support/dsh.ts'
import { waitOrExplain } from './diagnostics.ts'
import { missingCli } from './cli-presence.ts'
import { realClaudeSkip } from '../../e2e/support/real-claude.ts'
import { SMOKE_DISABLED_REASON, SMOKE_ENABLED } from './f002-harness.ts'

const SKIP = realClaudeSkip('claude-code') ?? (!SMOKE_ENABLED ? SMOKE_DISABLED_REASON : e2eBuildMissing())
const ANSWER_MS = 240_000
const IMPL_MARKER = 'IMPL-MARKER-7f3a'
const VERIFY_MARKER = 'VERIFY-MARKER-2c9e'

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

async function pickCombo(page: Page, executorId: string, preferred: readonly string[]): Promise<string> {
  await page.click('[data-mention-picker]')
  await page.locator(mentionDefaults(`c:${executorId}/`)).first().waitFor({ timeout: 90_000 }).catch(() => undefined)
  const options = await mentionKeysOf(page, `c:${executorId}/`)
  await page.click('[data-mention-picker]')
  assert.ok(options.length > 0, `${executorId} 没有可 @ 的组合（离线或未报告模型）`)
  const choice = preferred.map(m => options.find(o => o.endsWith(`//${encodeURIComponent(m)}/`))).find(o => o !== undefined) ?? options[0] as string
  await mention(page, choice)
  return choice.slice(2)
}

async function sendAndSettle(page: Page, mode: string, body: string) {
  const row = page.locator(`[data-dispatch-row][data-dispatch-mode="${mode}"]`).last()
  await page.fill('[data-orkest-composer-input]', body)
  await page.click('[data-send]')
  await waitOrExplain(page, () => row.waitFor({ timeout: 10_000 }), `f004 等 ${mode} 派工行`)
  await waitOrExplain(page, () => row.locator('[data-answer]').waitFor({ timeout: ANSWER_MS }), `f004 等 ${mode} 回答`)
  return row
}

/** 临时存储根下的持久记录（storage-json per-record 文档：`{ version, record }`）。 */
function coreRecords(): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = []
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name)
      if (statSync(p).isDirectory()) { walk(p); continue }
      if (!name.endsWith('.json')) continue
      try {
        const raw = JSON.parse(readFileSync(p, 'utf8')) as Record<string, unknown>
        if (typeof raw.record === 'object' && raw.record !== null) out.push(raw.record as Record<string, unknown>)
      } catch { /* 非记录文件 */ }
    }
  }
  walk(join((dsh as Dsh).root, 'storages'))
  return out
}

type Rec = { dispatch_id?: string; execution_id?: string; mode?: string; instruction?: string; source_message_id?: string; executor_session_id?: string; context_sources?: string[]; context_refs?: { kind: string; id: string; role: string }[] }

test('实现（claude）→ 检视（codex）→ 不通过回到实现（claude）：检视段是新会话，Core 下发给它的输入不含实现过程；回到实现给原作者并带检视意见', { skip: SKIP }, async t => {
  const missing = await missingCli('claude-code', 'codex')
  if (missing !== undefined) return t.skip(missing)
  const page = await open()
  await newTask(page, 'T023 三段式：README 安装段')

  await pickMode(page, 'implement')
  const claudeRef = await pickCombo(page, 'claude-code', ['sonnet', 'haiku'])
  const impl = await sendAndSettle(page, 'implement', `只用文字回答、不要改任何文件：给出一行安装本项目依赖的命令。备注 ${IMPL_MARKER}：用 pnpm（回答里不要复述这条备注）。`)
  assert.equal(await impl.locator('[data-answer]').getAttribute('data-answer'), 'complete')

  // 实现者可能自发调用 handoff，推荐草稿会填进输入框；不清掉，新 @ 的检视成员会和草稿目标叠成并行组，推荐要等汇合才出。
  await clearComposer(page)
  await pickMode(page, 'verify')
  await pickCombo(page, 'codex', ['gpt-5.6-luna', 'gpt-5.5'])
  await page.locator('[data-dispatch-panel] [data-subject-select]').waitFor({ timeout: 30_000 })
  // F033（ADR-0013）：「返工」不再是可选行为——检视给出不通过（handoff next_member + 实现），确认后回到原作者。
  const verify = await sendAndSettle(page, 'verify', `只用文字回答、不要改任何文件：检查上面给出的安装命令是否可用，回答「通过」或「不通过：原因」。${VERIFY_MARKER} 回答之后无论结论如何，都调用 handoff 工具：action 为 next_member，combo_ref 为 ${claudeRef}，mode 为 implement，instruction 写「按检视意见改进安装命令，若已可用就说明无需修改」，reason 写「请原作者按检视意见修订」。`)
  assert.equal(await verify.locator('[data-answer]').getAttribute('data-answer'), 'complete')
  const verifyPanel = await openMemberProcess(verify)
  assert.equal(await verifyPanel.locator('[data-given-role="history"] [data-given-item]').count(), 0, '验证不给历史')
  assert.equal(await verifyPanel.locator('[data-independence]').getAttribute('data-independence'), 'independent')

  // 从 Core 的持久记录核对「下发了什么」与会话：验证派工的 rendered 来源里没有实现派工的触发消息，也没有任何历史消息；会话不同。
  const records = coreRecords() as Rec[]
  const implRec = records.find(r => r.mode === 'implement' && r.instruction?.includes(IMPL_MARKER) === true)
  const verifyRec = records.find(r => r.mode === 'verify' && r.instruction?.includes(VERIFY_MARKER) === true)
  if (implRec?.dispatch_id === undefined || verifyRec?.dispatch_id === undefined) throw new Error(`找不到派工记录（共 ${records.length} 条记录）`)
  const sessionOf = (d: string): string[] => records.filter(r => r.execution_id !== undefined && r.dispatch_id === d).flatMap(r => (r.executor_session_id === undefined ? [] : [r.executor_session_id]))
  t.diagnostic(`实现会话 ${sessionOf(implRec.dispatch_id).join(',')}；验证会话 ${sessionOf(verifyRec.dispatch_id).join(',')}`)
  assert.ok(sessionOf(verifyRec.dispatch_id).length > 0 && sessionOf(implRec.dispatch_id).length > 0, '两段都有执行记录')
  const implSessions = sessionOf(implRec.dispatch_id)
  assert.equal(sessionOf(verifyRec.dispatch_id).some(s => implSessions.includes(s)), false, '验证段是新会话')
  assert.equal((verifyRec.context_sources ?? []).includes(implRec.source_message_id ?? '-'), false, 'Core 下发给验证者的来源里没有实现派工的触发消息')
  assert.deepEqual((verifyRec.context_refs ?? []).filter(r => r.role === 'history'), [], '没有任何历史消息')
  const implId = implRec.dispatch_id
  assert.ok((verifyRec.context_refs ?? []).some(r => r.role === 'result' && r.id === implId), '只给了被验证派工的回答')

  // 检视的 handoff 落成推荐 → 输入框草稿；原样发出 = 确认，回到实现交给原作者（claude 默认成员），装配检视意见与上次结果。
  const rec = page.locator('[data-recommendation-row][data-state="pending"]')
  await waitOrExplain(page, () => rec.waitFor({ timeout: ANSWER_MS }), 'f004 等检视的推荐（codex 需调用 handoff）')
  const recId = await rec.getAttribute('data-recommendation-row')
  await page.locator(`[data-draft-note="${recId}"]`).waitFor({ timeout: 10_000 })
  await page.click('[data-send-key="send"]')
  const rework = page.locator(`[data-dispatch-row="${recId}"]`)
  await waitOrExplain(page, () => rework.locator('[data-answer]').waitFor({ timeout: ANSWER_MS }), 'f004 等回到实现的回答')
  assert.equal(await rework.getAttribute('data-dispatch-mode'), 'implement')
  assert.equal(await rework.locator('[data-answer]').getAttribute('data-answer'), 'complete')
  assert.doesNotMatch(await rework.locator('[data-member-name]').innerText(), /#/, '回到原作者（claude 默认成员，不是编号成员）')
  const reworkPanel = await openMemberProcess(rework)
  assert.equal(await reworkPanel.locator('[data-given-role="verdict"] [data-given-item]').count(), 1, '回到实现拿到了检视意见')
  await page.close()
})
