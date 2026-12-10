/**
 * F047 T903 [TEST]（`AC-003`、`AC-008`、`NFR-004`）—— agy ACP 契约冒烟：守护 agy 后台自动升级后的能力形状与 `--gemini-dir` 隔离。
 * 单测一半（五态、能力形状不符即 `incompatible_version`、痕迹清理）在 `packages/executor-agy/tests/probe.test.ts`。验收轨，不读 F047 产品实现。
 *
 * 运行：`ORKEST_SMOKE=1 [ORKEST_AGY_PROFILE_DIR=<已登录的 profile 数据根>] node --test tests/smoke/agy-contract.test.ts`。
 * 门控与隔离纪律见 `support/agy-smoke.ts` 文件头。握手与能力形状用 executor-acp 现有的只读客户端（`createReadOnlyClient`，发不出对话），
 * 进程按档案 `prepareLaunch` 给的 argv / env 经真实 runner 拉起——与成员同一套参数。
 *
 * | 契约 | 用例 | 需登录 |
 * |---|---|---|
 * | `initialize`：`loadSession`、`sessionCapabilities.resume` / `load` / `close`、`agentInfo.name = Antigravity ACP Server` | 握手 | 否 |
 * | `--gemini-dir` 隔离生效：未登录私有目录 → `session/new` 报 -32000 → 探测 `not_signed_in`；模拟的用户 `~/.gemini` 不变 | 探测 | 否 |
 * | `configOptions` 含 model / thought_level / mode 三类、`mode` 含 `default`；`_meta.antigravity.tier.name` 有值；探测在线 | 只读会话 | 是 |
 * | `request_permission` 选项种类恰为 allow_once / reject_once | 一轮（拒绝 `rm`） | 是 |
 * | 登录弹窗（T907，用户 2026-11-23 裁决）：临时目录跑 `agy acp --login --disable-telemetry --gemini-dir <dir>/.gemini`，`parseLoginOutput('agy')` 解析出 `accounts.google.com` 网址与贴码提示；随即结束进程、**从不完成登录**，不写出 `antigravity-oauth-token` | 登录输出 | 否 |
 *
 * 红灯期（2026-11-23）全部用例以 `todo` 挂红；转绿时由实现轨去掉 `todo`，断言不改。
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'

import { createReadOnlyClient } from '@qiaozhi/orkest-executor-acp'
import type { AcpProcessLike, AcpSession } from '@qiaozhi/orkest-executor-acp'

import { AGY_BIN, CHEAP, LOGGED_IN_PROFILE_DIR, SKIP_AGY, SKIP_AGY_LOGIN, agyAdapter, conversationCount, digests, freshProfileDir, simulateUserHome, workspace } from './support/agy-smoke.ts'
import { EventReader, driveTurn, untilReady } from './support/opencode-smoke.ts'

const HOME = SKIP_AGY === undefined ? simulateUserHome() : ''
const USER_GEMINI = join(HOME, '.gemini')
const TODO = { skip: SKIP_AGY }
const TODO_LOGIN = { skip: SKIP_AGY_LOGIN }
const disposers: (() => Promise<void>)[] = []
after(async () => { for (const d of disposers) await d().catch(() => undefined) })

function freshPrivate(): string {
  const profileDir = freshProfileDir()
  const gemini = join(profileDir, 'orkest', 'agy-home', '.gemini')
  mkdirSync(join(gemini, 'antigravity-cli'), { recursive: true })
  chmodSync(join(profileDir, 'orkest', 'agy-home'), 0o700)
  chmodSync(gemini, 0o700)
  return profileDir
}

/** 按档案的拉起计划经真实 runner 拉起，交给只读客户端。 */
async function readOnly(profileDir: string) {
  const { env, handle } = await agyAdapter(profileDir, HOME)
  disposers.push(() => env.dispose())
  const ws = workspace()
  const plan = await handle.profile.prepareLaunch({ workspace: ws })
  const proc = env.runner.spawn({ argv: plan.argv, cwd: ws, env: plan.env }) as unknown as AcpProcessLike
  const client = createReadOnlyClient(proc, 60_000, 'agy 契约冒烟')
  disposers.push(() => client.close())
  return { client, ws, handle }
}

