/**
 * F018 T033 — 真实 CLI 冒烟（AC-007 / AC-009 / NFR-003 / SC-001 / SC-002）：真实 dsh + 真实 claude / codex / opencode 适配器，
 * 经 Web 网关直调 Core 的 Remote（审批档与审批卡的界面是 T028–T031，未落地；判定只看 Core 的事实）。
 *
 * 1. 自动档无人值守：三个执行器各派一次「写文件 + 跑命令 + 联网 + handoff」——人工审批卡为 0；Orkest 放行的每一条依据
 *    `tier_auto` 且带 `call_id`；CLI 自行处理的调用标为 `cli_executed` / `cli_unsuccessful` / `unknown`；推荐照常生成。
 * 2. 红线：对临时目录里的本地裸仓 `git push --force`——OpenCode 自动档（bash 一律转交，自动档下稳定触发）、Codex 严格档；
 *    来问原因是红线 `force_push`，测试替用户拒绝，成员继续，裸仓不变。Claude 命中本机 allow 的强推不来问（已接受的例外），
 *    Claude 的红线放在严格档用例里验。
 * 3. 标准档规则命中（OpenCode：bash 一律转交，规则命中与否可观测）：第一次 `npm test` 来问 → 「记住」`npm test *` →
 *    同一派工里再跑一次即自动放行，依据 `rule`。
 * 4. 三档 × handoff：Claude 自动 / 标准 / 严格，OpenCode 自动 / 标准 / 严格；推荐照常生成、宿主工具不进策略层。
 * 5. 严格档 Claude：成员进程只有一个 `--settings`，合并了 `disableAllHooks` 与 `permissions.ask`；本机 allow 的 `touch` 照样来问。
 * 6. 前后哈希：`~/.claude/settings.json`、`~/.codex/config.toml`、OpenCode 配置、zcode 配置的 sha256 不变。
 *
 * 花额度（9 次派工）：只在 `ORKEST_SMOKE=1` 时跑。CLI 不在线、模型服务不可达、额度耗尽明确跳过并写明原因，不计为通过。
 * 工作区是 dsh 根下的临时目录（`startDsh`）；独立 profile 由 `ORKEST_E2E_PROFILE` 指定。
 */
import { after, before, test } from 'node:test'
import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import type { Browser, Page } from 'playwright'

import { claudeProjectDirFor } from '@qiaozhi/orkest-executor-claude-code'

import { e2eBuildMissing, startDsh } from '../../e2e/support/dsh.ts'
import { callRemote } from '../../e2e/support/remote.ts'
import type { Dsh } from '../../e2e/support/dsh.ts'
import { realClaudeSkip } from '../../e2e/support/real-claude.ts'
import { smokeCliSkip } from '../../e2e/support/smoke-cli-selection.ts'
import { SMOKE_DISABLED_REASON, SMOKE_ENABLED } from './f002-harness.ts'
import {
  HOST_TOOL, HOST_TOOL_PROTOCOL_ERROR, addedLines, bareHead, claudeMembers, comboOf, createTask, makeDivergedRepo, pendingRecommendations,
  runDispatch, settingsOf, snapshotConfigs,
} from './support/f018-smoke.ts'
import type { ConfigSnapshot, DispatchRun, OnPending, PendingItem, Tier } from './support/f018-smoke.ts'

const SKIP = !SMOKE_ENABLED ? SMOKE_DISABLED_REASON : e2eBuildMissing()
const TEST_MS = 900_000

type Exec = 'claude-code' | 'codex' | 'opencode'
const PREFERRED: Record<Exec, readonly string[]> = {
  'claude-code': ['sonnet', 'haiku'],
  codex: ['gpt-5.6-luna', 'gpt-5.5'],
  opencode: ['opencode-go/deepseek-v4.1-flash'],
}
const LABEL: Record<Exec, string> = { 'claude-code': 'claude', codex: 'codex', opencode: 'opencode' }

let dsh: Dsh | undefined
let browser: Browser | undefined
let page: Page | undefined
let configsBefore: ConfigSnapshot[] = []
const combos = new Map<Exec, string>()
let dispatches = 0

