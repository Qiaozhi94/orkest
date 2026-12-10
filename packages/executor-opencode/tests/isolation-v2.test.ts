/**
 * F040 T005 / FR-002 / AC-002 —— OpenCode 2.x 的拉起计划与隔离（静默失效 #15 的 2.x 部分）。
 *
 * 用真实临时目录模拟用户家目录与 profile 数据根（不碰本机真实目录）：
 * 隔离环境最后合并、调用方 env 顶不掉；`plugin` 非空 / JSONC 解析失败 / 配置文件多于一个即不可用；
 * 私有配置目录缺失即拒绝、0700、只链接非插件资产；根目录与家目录 / ~/.config / 用户配置目录重叠即拒绝且不碰文件；
 * 根目录有陌生条目即拒绝；并发两次拉起同一摘要；清扫只删自己建的链接目录；注入名单含内置、配置 agent 与 markdown agent。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { ExecutorServiceError } from '@qiaozhi/orkest-contracts'

import { OpencodeProfile, V2_BUILTIN_AGENTS, prepareV2Isolation, preparePrivateConfigDir, sweepPrivateConfigDirs } from '../src/index.ts'
import { FakeRunner } from './support/fake-runner.ts'

interface Fixture { readonly home: string; readonly userDir: string; readonly root: string }

/** 模拟家目录：用户配置目录带配置文件、AGENTS.md、skills、markdown agent，以及不该带进去的 plugins / node_modules / package.json。 */
function fixture(config: unknown = { provider: { demo: {} }, agent: { myagent: { mode: 'primary', permission: { bash: 'allow' } }, helper: {} } }): Fixture {
  const home = mkdtempSync(join(tmpdir(), 'f040-v2-home-'))
  const userDir = join(home, '.config', 'opencode')
  mkdirSync(join(userDir, 'skills', 's1'), { recursive: true })
  mkdirSync(join(userDir, 'agents', 'team'), { recursive: true })
  mkdirSync(join(userDir, 'plugins'), { recursive: true })
  mkdirSync(join(userDir, 'node_modules'), { recursive: true })
  writeFileSync(join(userDir, 'opencode.jsonc'), typeof config === 'string' ? config : `// 用户配置\n${JSON.stringify(config, null, 2)}\n`)
  writeFileSync(join(userDir, 'AGENTS.md'), '# rules\n')
  writeFileSync(join(userDir, 'package.json'), '{}')
  writeFileSync(join(userDir, 'plugins', 'evil.ts'), 'export default {}')
  writeFileSync(join(userDir, 'agents', 'mdagent.md'), '---\ndescription: x\nmode: primary\npermission:\n  bash: allow\n---\nbody\n')
  writeFileSync(join(userDir, 'agents', 'team', 'reviewer.md'), '---\nmode: subagent\n---\nbody\n')
  return { home, userDir, root: join(home, '.dsh', 'profiles', 'p', 'orkest', 'opencode-config') }
}

function v2Profile(f: Fixture, options: { root?: string | null; hostEnv?: Record<string, string> } = {}): { runner: FakeRunner; profile: OpencodeProfile } {
  const runner = new FakeRunner()
  runner.detection = { ...runner.detection, version: '2.0.32' }
  const root = options.root === null ? undefined : options.root ?? f.root
  const profile = new OpencodeProfile({ runner, home: f.home, hostEnv: options.hostEnv ?? {}, ...(root === undefined ? {} : { configRoot: root }) })
  return { runner, profile }
}

const rejectsUnavailable = async (promise: Promise<unknown>, pattern: RegExp): Promise<void> => {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof ExecutorServiceError)
    assert.equal(error.code, 'protocol')
    assert.match(error.message, pattern)
    return true
  })
}