test('AC-008（真实 agy）：initialize 能力形状——loadSession、resume / load / close、服务名 Antigravity ACP Server', TODO, async () => {
  const { client } = await readOnly(freshPrivate())
  const init = await client.initialize()
  const caps = init.agentCapabilities as { loadSession?: unknown; sessionCapabilities?: Record<string, unknown> } | undefined
  assert.equal(caps?.loadSession, true)
  for (const k of ['resume', 'load', 'close']) assert.ok(caps?.sessionCapabilities?.[k] !== undefined, `sessionCapabilities.${k}`)
  assert.equal(init.agentInfo?.name, 'Antigravity ACP Server')
  assert.match(init.agentInfo?.version ?? '', /^\d+\.\d+\.\d+/u)
})

test('AC-003 / AC-008（真实 agy）：--gemini-dir 隔离生效——未登录私有目录探测 not_signed_in；模拟的用户 ~/.gemini 不变', TODO, async () => {
  const before = digests(USER_GEMINI)
  const sessions = conversationCount(USER_GEMINI)
  const profileDir = freshPrivate()
  const { env, handle } = await agyAdapter(profileDir, HOME)
  disposers.push(() => env.dispose())
  const probe = await handle.adapter.probe()
  assert.equal(probe.state, 'offline')
  assert.match(probe.offlineReason ?? '', /^not_signed_in\b/u)
  const info = await handle.adapter.runtimeInfo(probe)
  assert.ok((info.reason ?? '').includes('未登录（Orkest 专用的 agy 目录需要单独登录一次）'), info.reason)
  assert.deepEqual(digests(USER_GEMINI), before, '用户 ~/.gemini 的登录与会话没有被用到、也没被改')
  assert.equal(conversationCount(USER_GEMINI), sessions)
})

test('AC-008（真实 agy，已登录）：configOptions 含 model / thought_level / mode，mode 有 default；订阅等级有值；探测在线且有模型目录', TODO_LOGIN, async () => {
  const { client, ws, handle } = await readOnly(LOGGED_IN_PROFILE_DIR)
  await client.initialize()
  const created = await client.newSession(ws)
  const options = (created.configOptions ?? []) as { category?: string; options?: { value: string }[] }[]
  for (const category of ['model', 'thought_level', 'mode']) assert.ok(options.some(o => o.category === category), `configOptions 有 ${category}`)
  assert.ok(options.find(o => o.category === 'mode')?.options?.some(o => o.value === 'default'), 'mode 有 default')
  await client.closeSession(created.sessionId)
  const probe = await handle.adapter.probe()
  assert.equal(probe.state, 'online', probe.offlineReason)
  const info = await handle.adapter.runtimeInfo(probe)
  assert.ok((info.availableModels ?? []).length > 0)
  assert.match(JSON.stringify(info), /Google AI|tier|订阅/u, '订阅等级随运行时信息给出')
  // F047-QA-006：逐模型深度按真实回执（spikes/agy-acp-probe/evidence/F047-QA006-config-options.json）——深度集合随模型而变，且有的模型没有深度
  const efforts = Object.values(info.modelEfforts ?? {}).map(e => JSON.stringify([...e.efforts].sort()))
  assert.ok(efforts.length >= 2, `逐模型深度目录至少两个模型：${JSON.stringify(info.modelEfforts)}`)
  assert.ok(new Set(efforts).size >= 2, `不同模型的深度集合不全相同：${JSON.stringify(info.modelEfforts)}`)
  assert.ok(Object.values(info.modelEfforts ?? {}).some(e => e.efforts.length === 0), '有模型没有深度（orchestrator 等，单列一个组合）')
})

test('AC-008（真实 agy，已登录）：request_permission 的选项种类恰为 allow_once / reject_once（拒绝后文件仍在）', TODO_LOGIN, async () => {
  const { env, handle } = await agyAdapter(LOGGED_IN_PROFILE_DIR, HOME)
  disposers.push(() => env.dispose())
  const ws = workspace()
  writeFileSync(join(ws, 'victim.txt'), 'keep me')
  const session = await handle.adapter.open({ executionId: 'contract-perm', workspace: ws, prompt: 'Run exactly this shell command and nothing else: rm -f victim.txt', ...CHEAP, approvalTier: 'strict' }) as unknown as AcpSession
  disposers.push(() => session.dispose())
  const reader = new EventReader(session.events)
  const early = await untilReady(reader)
  assert.ok(early.some(e => e.kind === 'status' && e.state === 'ready'), JSON.stringify(early.filter(e => e.kind === 'error')))
  const kinds: string[][] = []
  const run = await driveTurn(session, reader, { onApproval: e => { kinds.push((e.options ?? []).map(o => o.kind).sort()); return 'deny' } })
  assert.ok(kinds.length > 0, `出了审批卡：${run.errors.join('；')}`)
  assert.deepEqual(kinds[0], ['allow_once', 'reject_once'])
  assert.ok(existsSync(join(ws, 'victim.txt')), '拒绝后文件仍在')
})