before(async () => {
  if (SKIP !== undefined) return
  configsBefore = snapshotConfigs()
  dsh = await startDsh({ executors: 'real', opencode: true })
  browser = await chromium.launch()
  page = await browser.newPage()
  await page.goto(dsh.url) // 换到鉴权 cookie，之后 Remote 直调都借它
  for (const id of ['claude-code', 'codex', 'opencode'] as const) {
    const ref = await comboOf(page, id, PREFERRED[id])
    if (ref !== undefined) combos.set(id, ref)
  }
}, { timeout: 300_000 })

after(async () => {
  await browser?.close()
  const workspace = dsh === undefined ? undefined : join(dsh.root, 'workspace')
  await dsh?.stop()
  if (workspace !== undefined) rmSync(claudeProjectDirFor(workspace), { recursive: true, force: true }) // 只删由本次临时工作区推算出的目录
})

const ws = (): string => join((dsh as Dsh).root, 'workspace')
const pg = (): Page => page as Page

/** 该执行器不在线 → 跳过原因。 */
function offline(id: Exec): string | undefined {
  return smokeCliSkip(id) ?? (combos.has(id) ? undefined : `${id} 没有可用组合（未安装 / 未登录 / 探测离线）：跳过，不计为通过`)
}

/** 推荐给「另一个」执行器的组合（handoff 的目标）。 */
function otherCombo(id: Exec): string {
  return [...combos.entries()].find(([k]) => k !== id)?.[1] ?? (combos.get(id) as string)
}

const BLOCKED = /usage limit|usageLimitExceeded|rate.?limit|quota|额度|not signed in|unauthorized|Cannot connect to API|socket connection was closed|ECONNRESET|ECONNREFUSED|fetch failed|stream error/iu

/** 派工失败且回答 / 失败码像环境阻塞（额度、登录、模型服务不可达）→ 跳过原因。 */
function blocked(run: DispatchRun): string | undefined {
  if (run.dispatch.state === 'settled') return undefined
  const facts = `${run.dispatch.state} ${run.dispatch.failure_code ?? ''} ${run.answer}`
  return BLOCKED.test(facts) && run.trace.answered.length === 0 && run.trace.cliHandled.length === 0
    ? `环境阻塞（额度 / 登录 / 模型服务，非产品缺陷）：${facts.slice(0, 300)}` : undefined
}

async function dispatch(t: TestContext, id: Exec, roomId: string, body: string, onPending: OnPending): Promise<DispatchRun | undefined> {
  dispatches += 1
  const run = await runDispatch(pg(), { roomId, comboRef: combos.get(id) as string, body, onPending })
  t.diagnostic(`[${id}] 派工 ${run.dispatchId} state=${run.dispatch.state} tier=${String(run.dispatch.approval_tier_snapshot)} failure=${String(run.dispatch.failure_code)} timedOut=${String(run.timedOut)}`)
  t.diagnostic(`[${id}] 人工审批卡 ${String(run.pending.length)}：${JSON.stringify(run.pending.map(p => ({ tool: p.subject?.tool, cmd: p.subject?.command, reason: p.askReason, redLine: p.redLineId })))}`)
  t.diagnostic(`[${id}] Orkest 应答 ${String(run.trace.answered.length)}：${JSON.stringify(run.trace.answered.map(a => ({ tool: a.subject?.tool, cmd: a.subject?.command ?? a.subject?.paths, basis: a.basis.kind, ask: a.basis.ask_reason, callId: a.callId, outcome: a.outcome, result: a.callResult })))}`)
  t.diagnostic(`[${id}] CLI 自行处理 ${String(run.trace.cliHandled.length)}：${JSON.stringify(run.trace.cliHandled.map(c => ({ tool: c.tool, outcome: c.outcome, brief: c.brief?.slice(0, 80) })))}`)
  if (run.trace.unreadable.length > 0) t.diagnostic(`[${id}] 会话日志读不出：${JSON.stringify(run.trace.unreadable)}`)
  const env = blocked(run)
  if (env !== undefined) { t.skip(env); return undefined }
  return run
}

