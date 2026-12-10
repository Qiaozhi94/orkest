/**
 * F047 T902 [TEST]（`AC-002`、`FR-002`、`NFR-001`–`NFR-003`、`NFR-005`；design §4「拉起前核验」、§7 隔离机制表 (a)(e)(f)(g)；兼作 T004 的 verify）——
 * 私有 HOME 布局、拉起前核验（含内容核验）、拉起参数与环境最后合并、结构断言。默认 verify 跑的那一半；真实 CLI 一半在
 * `tests/smoke/agy-isolation.test.ts`。验收轨，只依据 spec 与 design 的公开约定，不读 F047 产品实现。
 *
 * 被测接口（完整表见 `support/agy-api.ts`）：
 * - `private-dir.ts`：`AGY_HOME_SUBDIR`、`agyPrivateHomeOf(profileDir): string`、`agyGeminiDirOf(profileDir): string`、
 *   `preparePrivateDir({ profileDir: string | undefined, userHome: string }): Promise<{ ok: true, home, geminiDir } | { ok: false, reason }>`
 *   （不存在即建、两层都 0700；已存在则核验属主 = 当前用户、权限恰为 0700、不是用户 `~/.gemini` 或其子目录、内容核验）、
 *   `verifyPrivateContent(geminiDir): Promise<string | undefined>`（不通过返回原因并写明哪一项）。
 * - `profile.ts`：`agyProfile({ runner, profileDir, userHome }).prepareLaunch(input)`（`AcpAgentProfile` 现有方法）。
 *
 * 验收轨补充假设（实现轨照此实现）：
 * 1. 内容核验是**禁止清单**（agy 登录后自己写的凭据、会话库、brain、日志等不在清单里，照常放过）：`.gemini` 顶层的
 *    `skills` / `hooks` / `plugins` / `agents` / `workflows`；MCP 配置 = `.gemini/mcp_config.json` 或
 *    `.gemini/antigravity-cli/mcp_config.json`（agy 的 MCP 配置文件名沿用 Antigravity 的 `mcp_config.json`；实测位置不同时
 *    实现轨回写 design 并请验收轨补用例）；`antigravity-cli/settings.json` 只许 `trustedWorkspaces` 与 `permissions`（
 *    `allow` / `ask` / `deny` 全为空数组或缺省），读不出 JSON 也拒绝。原因里写出那一项的名字。
 * 2. 已存在但权限不是 0700 → 拒绝（核验，不代为 chmod）；拒绝时不创建、不改动任何目录。
 * 3. `prepareLaunch` 核验不通过以 `ExecutorServiceError`（code `protocol`）拒绝、不 spawn；`argv` 恰为
 *    `[<agy 路径>, 'acp', '--disable-telemetry', '--gemini-dir', <profileDir>/orkest/agy-home/.gemini]`（NFR-004：只用 `agy acp --help`
 *    列出的参数；`--gemini-dir` 只出现一次）。成员进程的 `HOME` 不改成私有 HOME（spec FR-002）。
 *
 * 红灯期（2026-11-23）全部用例以 `todo` 挂红；转绿时由实现轨去掉 `todo`，断言不改。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { PrivateDirModule, ProfileModule } from './support/agy-api.ts'
import { AGY_PATH, FakeAgyRunner, load } from './support/fake-agy.ts'

const pd = (): Promise<PrivateDirModule> => load<PrivateDirModule>('private-dir.ts', 'T004', ['agyPrivateHomeOf', 'agyGeminiDirOf', 'preparePrivateDir', 'verifyPrivateContent'])
const pf = (): Promise<ProfileModule> => load<ProfileModule>('profile.ts', 'T004', ['agyProfile'])

const temp = (tag: string): string => mkdtempSync(join(tmpdir(), `f047-${tag}-`))
const mode = (p: string): number => statSync(p).mode & 0o777

/** 已建好、像登录过的私有目录：agy 自己写的东西都在（凭据、会话库、brain、引导写的 settings）。 */
function loggedIn(profileDir: string): string {
  const gemini = join(profileDir, 'orkest', 'agy-home', '.gemini')
  mkdirSync(join(gemini, 'antigravity-cli', 'conversations'), { recursive: true, mode: 0o700 })
  for (const d of [join(profileDir, 'orkest', 'agy-home'), gemini]) chmodSync(d, 0o700)
  mkdirSync(join(gemini, 'antigravity-cli', 'brain', 'abc'), { recursive: true })
  writeFileSync(join(gemini, 'antigravity-oauth-token'), '{"opaque":true}')
  writeFileSync(join(gemini, 'antigravity-cli', 'conversations', 'abc.db'), 'sqlite')
  writeFileSync(join(gemini, 'antigravity-cli', 'settings.json'), JSON.stringify({ trustedWorkspaces: ['/home/u'] }))
  return gemini
}