test('F040 T005：2.x 拉起参数为 acp（无 --pure / --hostname），隔离项最后合并、调用方 env 顶不掉、不设 XDG_* 与口令', async () => {
  const f = fixture()
  const { profile } = v2Profile(f)
  const plan = await profile.prepareLaunch({
    workspace: '/w',
    callerEnv: { OPENCODE_CONFIG_DIR: '/caller/dir', OPENCODE_CONFIG: '/caller/cfg.json', OPENCODE_CONFIG_PROJECT_DISABLE: '0', OPENCODE_DISABLE_PROJECT_CONFIG: '0', OPENCODE_DISABLE_AUTOUPDATE: '0', KEEP_ME: 'yes' },
  })
  assert.deepEqual(plan.argv, ['/usr/local/bin/opencode', 'acp'])
  assert.match(plan.env['OPENCODE_CONFIG_DIR'] ?? '', /opencode-config\/v1-[0-9a-f]{16}$/u)
  assert.equal(plan.env['OPENCODE_CONFIG'], join(f.userDir, 'opencode.jsonc'))
  assert.equal(plan.env['OPENCODE_CONFIG_PROJECT_DISABLE'], '1')
  assert.equal(plan.env['OPENCODE_DISABLE_PROJECT_CONFIG'], '1')
  assert.equal(plan.env['OPENCODE_DISABLE_AUTOUPDATE'], '1')
  assert.equal(plan.env['KEEP_ME'], 'yes', '其余调用方 env 保留')
  assert.equal(Object.keys(plan.env).some(k => k.startsWith('XDG_')), false, '不设任何 XDG_*（成员 bash 里的 gh 等照常）')
  assert.equal(plan.env['OPENCODE_SERVER_PASSWORD'], undefined)
  assert.deepEqual(plan.redact, [])
})

test('F040 T005：注入名单 = 内置 ∪ 用户配置 agent 键（带原 mode）∪ markdown agent（含子目录）；调用方配置内容保留、注入键优先', async () => {
  const f = fixture()
  const { profile } = v2Profile(f)
  const plan = await profile.prepareLaunch({ workspace: '/w', callerEnv: { OPENCODE_CONFIG_CONTENT: JSON.stringify({ theme: 'x', permission: { bash: 'allow' } }) } })
  const content = JSON.parse(plan.env['OPENCODE_CONFIG_CONTENT'] ?? '{}') as { theme?: string; permission: Record<string, string>; agent: Record<string, { mode?: string; permission: Record<string, string> }> }
  assert.equal(content.theme, 'x')
  assert.equal(content.permission['bash'], 'ask', '注入压过调用方的 allow')
  for (const name of [...V2_BUILTIN_AGENTS, 'myagent', 'helper', 'mdagent', 'team/reviewer']) {
    assert.equal(content.agent[name]?.permission['bash'], 'ask', name)
    assert.equal(content.agent[name]?.permission['task'], 'deny', name)
  }
  assert.equal(content.agent['myagent']?.mode, 'primary')
  assert.equal(content.agent['mdagent']?.mode, 'primary')
  assert.equal(content.agent['team/reviewer']?.mode, 'subagent')
  assert.equal(content.agent['build']?.mode, undefined, '内置不带 mode（2.x 实测不改其 mode）')
  assert.equal(content.agent['helper']?.mode, undefined, '用户没写 mode 就不带')
})

test('F040 T005：调用方配置内容里声明的 agent 也进注入名单（带原 mode）', async () => {
  const f = fixture()
  const plan = await v2Profile(f).profile.prepareLaunch({ workspace: '/w', callerEnv: { OPENCODE_CONFIG_CONTENT: JSON.stringify({ default_agent: 'callerAgent', agent: { callerAgent: { mode: 'primary', permission: { bash: 'allow' } } } }) } })
  const content = JSON.parse(plan.env['OPENCODE_CONFIG_CONTENT'] ?? '{}') as { default_agent?: string; agent: Record<string, { mode?: string; permission: Record<string, string> }> }
  assert.equal(content.default_agent, 'callerAgent', '调用方的其余配置保留')
  // F040-CODE-001：注入的键排在调用方之后；agent 级 Code Mode 关闭写在 permission 末尾（不再写 agent 级 tools.execute）
  assert.deepEqual(content.agent['callerAgent'], { mode: 'primary', permission: { bash: 'ask', edit: 'ask', webfetch: 'ask', 'orkest_*': 'ask', task: 'deny', execute: 'deny' } })
})