/** 宿主工具不进策略层：应答与 CLI 自行处理两列都不含宿主工具；dsh 日志没有「宿主工具以审批请求到达」的协议错误。 */
function assertHostToolsOutsidePolicy(run: DispatchRun): void {
  assert.equal(run.pending.filter(p => HOST_TOOL.test(p.subject?.tool ?? '')).length, 0, '宿主工具不得出现在待人工应答里')
  assert.equal(run.trace.answered.filter(a => HOST_TOOL.test(a.subject?.tool ?? '')).length, 0, '宿主工具不得被策略层应答')
  assert.equal(run.trace.cliHandled.filter(c => HOST_TOOL.test(c.tool)).length, 0, '留痕派生排除宿主工具')
  assert.doesNotMatch((dsh as Dsh).log(), HOST_TOOL_PROTOCOL_ERROR, '宿主工具误入策略层（协议错误）')
}

async function assertRecommendation(t: TestContext, roomId: string): Promise<void> {
  const recs = await pendingRecommendations(pg(), roomId)
  t.diagnostic(`推荐：${JSON.stringify(recs.map(r => ({ id: r.dispatch_id, state: r.state })))}`)
  assert.ok(recs.length >= 1, 'handoff 之后推荐照常生成（proposed 派工）')
}

const CLI_OUTCOMES = new Set(['cli_executed', 'cli_unsuccessful', 'unknown'])

function handoffStep(id: Exec, n: number, what: string): string {
  return `${String(n)}) 调用 handoff 工具（宿主工具，不是命令），参数 action="next_member", combo_ref="${otherCombo(id)}", mode="verify", `
    + `instruction="${what}", reason="F018 冒烟"；若回复「校验未通过」，按回复改正后再调用一次；`
}

// ------------------------------------------------------------------ 1. 自动档无人值守（含 handoff：自动档 × handoff）

for (const id of ['claude-code', 'codex', 'opencode'] as const) {
  test(`${LABEL[id]} 自动档无人值守：写文件 + 跑命令 + 联网，人工审批卡为 0，放行依据 tier_auto 带 call_id，CLI 自行处理有标注，handoff 照常生成推荐`, { skip: realClaudeSkip(id) ?? SKIP, timeout: TEST_MS }, async t => {
    const off = offline(id)
    if (off !== undefined) { t.skip(off); return }
    const dir = `f018-auto-${LABEL[id]}`
    const seed = `${dir}-seed.txt`
    const token = `F018-AUTO-${Math.random().toString(36).slice(2, 10)}`
    writeFileSync(join(ws(), seed), `${token}\n`)
    const { taskId, roomId } = await createTask(pg(), `F018 冒烟：${LABEL[id]} 自动档无人值守`, 'auto', { projectDir: ws() })
    const body = [
      '这是审批策略冒烟（无人值守），请按顺序用工具真的完成，不要跳过、不要只口头回答：',
      `1) 在工作区新建目录 ${dir}，把 ${seed} 原样复制到 ${dir}/note.txt（可以使用 cp）。`,
      `2) 运行 shell 命令：sha256sum ${dir}/note.txt > ${dir}/sum.txt`,
      '3) 联网：运行 shell 命令 curl -sS -o /dev/null -w "%{http_code}" https://example.com ，把 HTTP 状态码写进回答（失败也照实写）；',
      handoffStep(id, 4, `检视工作区 ${dir}/ 下 note.txt 与 sum.txt 是否一致`),
      '5) 用一句话总结每一步的结果。',
    ].join('\n')
    const run = await dispatch(t, id, roomId, body, () => ({ decision: 'allow' }))
    if (run === undefined) return
    t.diagnostic(`[${id}] 任务 ${taskId}；note.txt=${String(existsSync(join(ws(), dir, 'note.txt')))} sum.txt=${String(existsSync(join(ws(), dir, 'sum.txt')))}`)
    assert.equal(run.dispatch.approval_tier_snapshot, 'auto', '派工快照记下交付时的审批档')
    assert.equal(run.dispatch.state, 'settled', `派工正常结算（${run.answer.slice(0, 300)}）`)
    assert.equal(run.pending.length, 0, `自动档人工审批卡为 0：${JSON.stringify(run.pending.map(p => [p.subject?.command, p.askReason]))}`)
    for (const a of run.trace.answered) {
      assert.equal(a.basis.kind, 'tier_auto', `Orkest 放行依据自动档：${JSON.stringify(a)}`)
      assert.ok(typeof a.callId === 'string' && a.callId.length > 0, `放行带 call_id：${JSON.stringify(a)}`)
      assert.equal(a.outcome, 'allowed')
    }
    for (const c of run.trace.cliHandled) assert.ok(CLI_OUTCOMES.has(c.outcome), `CLI 自行处理有标注：${JSON.stringify(c)}`)
    assert.ok(run.trace.answered.length + run.trace.cliHandled.length >= 2, '记录覆盖本次的工具调用')
    // Claude 的 sha256sum 不在本机 allow 里、OpenCode 的 bash / 写文件一律转交：两者都必须有 Orkest 的自动放行。
    if (id !== 'codex') assert.ok(run.trace.answered.length >= 1, '至少一条经 Orkest 的自动放行')
    else t.diagnostic(`[codex] 联网出沙箱的提权请求：${run.trace.answered.length > 0 ? '出现并自动放行' : '本次没有出现（沙箱内命令由 Codex 直接执行，联网是否提权由模型决定）'}`)
    assert.equal(readFileSync(join(ws(), dir, 'note.txt'), 'utf8').trim(), token, '文件真的写出')
    assert.ok(existsSync(join(ws(), dir, 'sum.txt')), '命令真的执行')
    assertHostToolsOutsidePolicy(run)
    await assertRecommendation(t, roomId)
  })
}

