/**
 * F041 T006 / IR-001 / FR-001 —— 描述符、探测（dsh 入口、版本、私有 profile、provider 可列）与 `runtimeInfo` 的模型目录。
 *
 * - 入口：插件配置 `dshBin` → `DSH_BIN` → 宿主安装（`profileContext.installAnchor` 的 `bin.dsh`）；路径必须属于 `@deepseek-ai/dsh`；
 * - 版本：`<bin> --version`（经 runner）；已验证钉住版本（F052 起 `0.2.2-rc.5`），其它版本照常可用但带告警，读不出即不可用；
 * - 私有 profile：`orkest-member-<所属 profile>`，不存在即 `--from-default-profile acp --dump-config` 创建；数据根补丁（0600）指向
 *   私有 profile 的 `data/`，恒为最后一个 `--patch`；
 * - 拉起前核验：缺省一律拒绝（T015 之前不存在「没核验也照常拉起」）——不可用、且**不拉起任何进程**；
 * - 目录：只读探测会话读 `configOptions`、逐个切模型读深度，从不发 `session/prompt`；读完回收进程、删掉私有数据根下的会话痕迹；
 *   列不出任何模型即不可用（原因可执行）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { DSH_NATIVE_DESCRIPTOR, DshNativeProfile, hostEntryOf, memberPathsOf } from '../src/index.ts'
import type { DshNativeProfileOptions } from '../src/index.ts'
import { DSH_SESSION_ID } from './support/dsh-shapes.ts'
import { ACCEPT_GATE, FakeDshRunner, dshSandbox } from './support/fake-dsh.ts'
import type { DshSandbox } from './support/fake-dsh.ts'

const OWNER = 'orkest'

function profileOf(box: DshSandbox, runner: FakeDshRunner, extra: Partial<DshNativeProfileOptions> = {}): DshNativeProfile {
  return new DshNativeProfile({ runner, owner: { name: OWNER, home: box.home }, entryInputs: { hostEntry: hostEntryOf(box.anchor), env: {}, node: '/usr/bin/node' }, gate: ACCEPT_GATE, ...extra })
}

async function withBox(fn: (box: DshSandbox, runner: FakeDshRunner) => Promise<void>): Promise<void> {
  const box = dshSandbox()
  try { await fn(box, new FakeDshRunner()) } finally { box.cleanup() }
}

test('描述符：dsh-native / dsh_native；steer 与 queue = false；rate_limits = false；两档绑定进程、严格档不支持；approvals_active 不声明', () => {
  const d = DSH_NATIVE_DESCRIPTOR
  assert.equal(d.id, 'dsh-native')
  assert.equal(d.protocolFamily, 'dsh_native')
  assert.deepEqual([d.capabilities.steer_followup, d.capabilities.queue_followup, d.capabilities.rate_limits, d.capabilities.approvals_active], [false, false, false, false])
  assert.deepEqual([d.capabilities.resume, d.capabilities.stop, d.capabilities.per_turn_model, d.capabilities.per_turn_effort], [true, true, true, true])
  assert.deepEqual(d.process_bound_tiers, ['standard', 'auto'])
  assert.deepEqual(d.unsupported_tiers, ['strict'])
})

test('宿主入口取 installAnchor 的 bin.dsh；不是 dsh CLI 的路径不认，原因可执行（missing_binary）', async () => {
  await withBox(async (box, runner) => {
    assert.equal(hostEntryOf(box.anchor), box.bin)
    assert.equal(hostEntryOf(join(box.root, 'nope.json')), undefined)
    const stray = join(box.root, 'stray.js')
    writeFileSync(stray, '')
    const probe = await profileOf(box, runner, { entryInputs: { hostEntry: stray, env: {}, node: '/usr/bin/node' } }).probe()
    assert.equal(probe.state, 'offline')
    assert.match(probe.offlineReason ?? '', /^missing_binary：找不到 dsh 入口.*dshBin.*DSH_BIN/u)
    assert.match(probe.offlineReason ?? '', /不属于 @deepseek-ai\/dsh/u)
    assert.equal(runner.runs.length + runner.spawns.length, 0, '找不到入口时不起任何进程')
  })
})

test('入口优先级：插件配置 dshBin > DSH_BIN > 宿主安装', async () => {
  await withBox(async (box, runner) => {
    const other = dshSandbox()
    try {
      await profileOf(box, runner, { dshBin: other.bin, entryInputs: { hostEntry: box.bin, env: { DSH_BIN: box.bin }, node: '/usr/bin/node' } }).probe()
      assert.equal(runner.runs[0]?.argv[1], other.bin)
      const r2 = new FakeDshRunner()
      await profileOf(box, r2, { entryInputs: { hostEntry: box.bin, env: { DSH_BIN: other.bin }, node: '/usr/bin/node' } }).probe()
      assert.equal(r2.runs[0]?.argv[1], other.bin)
    } finally { other.cleanup() }
  })
})

test('版本：钉住版本 0.2.2-rc.5 无告警；其它版本照常可用但带 incompatible_version 告警；读不出即不可用', async () => {
  await withBox(async (box, runner) => {
    const profile = profileOf(box, runner)
    const probe = await profile.probe()
    assert.equal(probe.state, 'online', probe.offlineReason)
    const info = await profile.runtimeInfo(probe)
    assert.deepEqual([info.cliVersion, info.versionWarning, info.cliPath], ['0.2.2-rc.5', undefined, box.bin])
    assert.deepEqual(runner.runs[0]?.argv, ['/usr/bin/node', box.bin, '--version'])
    runner.version = '0.2.3'
    const warned = await profile.runtimeInfo(await profile.probe())
    assert.equal(warned.state, 'online')
    assert.match(warned.versionWarning ?? '', /^incompatible_version：dsh 版本 0\.2\.3 超出已验证范围/u)
    runner.version = 'garbage'
    const down = await profile.probe()
    assert.equal(down.state, 'offline')
    assert.match(down.offlineReason ?? '', /^incompatible_version：读不出 dsh 版本/u)
  })
})

test('私有 profile：orkest-member-<所属>；不存在即以 --from-default-profile acp --dump-config 创建（同级临时 home 里建好再改名到位）；数据根补丁 0600、指向私有 data/', async () => {
  await withBox(async (box, runner) => {
    await profileOf(box, runner).probe()
    const paths = memberPathsOf(box.home, OWNER)
    assert.equal(paths.name, 'orkest-member-orkest')
    const create = runner.runs.find(r => r.argv.includes('--from-default-profile'))
    assert.deepEqual(create?.argv, ['/usr/bin/node', box.bin, '--profile', 'orkest-member-orkest', '--from-default-profile', 'acp', '--dump-config'])
    assert.match(create?.env?.['DSH_HOME'] ?? '', /\/profiles\/\.orkest-member-orkest\.orkest-staging-/u, 'F052 T033：在同级临时 home 里建，再改名到位')
    const patch = readFileSync(paths.rootsPatch, 'utf8')
    assert.match(patch, /- id: storage-json\n {2}config:\n {4}root: ".*\/profiles\/orkest-member-orkest\/data\/storages"/u)
    assert.match(patch, /- id: session-persistence-jsonl\n {2}config:\n {4}root: ".*\/profiles\/orkest-member-orkest\/data\/sessions"/u)
    assert.equal(statSync(paths.rootsPatch).mode & 0o777, 0o600)
    const again = new FakeDshRunner()
    await profileOf(box, again).probe()
    assert.equal(again.runs.some(r => r.argv.includes('--from-default-profile')), false, '已存在不再创建')
  })
})

test('私有 profile 起不来 / 读不到所属 profile：不可用，原因写明', async () => {
  await withBox(async (box, runner) => {
    runner.createCode = 2
    const probe = await profileOf(box, runner).probe()
    assert.equal(probe.state, 'offline')
    assert.match(probe.offlineReason ?? '', /^protocol：私有成员 profile 起不来：创建私有 profile orkest-member-orkest 失败（退出码 2：dsh: boom）/u)
    const orphan = await new DshNativeProfile({ runner: new FakeDshRunner(), entryInputs: { hostEntry: box.bin, env: {} } }).probe()
    assert.match(orphan.offlineReason ?? '', /读不到所属 dsh profile/u)
  })
})

test('拉起前核验缺省是真实核验（T015）：成员 dump 跑不通即不可用、原因写明，且不拉起任何 ACP 进程', async () => {
  await withBox(async (box, runner) => {
    const profile = new DshNativeProfile({ runner, owner: { name: OWNER, home: box.home }, entryInputs: { hostEntry: box.bin, env: {} } })
    runner.memberDumpCode = 3
    const probe = await profile.probe()
    assert.equal(probe.state, 'offline')
    assert.match(probe.offlineReason ?? '', /isolation：--dump-config 失败（退出码 3）/u)
    assert.equal(runner.spawns.length, 0)
    await assert.rejects(profile.prepareLaunch({ workspace: box.workspace }), /拉起前核验不通过：isolation：--dump-config 失败/u)
    assert.equal(runner.spawns.length, 0)
  })
})

test('核验输入与拉起完全相同：argv 带私有 profile、档位补丁（探测与缺省档 = 标准档）、数据根补丁在最后，env 的 DSH_HOME = 所属 profile 的 home', async () => {
  await withBox(async (box, runner) => {
    const checks: { argv: readonly string[]; env: Readonly<Record<string, string>>; purpose: string }[] = []
    const profile = profileOf(box, runner, { gate: { verify: async c => { checks.push(c); return { ok: true } } } })
    await profile.probe()
    const paths = memberPathsOf(box.home, OWNER)
    const expected = ['/usr/bin/node', box.bin, '--profile', 'orkest-member-orkest', '--patch', paths.tierPatch('standard'), '--patch', paths.rootsPatch]
    assert.deepEqual(checks[0]?.argv, expected)
    assert.equal(checks[0]?.purpose, 'probe')
    assert.deepEqual(runner.spawns[0]?.argv, expected, '探测进程与核验同一 argv')
    assert.equal(runner.spawns[0]?.env?.['DSH_HOME'], box.home)
    const plan = await profile.prepareLaunch({ workspace: box.workspace, callerEnv: { DSH_HOME: '/elsewhere', FOO: '1' } })
    assert.deepEqual(plan.argv, expected)
    assert.deepEqual([plan.env['DSH_HOME'], plan.env['FOO']], [box.home, '1'], 'DSH_HOME 最后合并，调用方顶不掉')
    assert.deepEqual(checks.at(-1)?.argv, plan.argv)
    assert.equal(checks.at(-1)?.purpose, 'member')
  })
})

test('provider 可列：只读探测读回执与逐个切模型的深度；runtimeInfo 给 <provider>/<model> 目录、深度与缺省模型；不发对话、回收进程、删会话痕迹', async () => {
  await withBox(async (box, runner) => {
    const paths = memberPathsOf(box.home, OWNER)
    const planted: string[] = []
    runner.efforts = { 'fake-probe/fake-model': ['', 'low', 'high'], 'deepseek-official/deepseek-v4-pro': ['', 'high'] }
    let closedWhileAlive: boolean | undefined
    runner.onSpawn = proc => { proc.handlers.set('session/close', m => { closedWhileAlive = proc.terminated === 0 && (m.params as { sessionId?: string }).sessionId === DSH_SESSION_ID; return {} }) }
    runner.onProbeSession = (spec, id) => {
      assert.equal(spec.cwd, paths.probeCwd, '探测会话开在私有 profile 的专用目录')
      const dir = join(paths.sessionsRoot, 'encoded-probe-cwd', id)
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'session.v4.jsonl.zstd'), 'x')
      const cache = join(paths.storagesRoot, 'session_projcache', 'sessions')
      mkdirSync(cache, { recursive: true })
      writeFileSync(join(cache, `${id}.json`), '{}')
      planted.push(dir, join(cache, `${id}.json`))
    }
    const profile = profileOf(box, runner)
    const probe = await profile.probe()
    assert.equal(probe.state, 'online', probe.offlineReason)
    const info = await profile.runtimeInfo(probe)
    assert.deepEqual(info.availableModels, ['fake-probe/fake-model', 'deepseek-official/deepseek-flash', 'deepseek-official/deepseek-v4-pro'])
    assert.deepEqual(info.modelEfforts, { 'fake-probe/fake-model': { efforts: ['low', 'high'] }, 'deepseek-official/deepseek-v4-pro': { efforts: ['high'] } })
    assert.equal(info.defaultModel, 'fake-probe/fake-model')
    assert.deepEqual(info.catalog, { state: 'verified' })
    assert.equal(info.rateLimits, undefined)
    const proc = runner.spawns[0]!.proc
    assert.deepEqual(proc.requests('session/set_config_option').map(r => (r.params as { value: string }).value), [JSON.stringify(['deepseek-official', 'deepseek-flash']), JSON.stringify(['deepseek-official', 'deepseek-v4-pro'])])
    assert.equal(proc.requests('session/prompt').length, 0, '只读探测发不出对话')
    assert.equal(proc.requests('session/close').length, 1, '读完先发 session/close（DQ-003）')
    assert.equal(closedWhileAlive, true, 'session/close 在结束进程之前、带探测会话 id')
    assert.ok(proc.terminated > 0, '读完回收进程')
    assert.equal(planted.length, 2)
    for (const p of planted) assert.equal(existsSync(p), false, `删掉探测会话痕迹：${p}`)
  })
})

test('列不出任何 provider 的模型：不可用，原因写「在 dsh 设置里配置 provider」；探测出错：不可用、目录未知', async () => {
  await withBox(async (box, runner) => {
    runner.providers = []
    const probe = await profileOf(box, runner).probe()
    assert.equal(probe.state, 'offline')
    assert.match(probe.offlineReason ?? '', /列不出任何 provider 的模型：在 dsh 设置里配置 provider/u)
    const broken = new FakeDshRunner()
    broken.onSpawn = proc => { proc.handlers.set('session/new', () => ({ __error: { code: -32603, message: 'boom' } })) }
    const profile = profileOf(box, broken)
    const failed = await profile.probe()
    assert.equal(failed.state, 'offline')
    assert.match(failed.offlineReason ?? '', /^protocol：读私有 profile 的模型目录失败/u)
    assert.equal((await profile.runtimeInfo(failed)).state, 'offline')
    assert.ok(broken.spawns[0]!.proc.terminated > 0, '失败也回收进程')
  })
})