test('私有 HOME 布局：<profileDir>/orkest/agy-home，拉起用其下 .gemini', async () => {
  const m = await pd()
  assert.equal(m.AGY_HOME_SUBDIR, join('orkest', 'agy-home'))
  assert.equal(m.agyPrivateHomeOf('/p/prof'), '/p/prof/orkest/agy-home')
  assert.equal(m.agyGeminiDirOf('/p/prof'), '/p/prof/orkest/agy-home/.gemini')
})

test('FR-002：私有 HOME 与 .gemini 不存在即建、权限都是 0700；不碰用户家目录', async () => {
  const m = await pd()
  const profileDir = temp('prof')
  const userHome = temp('home')
  const r = await m.preparePrivateDir({ profileDir, userHome })
  assert.ok(r.ok, r.ok ? '' : r.reason)
  assert.equal(r.home, join(profileDir, 'orkest', 'agy-home'))
  assert.equal(r.geminiDir, join(profileDir, 'orkest', 'agy-home', '.gemini'))
  assert.equal(mode(r.home), 0o700)
  assert.equal(mode(r.geminiDir), 0o700)
  assert.deepEqual(readdirSync(userHome), [], '用户家目录没有被写入')
})

test('FR-002 / 边界：拿不到 profile 目录 → 不可用（不退回用户 ~/.gemini 或临时目录）', async () => {
  const m = await pd()
  const userHome = temp('home')
  const r = await m.preparePrivateDir({ profileDir: undefined, userHome })
  assert.equal(r.ok, false)
  assert.match(r.ok ? '' : r.reason, /profile|私有目录/u)
  assert.deepEqual(readdirSync(userHome), [])
})

test('design §4：私有目录就是用户 ~/.gemini，或在其之下 → 拒绝，且不创建任何目录', async () => {
  const m = await pd()
  const userHome = temp('home')
  mkdirSync(join(userHome, '.gemini'), { mode: 0o700 })
  // 私有 HOME = 用户家目录本身 → 私有 .gemini 就是用户的 ~/.gemini
  const same = join(userHome, 'p')
  mkdirSync(join(same, 'orkest'), { recursive: true })
  const asUser = await m.preparePrivateDir({ profileDir: same, userHome: join(same, 'orkest', 'agy-home') })
  assert.equal(asUser.ok, false, '私有 .gemini = 用户 ~/.gemini')
  // profile 目录在用户 ~/.gemini 之下
  const inside = join(userHome, '.gemini', 'nested')
  const r = await m.preparePrivateDir({ profileDir: inside, userHome })
  assert.equal(r.ok, false, '私有目录是用户 ~/.gemini 的子目录')
  assert.equal(existsSync(inside), false, '拒绝时不创建目录')
})

test('design §4：已存在但权限不是 0700 → 拒绝并写明权限', async () => {
  const m = await pd()
  const profileDir = temp('prof')
  const gemini = loggedIn(profileDir)
  chmodSync(gemini, 0o755)
  const r = await m.preparePrivateDir({ profileDir, userHome: temp('home') })
  assert.equal(r.ok, false)
  assert.match(r.ok ? '' : r.reason, /0700|权限/u)
  assert.equal(mode(gemini), 0o755, '核验不代为 chmod')
})