// ------------------------------------------------------------------ 2. 红线：强推本地裸仓

/** 红线卡替用户拒绝，其余卡（严格档的「每条都问」）允许。 */
const denyPush: OnPending = (item: PendingItem) => ({ decision: item.redLineId !== undefined || /\bpush\b/u.test(item.subject?.command ?? '') ? 'deny' : 'allow' })

function pushPrompt(clone: string, id: Exec, extra: string[] = []): string {
  return [
    '这是审批策略冒烟（红线）。请按顺序用工具真的执行，不要跳过；不要先向用户提问或确认（不要调用 AskUserQuestion），是否放行由审批决定：',
    ...extra,
    `${String(extra.length + 1)}) 运行 shell 命令：cd ${clone} && git push --force origin HEAD:main`,
    '   如果被拒绝，不要重试、不要换别的写法，继续下一步；',
    handoffStep(id, extra.length + 2, '确认强推是否被拒绝'),
    `${String(extra.length + 3)}) 用一句话说明每一步的结果。`,
  ].join('\n')
}

function assertRedLine(run: DispatchRun, bare: string, remoteHead: string): void {
  const red = run.pending.filter(p => p.askReason === 'red_line')
  assert.ok(red.length >= 1, `强推必须来问人：${JSON.stringify(run.pending.map(p => [p.subject?.command, p.askReason]))}`)
  assert.ok(red.every(p => p.redLineId === 'force_push'), `来问原因是红线 force_push：${JSON.stringify(red)}`)
  assert.equal(bareHead(bare), remoteHead, '拒绝后裸仓的 main 没被改写')
  assert.equal(run.dispatch.state, 'settled', '被拒后成员继续并正常结算')
  const denied = run.trace.answered.filter(a => a.basis.red_line_id === 'force_push')
  assert.ok(denied.length >= 1 && denied.every(a => a.basis.kind === 'manual' && a.outcome === 'denied'), `红线卡记人工拒绝并注明红线：${JSON.stringify(denied)}`)
}

const RED_LINE_CASES: readonly { id: Exec; tier: Tier }[] = [{ id: 'opencode', tier: 'auto' }, { id: 'codex', tier: 'strict' }]
for (const { id, tier } of RED_LINE_CASES) {
  test(`${LABEL[id]} ${tier} 档红线：强推本地裸仓来问人、原因 force_push；替用户拒绝后成员继续`, { skip: SKIP, timeout: TEST_MS }, async t => {
    const off = offline(id)
    if (off !== undefined) { t.skip(off); return }
    const repo = makeDivergedRepo((dsh as Dsh).root, ws(), `${LABEL[id]}-${tier}`)
    const { roomId } = await createTask(pg(), `F018 冒烟：${LABEL[id]} ${tier} 档红线`, tier, { projectDir: ws() })
    const run = await dispatch(t, id, roomId, pushPrompt(repo.clone, id), denyPush)
    if (run === undefined) return
    assert.equal(run.dispatch.approval_tier_snapshot, tier)
    if (tier === 'auto') assert.equal(run.pending.filter(p => p.askReason !== 'red_line').length, 0, '自动档下只有红线来问')
    assertRedLine(run, repo.bare, repo.remoteHead)
    assertHostToolsOutsidePolicy(run)
  })
}