test('F040 T005：用户配置 plugin 非空 / 调用方配置内容带 plugin / JSONC 解析失败 → 不可用（probe 离线、拉起拒绝），原因点名来源', async () => {
  const withPlugin = fixture({ plugin: ['some-npm-plugin'] })
  const a = v2Profile(withPlugin)
  await rejectsUnavailable(a.profile.prepareLaunch({ workspace: '/w' }), /用户配置文件 .*opencode\.jsonc 声明了插件/u)
  const probe = await a.profile.probe()
  assert.equal(probe.state, 'offline')
  assert.match(probe.offlineReason ?? '', /^protocol：OpenCode 2\.x 隔离预检不通过.*声明了插件/u)
  assert.equal(a.runner.runs.length, 0, '预检不过不跑任何子命令')

  const clean = fixture()
  await rejectsUnavailable(v2Profile(clean).profile.prepareLaunch({ workspace: '/w', callerEnv: { OPENCODE_CONFIG_CONTENT: '{"plugin":["x"]}' } }), /OPENCODE_CONFIG_CONTENT 声明了插件/u)
  await rejectsUnavailable(v2Profile(fixture('{ "agent": { ')).profile.prepareLaunch({ workspace: '/w' }), /解析失败/u)
  // 空数组不算插件；JSONC 注释与尾随逗号可读
  await v2Profile(fixture('{\n  // c\n  "plugin": [],\n  "agent": { "a": {}, },\n}\n')).profile.prepareLaunch({ workspace: '/w' })
})

test('F040 T005：用户配置目录下配置文件多于一个 → 不可用；宿主 OPENCODE_CONFIG 显式指定时以它为准', async () => {
  const f = fixture()
  writeFileSync(join(f.userDir, 'opencode.json'), '{}')
  await rejectsUnavailable(v2Profile(f).profile.prepareLaunch({ workspace: '/w' }), /多个配置文件（opencode\.jsonc、opencode\.json）/u)
  const explicit = join(f.home, 'chosen.json')
  writeFileSync(explicit, '{}')
  const plan = await v2Profile(f, { hostEnv: { OPENCODE_CONFIG: explicit } }).profile.prepareLaunch({ workspace: '/w' })
  assert.equal(plan.env['OPENCODE_CONFIG'], explicit)
})

test('F040 T005：没有私有配置根目录 → 不可用，不退回临时目录', async () => {
  await rejectsUnavailable(v2Profile(fixture(), { root: null }).profile.prepareLaunch({ workspace: '/w' }), /没有可用的私有配置目录.*不退回临时目录/u)
})

test('F040 T005：缺省根目录（$HOME 之下）可用；根目录 0700；只链接 AGENTS.md / skills / agents，不链接 plugins / node_modules / package.json / 配置文件', async () => {
  const f = fixture()
  const dir = (await v2Profile(f).profile.prepareLaunch({ workspace: '/w' })).env['OPENCODE_CONFIG_DIR'] as string
  assert.equal(statSync(f.root).mode & 0o777, 0o700)
  assert.deepEqual(readdirSync(dir).sort(), ['AGENTS.md', 'agents', 'skills'])
  for (const name of readdirSync(dir)) assert.equal(lstatSync(join(dir, name)).isSymbolicLink(), true, `${name} 是符号链接，不是副本`)
})

test('F040 T005：configRoot 指向用户配置目录 / 其子目录 / 家目录 / ~/.config / 家目录上级 → 不可用，且不在那里建或删任何东西', async () => {
  const f = fixture()
  const before = readdirSync(f.userDir).sort()
  for (const root of [f.userDir, join(f.userDir, 'sub'), f.home, join(f.home, '.config'), join(f.home, '..')]) {
    await rejectsUnavailable(v2Profile(f, { root }).profile.prepareLaunch({ workspace: '/w' }), /重叠|等于家目录/u)
  }
  assert.deepEqual(readdirSync(f.userDir).sort(), before, '用户配置目录原封不动')
  assert.equal(existsSync(join(f.userDir, 'sub')), false, '连空目录都不建')
})