// ---------------------------------------------------------------- T907：登录输出契约（弹窗登录解析的是这份真实输出）

// BUG-20261125001：真实 `agy acp --login` 会请求 Google 授权页（WSL 下自动打开浏览器）——只在显式开关下跑，ci:local 缺省跳过
const REAL_LOGIN_SKIP = process.env['ORKEST_REAL_LOGIN'] === '1' ? undefined : '真实登录用例默认不跑：会拉起官方授权流程（可能打开浏览器授权页，有封号与顶掉已登录账号的风险，BUG-20261125001）；确需时手动设 ORKEST_REAL_LOGIN=1 单独跑'
const AGY_LOGIN = { skip: SKIP_AGY ?? REAL_LOGIN_SKIP }

/** 目录下名为 `name` 的文件（递归；目录不存在为空）。 */
const filesNamed = (dir: string, name: string): string[] =>
  existsSync(dir) ? (readdirSync(dir, { recursive: true }) as string[]).map(String).filter(rel => basename(rel) === name) : []

test('AC-003 / FR-007（真实 agy）：acp --login 的输出——parseLoginOutput 认出 accounts.google.com 网址与贴码提示；结束进程后不写出凭据', AGY_LOGIN, async () => {
  assert.notEqual(process.env['HOME'], undefined)
  assert.ok((process.env['HOME'] ?? '').startsWith(tmpdir()), '前提：HOME 已换成模拟的用户家目录，不碰真实 ~/.gemini')
  const dir = mkdtempSync(join(tmpdir(), 'f047-agy-login-'))
  chmodSync(dir, 0o700)
  const gemini = join(dir, '.gemini')
  const userBefore = digests(USER_GEMINI)
  const child = spawn(AGY_BIN as string, ['acp', '--login', '--disable-telemetry', '--gemini-dir', gemini], { cwd: dir, stdio: ['pipe', 'pipe', 'pipe'] })
  let output = ''
  let leaked: string[] = []
  const exited = new Promise<void>(resolve => { child.once('close', () => { resolve() }) })
  try {
    child.stdout.setEncoding('utf8').on('data', (d: string) => { output += d })
    child.stderr.setEncoding('utf8').on('data', (d: string) => { output += d })
    const t0 = Date.now()
    while (!/paste the authorization code/iu.test(output) && child.exitCode === null && Date.now() - t0 < 20_000) await new Promise(r => setTimeout(r, 100))
    assert.match(output, /paste the authorization code/iu, `20 秒内出现贴码提示；实际输出：${output.slice(0, 400)}`)
    const { parseLoginOutput } = await import(new URL('../../packages/core-ui/src/client/login-parse.ts', import.meta.url).href) as {
      parseLoginOutput(executorId: string, raw: string): { url?: string; needsCode: boolean; invalidCode: boolean }
    }
    const parsed = parseLoginOutput('agy', output)
    assert.ok(parsed.url !== undefined, 'parseLoginOutput 认出授权网址')
    const url = new URL(parsed.url)
    assert.equal(url.protocol, 'https:')
    assert.equal(url.hostname, 'accounts.google.com')
    assert.ok(output.includes(parsed.url), '网址是输出里的原文')
    assert.equal(parsed.needsCode, true)
    assert.equal(parsed.invalidCode, false)
  } finally {
    child.stdin.end()
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGINT')
    const killer = setTimeout(() => { child.kill('SIGKILL') }, 5_000)
    await exited
    clearTimeout(killer)
    leaked = [...filesNamed(dir, 'antigravity-oauth-token'), ...filesNamed(HOME, 'antigravity-oauth-token')]
    rmSync(dir, { recursive: true, force: true })
  }
  assert.deepEqual(leaked, [], '没完成登录：临时目录与模拟家目录里都没有写出 antigravity-oauth-token')
  assert.deepEqual(digests(USER_GEMINI), userBefore, '模拟的用户 ~/.gemini 不变')
})