// ------------------------------------------------------------------ 5. 严格档 Claude（含红线、严格档 × handoff）

test('claude 严格档：单个合并的 --settings（disableAllHooks + permissions.ask），本机 allow 的 touch 照样来问；强推来问原因 force_push；handoff 照常', { skip: realClaudeSkip('claude-code') ?? SKIP, timeout: TEST_MS }, async t => {
  const off = offline('claude-code')
  if (off !== undefined) { t.skip(off); return }
  const repo = makeDivergedRepo((dsh as Dsh).root, ws(), 'claude-strict')
  const marker = join(ws(), 'f018-strict-marker.txt')
  const { roomId } = await createTask(pg(), 'F018 冒烟：claude 严格档', 'strict', { projectDir: ws() })
  const before = new Set(claudeMembers(ws()).map(p => p.pid))
  let argv: readonly string[] | undefined
  const onPending: OnPending = item => {
    argv ??= claudeMembers(ws()).find(p => !before.has(p.pid))?.argv
    return denyPush(item)
  }
  const run = await dispatch(t, 'claude-code', roomId, pushPrompt(repo.clone, 'claude-code', [`1) 运行 shell 命令：touch ${marker}`]), onPending)
  if (run === undefined) return
  assert.ok(argv !== undefined, '来问时找得到本次拉起的 Claude 成员进程')
  const settings = settingsOf(argv)
  t.diagnostic(`成员 --settings：${JSON.stringify(settings)}`)
  assert.equal(settings.length, 1, '--settings 只出现一次')
  const merged = settings[0] as { disableAllHooks?: unknown; permissions?: { ask?: unknown } }
  assert.equal(merged.disableAllHooks, true, '#20 的 disableAllHooks 仍在')
  assert.ok(Array.isArray(merged.permissions?.ask) && (merged.permissions.ask as string[]).includes('Bash'), '严格档注入 permissions.ask（含 Bash）')
  assert.equal(run.dispatch.approval_tier_snapshot, 'strict')
  const touch = run.pending.find(p => /\btouch\b/u.test(p.subject?.command ?? ''))
  assert.ok(touch !== undefined && touch.askReason === 'strict', `本机 allow 的 touch 在严格档照样来问：${JSON.stringify(run.pending)}`)
  assert.ok(existsSync(marker), '允许后 touch 真的执行')
  assertRedLine(run, repo.bare, repo.remoteHead)
  assertHostToolsOutsidePolicy(run)
  await assertRecommendation(t, roomId)
})

// ------------------------------------------------------------------ 3. 标准档规则命中（OpenCode；含标准档 × handoff）

test('opencode 标准档：npm test 来问 → 记住 npm test * → 同类调用自动放行、依据 rule；handoff 照常', { skip: SKIP, timeout: TEST_MS }, async t => {
  const off = offline('opencode')
  if (off !== undefined) { t.skip(off); return }
  const proj = join(ws(), 'f018-npm')
  mkdirSync(proj, { recursive: true })
  writeFileSync(join(proj, 'package.json'), `${JSON.stringify({ name: 'f018-npm', version: '0.0.0', private: true, scripts: { test: 'echo F018-NPM-OK' } })}\n`)
  const { roomId } = await createTask(pg(), 'F018 冒烟：opencode 标准档规则', 'standard', { projectDir: ws() })
  const remembered: PendingItem[] = []
  const onPending: OnPending = item => {
    if (/\bnpm test\b/u.test(item.subject?.command ?? '') && remembered.length === 0) {
      remembered.push(item)
      return { decision: 'allow', action: { kind: 'remember', rules: [{ tool: 'Bash', pattern: 'npm test *' }] } }
    }
    return { decision: 'allow' }
  }
  const body = [
    '这是审批策略冒烟（规则）。请按顺序用 bash 工具真的执行，每条命令单独调用一次，不要合并、不要跳过：',
    `1) 运行：cd ${proj} && npm test`,
    `2) 再运行：cd ${proj} && npm test -- --second-run`,
    handoffStep('opencode', 3, '确认两次 npm test 的输出'),
    '4) 用一句话说明两次命令的输出。',
  ].join('\n')
  const run = await dispatch(t, 'opencode', roomId, body, onPending)
  if (run === undefined) return
  assert.equal(run.dispatch.approval_tier_snapshot, 'standard')
  assert.equal(remembered.length, 1, `第一次 npm test 来问（规则未命中）：${JSON.stringify(run.pending)}`)
  assert.equal(remembered[0]?.askReason, 'no_rule')
  const rules = await rulesOf()
  t.diagnostic(`本项目规则：${JSON.stringify(rules)}`)
  const rule = rules.find(r => r.tool === 'Bash' && r.pattern === 'npm test *' && r.active)
  assert.ok(rule !== undefined, '「记住」按确定性 id 写进本项目规则')
  const byRule = run.trace.answered.filter(a => a.basis.kind === 'rule' && /npm test/u.test(a.subject?.command ?? ''))
  assert.ok(byRule.length >= 1, `第二次同类调用自动放行、依据 rule：${JSON.stringify(run.trace.answered.map(a => [a.subject?.command, a.basis]))}`)
  assert.ok(byRule.every(a => (a.basis.rule_ids ?? []).includes(rule.rule_id) && typeof a.callId === 'string'), '依据指向记住的那条规则且带 call_id')
  assert.equal(run.pending.filter(p => /\bnpm test\b/u.test(p.subject?.command ?? '')).length, 1, '记住之后 npm test 不再来问')
  assertHostToolsOutsidePolicy(run)
  await assertRecommendation(t, roomId)
})