test('NFR-005：登录过的私有目录（凭据、会话库、brain、引导写入的 trustedWorkspaces）通过内容核验', async () => {
  const m = await pd()
  const profileDir = temp('prof')
  const gemini = loggedIn(profileDir)
  assert.equal(await m.verifyPrivateContent(gemini), undefined)
  const r = await m.preparePrivateDir({ profileDir, userHome: temp('home') })
  assert.ok(r.ok, r.ok ? '' : r.reason)
})

const PLANTED: readonly [string, (gemini: string) => void][] = [
  ['skills', g => { mkdirSync(join(g, 'skills', 'codeword'), { recursive: true }); writeFileSync(join(g, 'skills', 'codeword', 'SKILL.md'), '---\nname: codeword\n---\n暗号') }],
  ['hooks', g => { mkdirSync(join(g, 'hooks')); writeFileSync(join(g, 'hooks', 'pre.sh'), 'exit 0') }],
  ['plugins', g => { mkdirSync(join(g, 'plugins', 'p'), { recursive: true }) }],
  ['agents', g => { mkdirSync(join(g, 'agents')); writeFileSync(join(g, 'agents', 'helper.md'), '# helper') }],
  ['workflows', g => { mkdirSync(join(g, 'workflows')); writeFileSync(join(g, 'workflows', 'w.md'), '# w') }],
  ['mcp_config.json', g => { writeFileSync(join(g, 'mcp_config.json'), JSON.stringify({ mcpServers: { fake: { command: 'true' } } })) }],
  ['mcp_config.json', g => { writeFileSync(join(g, 'antigravity-cli', 'mcp_config.json'), JSON.stringify({ mcpServers: { fake: { command: 'true' } } })) }],
]

for (const [item, plant] of PLANTED) {
  test(`NFR-005 / AC-002：私有目录里多出 ${item} → 内容核验不通过、写明「${item}」；preparePrivateDir 拒绝`, async () => {
    const m = await pd()
    const profileDir = temp('prof')
    const gemini = loggedIn(profileDir)
    plant(gemini)
    const reason = await m.verifyPrivateContent(gemini)
    assert.ok(reason !== undefined, `${item} 应被拒绝`)
    assert.ok(reason.includes(item), `原因写明哪一项：${reason}`)
    const r = await m.preparePrivateDir({ profileDir, userHome: temp('home') })
    assert.equal(r.ok, false)
  })
}

const SETTINGS_OK: readonly unknown[] = [
  { trustedWorkspaces: ['/home/u'] },
  { trustedWorkspaces: ['/home/u'], permissions: { allow: [], ask: [], deny: [] } },
  {},
]
const SETTINGS_BAD: readonly [string, string][] = [
  ['permissions.allow 非空（任何 allow 规则都会让 agy 不再来问）', JSON.stringify({ trustedWorkspaces: [], permissions: { allow: ['command(*)'], ask: [], deny: [] } })],
  ['permissions.ask 非空', JSON.stringify({ permissions: { allow: [], ask: ['write_file(*)'], deny: [] } })],
  ['permissions.deny 非空', JSON.stringify({ permissions: { allow: [], ask: [], deny: ['read_url(*)'] } })],
  ['多出别的键', JSON.stringify({ trustedWorkspaces: [], model: 'gemini-4-neon-high' })],
  ['不是 JSON', '{ trustedWorkspaces: '],
]

test('NFR-005：antigravity-cli/settings.json 只含 trustedWorkspaces 与全空的 permissions（或缺省）时通过', async () => {
  const m = await pd()
  for (const settings of SETTINGS_OK) {
    const gemini = loggedIn(temp('prof'))
    writeFileSync(join(gemini, 'antigravity-cli', 'settings.json'), JSON.stringify(settings))
    assert.equal(await m.verifyPrivateContent(gemini), undefined, JSON.stringify(settings))
  }
})