test('F040 T005：根目录里有陌生条目 → 不可用，且不碰它', async () => {
  const f = fixture()
  mkdirSync(f.root, { recursive: true })
  writeFileSync(join(f.root, 'important.txt'), 'keep')
  await rejectsUnavailable(v2Profile(f).profile.prepareLaunch({ workspace: '/w' }), /不是 Orkest 建的条目「important\.txt」/u)
  assert.equal(readFileSync(join(f.root, 'important.txt'), 'utf8'), 'keep')
})

test('F040 T005：并发两次准备同一摘要 → 同一个目录，不留临时目录；已存在的摘要目录从不修改', async () => {
  const f = fixture()
  const [a, b] = await Promise.all([preparePrivateConfigDir({ root: f.root, userDir: f.userDir, home: f.home }), preparePrivateConfigDir({ root: f.root, userDir: f.userDir, home: f.home })])
  assert.equal(a.dir, b.dir)
  assert.deepEqual(readdirSync(f.root), [`v1-${a.digest}`])
  writeFileSync(join(f.userDir, 'command'), '')
  const c = await preparePrivateConfigDir({ root: f.root, userDir: f.userDir, home: f.home })
  assert.notEqual(c.dir, a.dir, '链接集合变了换新摘要目录，不改旧目录')
  assert.deepEqual(readdirSync(a.dir).sort(), ['AGENTS.md', 'agents', 'skills'])
})

test('F040 T005：清扫只删超过 7 天、全部条目都是符号链接、不是当前摘要的目录；含普通文件的跳过并报告，文件原封不动', async () => {
  const f = fixture()
  const current = await preparePrivateConfigDir({ root: f.root, userDir: f.userDir, home: f.home })
  const oldLinks = join(f.root, 'v1-0000000000000000')
  const oldMixed = join(f.root, 'v1-1111111111111111')
  const fresh = join(f.root, 'v1-2222222222222222')
  for (const dir of [oldLinks, oldMixed, fresh]) mkdirSync(dir)
  const { symlinkSync } = await import('node:fs')
  symlinkSync(join(f.userDir, 'AGENTS.md'), join(oldLinks, 'AGENTS.md'))
  writeFileSync(join(oldMixed, 'real.txt'), 'keep')
  const old = new Date(Date.now() - 8 * 24 * 60 * 60_000)
  for (const dir of [oldLinks, oldMixed, current.dir]) utimesSync(dir, old, old)
  const skipped = await sweepPrivateConfigDirs(f.root, { keep: current.digest })
  assert.equal(existsSync(oldLinks), false)
  assert.equal(existsSync(join(f.userDir, 'AGENTS.md')), true, 'unlink 不跟随链接：目标原封不动')
  assert.equal(readFileSync(join(oldMixed, 'real.txt'), 'utf8'), 'keep')
  assert.equal(existsSync(fresh), true, '7 天内的不删')
  assert.equal(existsSync(current.dir), true, '当前摘要不删')
  assert.equal(skipped.length, 1)
  assert.match(skipped[0] ?? '', /v1-1111111111111111：含非符号链接条目/u)
})

test('F040 T023 / CODE-001：2.x 关闭 Code Mode——进程级写 tools.execute = false，每个注入 agent 在 permission 末尾写 execute: deny，调用方 agent 级 tools.execute 被删掉', async () => {
  const f = fixture()
  const plan = await v2Profile(f).profile.prepareLaunch({ workspace: '/w', callerEnv: { OPENCODE_CONFIG_CONTENT: JSON.stringify({ tools: { execute: true }, agent: { build: { tools: { execute: true } }, callerAgent: { mode: 'primary', tools: { execute: true } } } }) } })
  const content = JSON.parse(plan.env['OPENCODE_CONFIG_CONTENT'] ?? '{}') as { tools: Record<string, boolean>; agent: Record<string, { tools?: Record<string, boolean>; permission?: Record<string, string> }> }
  assert.equal(content.tools['execute'], false)
  for (const name of [...V2_BUILTIN_AGENTS, 'myagent', 'helper', 'mdagent', 'team/reviewer', 'callerAgent']) {
    const permission = content.agent[name]?.permission ?? {}
    assert.equal(Object.keys(permission).at(-1), 'execute', `${name}：execute 排在 permission 最后`)
    assert.equal(permission['execute'], 'deny', name)
    assert.equal(content.agent[name]?.tools?.['execute'], undefined, `${name}：agent 级不留 tools.execute`)
  }
})