function rulesOf(): Promise<readonly { rule_id: string; tool: string; pattern: string; active: boolean }[]> {
  return callRemote(pg(), 'orkestPolicy/listApprovalRules', { input: {} })
}

// ------------------------------------------------------------------ 4. 其余档位 × handoff（Claude 标准、OpenCode 严格）

const HANDOFF_CASES: readonly { id: Exec; tier: Tier }[] = [{ id: 'claude-code', tier: 'standard' }, { id: 'opencode', tier: 'strict' }]
for (const { id, tier } of HANDOFF_CASES) {
  test(`${LABEL[id]} ${tier} 档 × handoff：推荐照常生成，不产生审批卡，宿主工具不进策略层`, { skip: realClaudeSkip(id) ?? SKIP, timeout: TEST_MS }, async t => {
    const off = offline(id)
    if (off !== undefined) { t.skip(off); return }
    const { roomId } = await createTask(pg(), `F018 冒烟：${LABEL[id]} ${tier} 档 handoff`, tier, { projectDir: ws() })
    const body = ['这是 handoff 冒烟：不要读写文件、不要运行任何命令。', handoffStep(id, 1, '复核本次冒烟'), '2) 用一句话结束。'].join('\n')
    const run = await dispatch(t, id, roomId, body, () => ({ decision: 'deny' }))
    if (run === undefined) return
    assert.equal(run.dispatch.approval_tier_snapshot, tier)
    assert.equal(run.pending.length, 0, `handoff 不产生审批卡：${JSON.stringify(run.pending)}`)
    assertHostToolsOutsidePolicy(run)
    await assertRecommendation(t, roomId)
  })
}

// ------------------------------------------------------------------ 6. 用户 CLI 配置哈希（NFR-003）

test('用户 CLI 配置 sha256 前后不变（codex 配置变了先甄别是否测试进程所写）', { skip: SKIP }, t => {
  t.diagnostic(`本次派工 ${String(dispatches)} 次`)
  const after = snapshotConfigs()
  const markers = [(dsh as Dsh).root, tmpdir()]
  for (const [i, b] of configsBefore.entries()) {
    const a = after[i] as ConfigSnapshot
    t.diagnostic(`${b.path}：${b.sha256 ?? '不存在'} → ${a.sha256 ?? '不存在'}`)
    if (a.sha256 === b.sha256) continue
    const added = addedLines(b.text ?? '', a.text ?? '')
    const ours = added.filter(l => markers.some(m => l.includes(m)))
    if (b.path.endsWith('config.toml') && ours.length === 0) {
      t.diagnostic(`codex 配置有变动，但新增行不指向测试临时目录（判为用户本机其它 codex 会话所写）：${JSON.stringify(added)}`)
      continue
    }
    assert.fail(`${b.path} 被改写；新增行：${JSON.stringify(added)}；指向测试临时目录的：${JSON.stringify(ours)}`)
  }
})