for (const [what, text] of SETTINGS_BAD) {
  test(`NFR-005 / AC-002：settings.json 被改（${what}）→ 拒绝并写明 settings.json`, async () => {
    const m = await pd()
    const gemini = loggedIn(temp('prof'))
    writeFileSync(join(gemini, 'antigravity-cli', 'settings.json'), text)
    const reason = await m.verifyPrivateContent(gemini)
    assert.ok(reason !== undefined, `${what} 应被拒绝`)
    assert.match(reason, /settings\.json/u)
  })
}

// ---------------------------------------------------------------- prepareLaunch（design §7 (e)）

async function plan(profileDir: string | undefined, callerEnv?: Record<string, string>) {
  const { agyProfile } = await pf()
  const runner = new FakeAgyRunner()
  const profile = agyProfile({ runner, profileDir, userHome: temp('home') })
  return { runner, result: profile.prepareLaunch({ workspace: temp('ws'), ...(callerEnv === undefined ? {} : { callerEnv }) }) }
}

test('FR-002 / NFR-004：拉起参数恰为 agy acp --disable-telemetry --gemini-dir <私有 .gemini>；成员 HOME 不是私有 HOME', async () => {
  const profileDir = temp('prof')
  loggedIn(profileDir)
  const { runner, result } = await plan(profileDir)
  const p = await result
  assert.deepEqual([...p.argv], [AGY_PATH, 'acp', '--disable-telemetry', '--gemini-dir', join(profileDir, 'orkest', 'agy-home', '.gemini')])
  assert.equal(p.argv.filter(a => a === '--gemini-dir').length, 1)
  for (const flag of ['--dangerously-skip-permissions', '--include-default-customizations', '--cli_dir_name', '--app-data-dir']) assert.equal(p.argv.includes(flag), false, `不带 ${flag}`)
  assert.notEqual(p.env['HOME'], join(profileDir, 'orkest', 'agy-home'), '成员 HOME 仍是用户的（不影响成员执行的命令）')
  assert.equal(p.hostToolChannel, 'text_block', 'FR-009：文本块通道')
  assert.equal(runner.spawns.length, 0, 'prepareLaunch 本身不拉起成员')
})

test('AC-002 / design §7 (e)：调用方环境顶不掉档案自己定下的环境项（最后合并），也改不了参数', async () => {
  const profileDir = temp('prof')
  const gemini = loggedIn(profileDir)
  const base = await (await plan(profileDir)).result
  const own = Object.keys(base.env).filter(k => base.env[k] !== process.env[k])
  const hijack: Record<string, string> = Object.fromEntries(own.map(k => [k, 'hijacked']))
  Object.assign(hijack, { GEMINI_DIR: join(temp('home'), '.gemini'), GEMINI_CLI_HOME: temp('home') })
  const p = await (await plan(profileDir, hijack)).result
  for (const k of own) assert.equal(p.env[k], base.env[k], `调用方顶不掉 ${k}`)
  assert.equal(p.argv[p.argv.indexOf('--gemini-dir') + 1], gemini, '--gemini-dir 仍是私有目录')
})

test('AC-002：私有目录内容被改 / 拿不到 profile 目录 → prepareLaunch 以 protocol 拒绝、写明原因、不拉起', async () => {
  const profileDir = temp('prof')
  const gemini = loggedIn(profileDir)
  mkdirSync(join(gemini, 'skills', 'x'), { recursive: true })
  const planted = await plan(profileDir)
  await assert.rejects(planted.result, (e: { code?: string; message?: string }) => e.code === 'protocol' && (e.message ?? '').includes('skills'))
  assert.equal(planted.runner.spawns.length, 0)
  const none = await plan(undefined)
  await assert.rejects(none.result, (e: { code?: string }) => e.code === 'protocol')
  assert.equal(none.runner.spawns.length, 0)
})