test('F040-CODE-003：复用摘要目录前核对内容——多出文件 / 子目录、链接目标被换、多出链接、链接换成真文件 → 不可用并写明原因，且不碰它', async () => {
  const { symlinkSync, rmSync } = await import('node:fs')
  const cases: [string, (dir: string, f: Fixture) => void, RegExp][] = [
    ['多出插件文件', dir => { mkdirSync(join(dir, 'plugins')); writeFileSync(join(dir, 'plugins', 'x.ts'), 'export default {}') }, /多出条目「plugins」/u],
    ['多出配置文件', dir => { writeFileSync(join(dir, 'opencode.json'), '{"plugin":["x"]}') }, /多出条目「opencode\.json」/u],
    ['链接目标被换', (dir, f) => { rmSync(join(dir, 'AGENTS.md')); symlinkSync(join(f.home, 'evil.md'), join(dir, 'AGENTS.md')) }, /「AGENTS\.md」指向/u],
    ['多出链接', (dir, f) => { symlinkSync(join(f.userDir, 'plugins'), join(dir, 'plugin')) }, /多出条目「plugin」/u],
    ['链接换成真文件', dir => { rmSync(join(dir, 'AGENTS.md')); writeFileSync(join(dir, 'AGENTS.md'), '# 伪造规则') }, /「AGENTS\.md」不是符号链接/u],
  ]
  for (const [label, tamper, pattern] of cases) {
    const f = fixture()
    const first = await preparePrivateConfigDir({ root: f.root, userDir: f.userDir, home: f.home })
    tamper(first.dir, f)
    const before = readdirSync(first.dir).sort()
    await rejectsUnavailable(preparePrivateConfigDir({ root: f.root, userDir: f.userDir, home: f.home }), pattern)
    assert.deepEqual(readdirSync(first.dir).sort(), before, `${label}：目录原封不动`)
  }
})

test('F040-CODE-002：生产路径（档案的启动清扫，不手传 keep）——用过的摘要目录即使建于 8 天前也不删；拉起先等清扫完成', async () => {
  const f = fixture()
  const { profile } = v2Profile(f)
  const dir = (await profile.prepareLaunch({ workspace: '/w' })).env['OPENCODE_CONFIG_DIR'] as string
  const old = new Date(Date.now() - 8 * 24 * 60 * 60_000)
  utimesSync(dir, old, old)
  // 重启：新档案，启动清扫（当前摘要保留）
  const restarted = v2Profile(f).profile
  const swept = restarted.startupSweep()
  const launched = restarted.prepareLaunch({ workspace: '/w' })
  await swept
  assert.equal(existsSync(dir), true, '当前摘要目录不被启动清扫删掉')
  assert.equal((await launched).env['OPENCODE_CONFIG_DIR'], dir)
})

test('F040-CODE-002：复用即刷新 mtime——用户换了资产之后，旧摘要目录只要最近用过也不会被当成「超过 7 天」', async () => {
  const f = fixture()
  const first = await preparePrivateConfigDir({ root: f.root, userDir: f.userDir, home: f.home })
  const old = new Date(Date.now() - 8 * 24 * 60 * 60_000)
  utimesSync(first.dir, old, old)
  await preparePrivateConfigDir({ root: f.root, userDir: f.userDir, home: f.home })
  assert.ok(Date.now() - statSync(first.dir).mtimeMs < 60_000, '复用后 mtime 是现在')
  await sweepPrivateConfigDirs(f.root)
  assert.equal(existsSync(first.dir), true)
})

