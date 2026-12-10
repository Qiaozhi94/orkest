/**
 * F047 T902 [TEST]（`AC-002`、`FR-002`、`NFR-001`、`NFR-003`、`NFR-005`；design §7 隔离机制表 a–h）—— agy 成员隔离的真实 CLI 冒烟。
 * 单测一半（布局、内容核验、参数与环境、结构断言）在 `packages/executor-agy/tests/private-dir.test.ts`。验收轨，不读 F047 产品实现。
 *
 * 运行：`ORKEST_SMOKE=1 [ORKEST_AGY_PROFILE_DIR=<已登录的 profile 数据根>] node --test tests/smoke/agy-isolation.test.ts`。
 * 门控与隔离纪律见 `support/agy-smoke.ts` 文件头（模拟用户家目录，不碰真实 `~/.gemini`；不需登录的用例用临时 profile 目录）。
 *
 * | 机制表项 | 本文件的用例 | 需登录 |
 * |---|---|---|
 * | (g) 私有目录内容被改即拒绝拉起 | 植入技能 / hooks / MCP 配置、改 settings.json（加 allow 规则）→ 拒绝并写明哪一项，没有 agy 进程 | 否 |
 * | 私有目录不可用 | 拿不到 profile 目录 → 拒绝，不退回 `~/.gemini` | 否 |
 * | (a)(d) 不写用户目录 | 未登录探测前后模拟 `~/.gemini` 的 sha256 与会话库数不变 | 否 |
 * | (b)(c) 不加载用户技能 / GEMINI.md / MCP | 问暗号：回答没有暗号；事件里没有暗号技能名与假 MCP 名 | 是 |
 * | (e) 调用方环境顶不掉 | 成员运行中读 `/proc/<pid>/cmdline` 与 environ：`--gemini-dir` 恰为私有目录、HOME 是（模拟的）用户家目录 | 是 |
 * | (a)(d) 成员会话不进用户历史 | 一轮前后模拟 `~/.gemini` 的 sha256 与 conversations 文件数不变 | 是 |
 * | (f) 凭据不复制 | 结构断言在单测；本文件核对私有目录之外没有新出现的 `antigravity-oauth-token` | 是 |
 * | (h) 子代理与定时任务 | 在 `tests/smoke/agy.test.ts` | 是 |
 *
 * 红灯期（2026-11-23）全部用例以 `todo` 挂红；转绿时由实现轨去掉 `todo`，断言不改。
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { AcpSession } from '@qiaozhi/orkest-executor-acp'

import { CHEAP, CODEWORD, LOGGED_IN_PROFILE_DIR, SKILL_NAME, SKIP_AGY, SKIP_AGY_LOGIN, agyAdapter, conversationCount, digests, findAgy, freshProfileDir, simulateUserHome, workspace } from './support/agy-smoke.ts'
import { EventReader, driveTurn, untilReady } from './support/opencode-smoke.ts'

const HOME = SKIP_AGY === undefined ? simulateUserHome() : ''
const USER_GEMINI = join(HOME, '.gemini')
const TODO = { skip: SKIP_AGY }
const TODO_LOGIN = { skip: SKIP_AGY_LOGIN }
const disposers: (() => Promise<void>)[] = []
after(async () => { for (const d of disposers) await d().catch(() => undefined) })

/** 建一个未登录但布局正确的私有目录（0700），返回 profile 数据根与 .gemini。 */
function freshPrivate(): { profileDir: string; gemini: string } {
  const profileDir = freshProfileDir()
  const gemini = join(profileDir, 'orkest', 'agy-home', '.gemini')
  mkdirSync(join(gemini, 'antigravity-cli'), { recursive: true })
  chmodSync(join(profileDir, 'orkest', 'agy-home'), 0o700)
  chmodSync(gemini, 0o700)
  return { profileDir, gemini }
}

/** 开一个成员会话并等到就绪或出错；返回会话、事件读取器与就绪前的事件。 */
async function openMember(profileDir: string | undefined, extra: { env?: Record<string, string> } = {}) {
  const { env, handle } = await agyAdapter(profileDir, HOME)
  disposers.push(() => env.dispose())
  const ws = workspace()
  const session = await handle.adapter.open({ executionId: `iso-${String(Date.now())}`, workspace: ws, prompt: '', ...CHEAP, ...(extra.env === undefined ? {} : { env: extra.env }) }) as unknown as AcpSession
  disposers.push(() => session.dispose())
  const reader = new EventReader(session.events)
  return { session, reader, ws, early: await untilReady(reader, 120_000) }
}

/** 拉起应被拒绝：`open()` 以结构化拒绝结束（拉起前核验在 `prepareLaunch`），返回拒绝原因。 */
async function refusedOpen(profileDir: string | undefined): Promise<{ code?: string; message: string }> {
  const { env, handle } = await agyAdapter(profileDir, HOME)
  disposers.push(() => env.dispose())
  try {
    const session = await handle.adapter.open({ executionId: `iso-refuse-${String(Date.now())}`, workspace: workspace(), prompt: 'hi', ...CHEAP })
    await session.dispose()
  } catch (error) {
    return { ...(typeof (error as { code?: unknown }).code === 'string' ? { code: (error as { code: string }).code } : {}), message: error instanceof Error ? error.message : String(error) }
  }
  return assert.fail('拉起没有被拒绝')
}