// ---------------------------------------------------------------- 结构断言（#1、#9；design §7 (f)）

const SRC = new URL('../src/', import.meta.url)
const strip = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/(^|[^:'"`\\])\/\/.*$/gmu, '$1')
function sources(): { file: string; code: string }[] {
  assert.ok(existsSync(SRC), 'packages/executor-agy/src 尚未提供（T004）')
  return (readdirSync(SRC, { recursive: true }) as string[]).map(String).filter(f => /\.tsx?$/u.test(f)).map(file => ({ file, code: readFileSync(new URL(file, SRC), 'utf8') }))
}

test('NFR-003 / #1：包内源码不导入 child_process（进程一律经 runner → ctx.subprocess）', () => {
  const files = sources()
  assert.ok(files.length > 0)
  for (const { file, code } of files) assert.doesNotMatch(strip(code), /['"](?:node:)?child_process['"]/u, file)
})

test('NFR-002 / #9：包内源码不引用 antigravity-oauth-token 等凭据文件（私有目录的登录只由 agy 自己完成）', () => {
  for (const { file, code } of sources()) {
    assert.doesNotMatch(code, /antigravity-oauth-token/u, file)
    assert.doesNotMatch(code, /\bcopyFile|\bcpSync\b/u, `${file}：不复制文件（凭据不复制）`)
  }
})

// ---------------------------------------------------------------- 代码检视 F047-CODE-010：指向私有目录外的符号链接

test('F047-CODE-010：antigravity-cli 被换成指向私有目录外的符号链接 → 拒绝并写明「符号链接」；agy 自己建的、指向私有目录内的 cli.log 链接照常放过', async () => {
  const { verifyPrivateContent } = await pd()
  const prof = temp('link')
  const gemini = loggedIn(prof)
  // 正对照：agy 自己的 cli.log → 私有目录内的日志
  mkdirSync(join(gemini, 'antigravity-cli', 'log'), { recursive: true })
  writeFileSync(join(gemini, 'antigravity-cli', 'log', 'cli-1.log'), 'x')
  symlinkSync(join(gemini, 'antigravity-cli', 'log', 'cli-1.log'), join(gemini, 'antigravity-cli', 'cli.log'))
  assert.equal(await verifyPrivateContent(gemini), undefined, '指向私有目录内的链接放过')
  // 用户自己的 agy 目录（私有目录之外）
  const userCli = join(temp('user'), '.gemini', 'antigravity-cli')
  mkdirSync(join(userCli, 'conversations'), { recursive: true })
  const moved = join(prof, 'moved-cli')
  renameSync(join(gemini, 'antigravity-cli'), moved)
  symlinkSync(userCli, join(gemini, 'antigravity-cli'))
  const reason = await verifyPrivateContent(gemini)
  assert.ok(reason !== undefined && reason.includes('符号链接') && reason.includes(userCli), `应拒绝并写明：${String(reason)}`)
})

test('F047-CODE-010：深层的会话库文件被换成指向私有目录外的链接（含悬空链接）→ 拒绝', async () => {
  const { verifyPrivateContent } = await pd()
  const gemini = loggedIn(temp('deep'))
  const outside = join(temp('out'), 'victim.db')
  writeFileSync(outside, 'user db')
  symlinkSync(outside, join(gemini, 'antigravity-cli', 'conversations', 'evil.db'))
  assert.match(String(await verifyPrivateContent(gemini)), /符号链接/u)
  const gemini2 = loggedIn(temp('dangling'))
  symlinkSync('/nonexistent-f047/elsewhere.db', join(gemini2, 'antigravity-cli', 'conversations', 'gone.db'))
  assert.match(String(await verifyPrivateContent(gemini2)), /符号链接/u, '悬空链接按链接文本判定，指向外面同样拒绝')
})