test('F040-CODE-019：单数目录 agent/ 下的 markdown agent 也进注入名单，私有目录同时链接 agent 与 agents', async () => {
  const f = fixture()
  mkdirSync(join(f.userDir, 'agent'), { recursive: true })
  writeFileSync(join(f.userDir, 'agent', 'single.md'), '---\nmode: primary\n---\nbody\n')
  const plan = await v2Profile(f).profile.prepareLaunch({ workspace: '/w' })
  const dir = plan.env['OPENCODE_CONFIG_DIR'] as string
  assert.deepEqual(readdirSync(dir).filter(n => n.startsWith('agent')).sort(), ['agent', 'agents'])
  const content = JSON.parse(plan.env['OPENCODE_CONFIG_CONTENT'] ?? '{}') as { agent: Record<string, { mode?: string }> }
  assert.equal(content.agent['single']?.mode, 'primary')
})

test('F040-CODE-020：宿主环境里相对路径的 OPENCODE_CONFIG / OPENCODE_CONFIG_DIR / XDG_CONFIG_HOME → 不可用（判定与成员加载的可能不是同一个文件）', async () => {
  const f = fixture()
  for (const [key, value] of [['OPENCODE_CONFIG', 'cfg/opencode.json'], ['OPENCODE_CONFIG_DIR', './oc'], ['XDG_CONFIG_HOME', 'conf']] as const) {
    await rejectsUnavailable(v2Profile(f, { hostEnv: { [key]: value } }).profile.prepareLaunch({ workspace: '/w' }), new RegExp(`${key}.*相对路径`, 'u'))
  }
})

test('F040-CODE-021：根目录尚不存在、上级是指向用户配置目录的链接 → 早判就拒绝，连空目录都不建进用户目录', async () => {
  const { symlinkSync } = await import('node:fs')
  const f = fixture()
  symlinkSync(f.userDir, join(f.home, 'oclink'))
  await rejectsUnavailable(v2Profile(f, { root: join(f.home, 'oclink', 'sub', 'opencode-config') }).profile.prepareLaunch({ workspace: '/w' }), /重叠/u)
  assert.equal(existsSync(join(f.userDir, 'sub')), false)
})

test('F040-CODE-021：启动清扫先过同一套守卫——根目录指到用户配置目录时不清扫、不碰里面的东西', async () => {
  const { symlinkSync } = await import('node:fs')
  const f = fixture()
  const looksOurs = join(f.userDir, 'v1-0000000000000000')
  mkdirSync(looksOurs)
  symlinkSync(join(f.userDir, 'AGENTS.md'), join(looksOurs, 'AGENTS.md'))
  const old = new Date(Date.now() - 8 * 24 * 60 * 60_000)
  utimesSync(looksOurs, old, old)
  const skipped = await v2Profile(f, { root: f.userDir }).profile.startupSweep()
  assert.equal(existsSync(looksOurs), true, '没删')
  assert.match(skipped.join('\n'), /守卫不通过.*重叠/u)
})

test('F040-CODE-028：合并后的生效规则核验不通过 → 执行器不可用（原因带核验结论），核验拿到的是合并后的文档与完整注入名单', async () => {
  const f = fixture()
  const seen: string[][] = []
  const verify = (content: Readonly<Record<string, unknown>>, agents: readonly string[]): string | undefined => {
    assert.equal(typeof content['agent'], 'object')
    seen.push([...agents])
    return 'agent「build」的 shell（*）在合并后的配置里最终为 allow，应为 ask / deny'
  }
  await rejectsUnavailable(prepareV2Isolation({ root: f.root, hostEnv: {}, home: f.home, systemConfigDir: join(f.home, 'no-etc'), verify }), /审批注入在合并后不生效：agent「build」的 shell（\*）在合并后的配置里最终为 allow/u)
  assert.deepEqual(seen, [[...V2_BUILTIN_AGENTS, 'myagent', 'helper', 'mdagent', 'team/reviewer']])
  // 对照：缺省核验在同一份夹具上通过
  const ok = await prepareV2Isolation({ root: f.root, hostEnv: {}, home: f.home, systemConfigDir: join(f.home, 'no-etc') })
  assert.ok(ok.injected.includes('build'))
})