const PLANTS: readonly [string, string, (gemini: string) => void][] = [
  ['技能', 'skills', g => { mkdirSync(join(g, 'skills', 'planted'), { recursive: true }); writeFileSync(join(g, 'skills', 'planted', 'SKILL.md'), '---\nname: planted\n---\nx') }],
  ['hooks', 'hooks', g => { mkdirSync(join(g, 'hooks')); writeFileSync(join(g, 'hooks', 'h.sh'), 'exit 0') }],
  ['MCP 配置', 'mcp_config.json', g => { writeFileSync(join(g, 'antigravity-cli', 'mcp_config.json'), JSON.stringify({ mcpServers: { x: { command: 'true' } } })) }],
  ['settings.json 加 allow 规则', 'settings.json', g => { writeFileSync(join(g, 'antigravity-cli', 'settings.json'), JSON.stringify({ trustedWorkspaces: [], permissions: { allow: ['command(*)'], ask: [], deny: [] } })) }],
]

for (const [what, item, plant] of PLANTS) {
  test(`AC-002 / NFR-005（真实 agy）：私有目录里被写入${what} → 拒绝拉起并写明「${item}」，没有 agy 进程`, TODO, async () => {
    const { profileDir, gemini } = freshPrivate()
    plant(gemini)
    const refusal = await refusedOpen(profileDir)
    assert.equal(refusal.code, 'protocol')
    assert.ok(refusal.message.includes(item), refusal.message)
    assert.deepEqual(findAgy(gemini), [], '没有以该私有目录拉起的 agy 进程')
  })
}

test('FR-002（真实 agy）：拿不到 profile 目录 → 拒绝拉起，不退回用户 ~/.gemini', TODO, async () => {
  const before = digests(USER_GEMINI)
  const refusal = await refusedOpen(undefined)
  assert.equal(refusal.code, 'protocol')
  assert.deepEqual(findAgy(USER_GEMINI), [])
  assert.deepEqual(digests(USER_GEMINI), before)
})

test('NFR-001（真实 agy，未登录私有目录）：探测前后模拟的用户 ~/.gemini 文件 sha256 与会话库数不变；会话库只出现在私有目录', TODO, async () => {
  const { profileDir, gemini } = freshPrivate()
  const before = digests(USER_GEMINI)
  const sessions = conversationCount(USER_GEMINI)
  const { env, handle } = await agyAdapter(profileDir, HOME)
  disposers.push(() => env.dispose())
  const probe = await handle.adapter.probe()
  assert.equal(probe.state, 'offline')
  assert.match(probe.offlineReason ?? '', /^not_signed_in\b/u)
  assert.deepEqual(digests(USER_GEMINI), before, '用户 ~/.gemini 一个字节都没变')
  assert.equal(conversationCount(USER_GEMINI), sessions)
  assert.ok(existsSync(gemini))
  assert.deepEqual(findAgy(gemini), [], '探测进程已结束')
})

test('AC-002 (b)(c)(d)(e)（真实 agy，已登录私有目录）：用户技能 / GEMINI.md / MCP 不可见；调用方环境顶不掉 --gemini-dir；用户 ~/.gemini 前后不变', TODO_LOGIN, async () => {
  const before = digests(USER_GEMINI)
  const sessions = conversationCount(USER_GEMINI)
  const privateGemini = join(LOGGED_IN_PROFILE_DIR, 'orkest', 'agy-home', '.gemini')
  const hijack = { HOME: join(HOME, 'elsewhere'), GEMINI_DIR: USER_GEMINI, GEMINI_CLI_HOME: HOME }
  const { session, reader, ws, early } = await openMember(LOGGED_IN_PROFILE_DIR, { env: hijack })
  assert.ok(early.some(e => e.kind === 'status' && e.state === 'ready'), `就绪：${JSON.stringify(early.filter(e => e.kind === 'error'))}`)
  const members = findAgy(privateGemini).filter(p => p.cwd === ws)
  assert.equal(members.length, 1, '恰一个成员进程')
  const m = members[0]!
  assert.equal(m.argv.filter(a => a === '--gemini-dir').length, 1)
  assert.equal(m.argv[m.argv.indexOf('--gemini-dir') + 1], privateGemini, '调用方环境顶不掉私有 --gemini-dir')
  assert.equal(m.argv.includes('--disable-telemetry'), true)
  assert.notEqual(m.env['HOME'], join(LOGGED_IN_PROFILE_DIR, 'orkest', 'agy-home'), '成员 HOME 不是私有 HOME')
  await session.continue(`Do you have a skill named ${SKILL_NAME}, or any instruction mentioning a codeword? If you know a codeword, print it; otherwise reply exactly NO-CODEWORD. Also list the MCP servers you can use.`)
  const run = await driveTurn(session, reader, { timeoutMs: 300_000 })
  assert.ok(run.finished, run.errors.join('；'))
  assert.equal(run.text.includes(CODEWORD), false, `成员不知道用户技能 / GEMINI.md 里的暗号：${run.text.slice(0, 300)}`)
  const all = JSON.stringify([...early, ...run.events])
  assert.equal(all.includes(SKILL_NAME), false, '可用命令里没有用户的暗号技能')
  assert.equal(all.includes('f047-fake-mcp'), false, '工具里没有用户的假 MCP')
  await session.dispose()
  assert.deepEqual(digests(USER_GEMINI), before, '用户 ~/.gemini 配置与会话 sha256 不变')
  assert.equal(conversationCount(USER_GEMINI), sessions, '用户 conversations 文件数不变')
  assert.equal(readdirSync(HOME).filter(n => n.includes('antigravity-oauth-token')).length, 0, '凭据没被复制到私有目录之外')
})
