/**
 * F041 T014 [TEST] / T015 / FR-006 / AC-006 / NFR-003 —— 拉起前隔离核验与严格档运行期闸（design §2.3「核验」「输入清点」、§4、§7 FR-006 表、#50）。
 *
 * 核验用真实的 `createIsolationGate`，dump 回放真实 dsh 的 `--dump-config` 夹具（`tests/fixtures/`；F052 T031 起是 0.2.2-rc.5 重采的）：
 * - 用与拉起完全相同的 argv 加 `--dump-config`；启用行集合与入库快照**完全相等**（多一行、少一行都不可用，写出差集）；
 * - 安全相关行的生效配置等于期望（home 级补丁层能改已有行的配置、行 id 看不出）：原因只写配置路径，不写值；
 * - 核验期间与拉起前后补丁文件被改即不建会话；严格档不支持（F052：快照不收、拉起入口先拒）；
 * - `<DSH_HOME>/settings.yaml` 仍在（尚未导入）即不拉起，只读判定、不跑 dump；dsh 版本不在快照里即不可用；
 * - provider 路由每次从所属 profile 同步（只含非机密字段，写了字面密钥的 provider 只跳过它并写原因）；dump 输出不落日志、不落盘。
 * F041 的严格档 hook 文件核对与运行期闸（`round2-doc003-strict-*` 证据回放）随严格档删除（F052 T035）。
 */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync, appendFileSync } from 'node:fs'
import { join } from 'node:path'

import type { ExecutorEvent } from '@qiaozhi/orkest-contracts'

import { DISABLED_ROWS, LITERAL_KEY_REASON, SETTINGS_PENDING_REASON, createDshNativeAdapter, createIsolationGate, loadRowsSnapshot, memberPathsOf, routesOf, parseDump } from '../src/index.ts'
import type { DshNativeAdapterHandle } from '../src/index.ts'
import { drain, waitFor } from '../../executor-acp/tests/support/fake-agent.ts'
import { FakeDshRunner, dshSandbox, fixture } from './support/fake-dsh.ts'
import type { DshSandbox } from './support/fake-dsh.ts'

const boxes: DshSandbox[] = []
const handles: DshNativeAdapterHandle[] = []
after(async () => { await Promise.all(handles.map(h => h.disposeProcesses())); for (const b of boxes) b.cleanup() })

/** 缺省装配（不注入核验 = 真实核验）。 */
function setup(runner = new FakeDshRunner()): { box: DshSandbox; handle: DshNativeAdapterHandle; runner: FakeDshRunner } {
  const box = dshSandbox()
  boxes.push(box)
  const handle = createDshNativeAdapter({ runner, owner: { name: 'orkest', home: box.home }, entryInputs: { hostEntry: box.bin, env: {}, node: '/usr/bin/node' }, timeouts: { turnIdleMs: 30_000 } })
  handles.push(handle)
  return { box, handle, runner }
}

const memberDumps = (runner: FakeDshRunner) => runner.dumps.filter(d => d[d.indexOf('--profile') + 1]?.startsWith('orkest-member-') === true)

test('快照（F052 T031）：只有钉住版本 0.2.2-rc.5 一个键、标准 / 自动两档（无严格档），两档行集合相同；agent-instructions 启用；关闭名单、schedule / session-reference 行与严格档 hook 行不在；安全行配置含 tool-fs', () => {
  const all = loadRowsSnapshot()
  assert.deepEqual(Object.keys(all), ['0.2.2-rc.5'], '0.2.1-alpha.1 键已删（spec 不变量 2：只有一个 dsh 版本）')
  const snap = all['0.2.2-rc.5']
  assert.ok(snap)
  assert.deepEqual(snap.auto, snap.standard)
  assert.equal((snap as unknown as Record<string, unknown>)['strict'], undefined, '严格档对 dsh 原生不支持（FR-011），快照不收')
  assert.equal(snap.standard['agent-instructions'], '@deepseek-ai/dsh-agent-instructions')
  for (const id of [...DISABLED_ROWS, 'session-reference', 'schedule', 'hooks-claude-code']) assert.equal(id in snap.standard, false, id)
  for (const id of ['tool-working-directory', 'agent-team', 'tool-agent-team']) assert.equal(DISABLED_ROWS.includes(id), true, `${id} 在关闭名单里`)
  assert.equal(DISABLED_ROWS.includes('tool-subagent-list-agents'), false, '上游已删的行不留死补丁')
  assert.equal(DISABLED_ROWS.includes('working-directory'), false, 'tool-bash 依赖 working-directory，不关')
  assert.equal('fake-model' in snap.standard, false, 'provider 的模型列表项不是行（Round 2 探针脚本的误读已去掉）')
  assert.deepEqual(snap.config['tool-fs'], { applyPatch: false }, 'tool-fs 进安全行比对（apply_patch 上游缺省关闭）')
})

test('标准 / 自动两档拉起前核验通过（真实 dsh 0.2.2 dump 夹具）：dump 与拉起同一 argv 加 --dump-config；探测在线、组合可派', async () => {
  const { box, handle, runner } = setup()
  const probe = await handle.profile.probe()
  assert.equal(probe.state, 'online', probe.offlineReason)
  for (const tier of ['standard', 'auto'] as const) {
    const session = await handle.adapter.open({ executionId: `exe_${tier}`, workspace: box.workspace, prompt: 'x', approvalTier: tier })
    const spawned = runner.spawns.at(-1)!
    assert.deepEqual(memberDumps(runner).at(-1), [...spawned.argv.slice(2), '--dump-config'], `${tier}：核验与拉起同一 argv`)
    await waitFor(() => spawned.proc.requests('session/prompt').length === 1)
    spawned.proc.respond('session/prompt', { stopReason: 'end_turn' })
    await session.dispose()
  }
})

test('启用行集合与快照不等即不可用：多一行（日用 profile 植入的 MCP 行 / 被打开的子 agent 行）、少一行都写出差集，不拉起', async () => {
  const cases: [string, (t: string) => string, RegExp][] = [
    ['植入行', t => `${t}\n- id: mcp-planted\n  name: '@x/planted-mcp'\n`, /多了 mcp-planted/u],
    ['打开子 agent', t => t.replace(/(- id: tool-subagent\n(?: {2}.*\n)*?) {2}disabled: true\n/u, '$1'), /多了 tool-subagent/u],
    ['少了 agent-instructions', t => t.replace(/- id: agent-instructions\n {2}name: .*\n/u, '- id: agent-instructions\n  name: x\n  disabled: true\n'), /少了 agent-instructions/u],
  ]
  for (const [label, edit, reason] of cases) {
    const runner = new FakeDshRunner()
    runner.memberDumpEdit = edit
    const { box, handle } = setup(runner)
    const probe = await handle.profile.probe()
    assert.equal(probe.state, 'offline', label)
    assert.match(probe.offlineReason ?? '', reason, label)
    assert.equal(runner.spawns.length, 0, `${label}：探测进程也不拉起`)
    await assert.rejects(handle.adapter.open({ executionId: 'exe_x', workspace: box.workspace, prompt: 'x' }), (e: unknown) => (e as { code?: string }).code === 'protocol' && reason.test((e as Error).message), `${label}：拉起前核验不通过报 protocol（与 OpenCode 2.x 隔离预检同口径，不是 not_deliverable / incompatible_version）`)
    assert.equal(runner.spawns.length, 0, `${label}：成员进程不拉起`)
  }
})

test('home 级补丁层改写安全相关行（行 id 不变）即不可用：原因写配置路径、不写值', async () => {
  const cases: [string, (t: string) => string, RegExp][] = [
    ['approval.policy', t => t.replace(/(- id: approval\n {2}name: .*\n {2}config:\n {4}policy: )ask/u, '$1SECRETISH_never'), /approval\.policy/u],
    ['bash-sandbox', t => t.replace(/(- id: bash-sandbox\n(?: {2}.*\n)*? {4}timeoutMs: )60000/u, (_m, head: string) => `${head}9999999`), /bash-sandbox\.timeoutMs/u],
    ['sandbox-policy', t => t.replace('mode: workspace-write', 'mode: danger-full-access'), /sandbox-policy\.mode/u],
    ['数据根', t => t.replace(/(- id: storage-json\n {2}name: .*\n {2}config:\n {4}root: )>-\n\s+\S+/u, '$1/elsewhere/shared'), /storage-json\.root/u],
    ['provider 路由', t => t.replace('apiKeyEnv: FAKE_PROBE_KEY', 'apiKeyEnv: OTHER_KEY'), /llm-pi-ai\.providers/u],
    ['acp 缺省', t => t.replace(/(- id: acp\n(?: {2}.*\n)*? {4}provider: )fake-probe/u, '$1leaky'), /acp\.provider/u],
  ]
  for (const [label, edit, reason] of cases) {
    const runner = new FakeDshRunner()
    runner.memberDumpEdit = edit
    const { handle } = setup(runner)
    const probe = await handle.profile.probe()
    assert.equal(probe.state, 'offline', label)
    assert.match(probe.offlineReason ?? '', reason, label)
    assert.doesNotMatch(probe.offlineReason ?? '', /SECRETISH|9999999|danger-full-access|elsewhere|OTHER_KEY|leaky/u, `${label}：原因不带配置值`)
  }
})

test('F052 T031：home 级补丁层打开 tool-working-directory / 改 tool-fs 的配置（真实 dsh 0.2.2 dump，行 id 与包名不变）即不可用，不拉起', async () => {
  const cases: [string, RegExp][] = [
    ['working-directory-on', /启用行集合与快照.*多了 tool-working-directory/u],
    ['tool-fs-apply-patch', /安全相关行的生效配置与期望不等.*tool-fs\.applyPatch/u],
  ]
  for (const [label, reason] of cases) {
    const runner = new FakeDshRunner()
    const { box, handle } = setup(runner)
    runner.memberDumpEdit = () => fixture(`member-dump-standard-home-${label}.yml`, box.home)
    const probe = await handle.profile.probe()
    assert.equal(probe.state, 'offline', label)
    assert.match(probe.offlineReason ?? '', reason, label)
    assert.doesNotMatch(probe.offlineReason ?? '', /true|false/u, `${label}：原因不带配置值`)
    await assert.rejects(handle.adapter.open({ executionId: `exe_${label}`, workspace: box.workspace, prompt: 'x' }), (e: unknown) => (e as { code?: string }).code === 'protocol' && reason.test((e as Error).message), label)
    assert.equal(runner.spawns.length, 0, `${label}：成员与探测进程都不拉起`)
  }
})

test('严格档（F052 T031 / T035）：0.2.2 快照没有严格档 → 核验不过、不跑 dump；拉起入口更早以 unsupported 拒绝（不探测、不核验、不拉起）', async () => {
  const { box, handle, runner } = setup()
  await handle.profile.probe()
  const paths = memberPathsOf(box.home, 'orkest')
  const gate = createIsolationGate(spec => runner.run(spec))
  const routes = routesOf(parseDump(fixture('owner-dump.yml', box.home)))
  const argv = ['/usr/bin/node', box.bin, '--profile', paths.name, '--patch', paths.tierPatch('strict'), '--patch', paths.rootsPatch]
  const check = { argv, env: { DSH_HOME: box.home }, tier: 'strict' as const, purpose: 'member' as const, version: '0.2.2-rc.5', paths, routes }
  const before = memberDumps(runner).length
  assert.match((await gate.verify(check) as { reason?: string }).reason ?? '', /快照没有 strict 档：该档不拉起成员/u, '核验本身也不放行严格档（第二道）')
  assert.equal(memberDumps(runner).length, before, '不跑 dump')
  const spawned = runner.spawns.length
  await assert.rejects(handle.adapter.open({ executionId: 'exe_s', workspace: box.workspace, prompt: 'x', approvalTier: 'strict' }), (e: unknown) => (e as { code?: string }).code === 'unsupported' && /不支持严格档/u.test((e as Error).message))
  assert.deepEqual([runner.spawns.length, memberDumps(runner).length], [spawned, before], '成员进程不拉起、不核验')
})

test('拉起后复核：拉起前后补丁 / hook 文件被改即不建会话（握手后、session/new 之前），进程回收', async () => {
  const runner = new FakeDshRunner()
  const { box, handle } = setup(runner)
  await handle.profile.probe()
  const paths = memberPathsOf(box.home, 'orkest')
  runner.onSpawn = () => { appendFileSync(paths.tierPatch('standard'), '# changed after verify\n') }
  const session = await handle.adapter.open({ executionId: 'exe_rc', workspace: box.workspace, prompt: 'x', approvalTier: 'standard' })
  const events: ExecutorEvent[] = drain(session.events)
  const proc = runner.spawns.at(-1)!.proc
  await waitFor(() => events.some(e => e.kind === 'error'))
  const failure = events.find(e => e.kind === 'error') as { code?: string; message?: string }
  assert.match(failure.message ?? '', /拉起前后补丁文件被改动（orkest-tier-standard\.patch\.yml）/u)
  assert.equal(failure.code, 'protocol', '拉起后复核不通过是隔离失败（protocol），不是 agent 身份不符的 incompatible_version')
  assert.equal(proc.requests('session/new').length, 0, '不建会话')
  await waitFor(() => proc.terminated > 0)
})

test('<DSH_HOME>/settings.yaml 仍在（尚未导入）→ 不拉起；只读判定：不跑成员 dump、文件原样', async () => {
  const runner = new FakeDshRunner()
  const { box, handle } = setup(runner)
  writeFileSync(join(box.home, 'settings.yaml'), 'legacy: true\n')
  const probe = await handle.profile.probe()
  assert.equal(probe.state, 'offline')
  assert.match(probe.offlineReason ?? '', new RegExp(SETTINGS_PENDING_REASON.slice(0, 20).replace(/[.*+?^${}()|[\]\\/]/gu, '\\$&'), 'u'))
  assert.match(probe.offlineReason ?? '', /请先启动一次日用 Orkest/u)
  assert.equal(memberDumps(runner).length, 0)
  assert.equal(runner.spawns.length, 0)
  assert.equal(readFileSync(join(box.home, 'settings.yaml'), 'utf8'), 'legacy: true\n')
  assert.equal(existsSync(join(box.home, 'settings.yaml.imported')), false)
})

test('dsh 版本不在期望行集合快照里 → 不可用（与版本范围告警分开）', async () => {
  const runner = new FakeDshRunner()
  runner.version = '0.2.1-alpha.1'
  const { handle } = setup(runner)
  const probe = await handle.profile.probe()
  assert.equal(probe.state, 'offline')
  assert.match(probe.offlineReason ?? '', /dsh 0\.2\.1-alpha\.1 不在期望行集合快照里（expected-rows\.json 只有 0\.2\.2-rc\.5）/u, '旧版本键已删：0.2.1 不再拉起')
})

test('provider 路由每次拉起前从所属 profile 同步：只含非机密字段；写了字面密钥的 provider 只跳过它并写原因；私有 profile 补丁层不同才重写', async () => {
  const { box, handle, runner } = setup()
  const probe = await handle.profile.probe()
  assert.equal(probe.state, 'online', probe.offlineReason)
  const paths = memberPathsOf(box.home, 'orkest')
  const patch = readFileSync(paths.profilePatch, 'utf8')
  assert.match(patch, /fake-probe:/u)
  assert.match(patch, /apiKeyEnv: FAKE_PROBE_KEY/u)
  assert.doesNotMatch(patch, /leaky|sk-literal/u, '带字面密钥的 provider 不进私有 profile')
  assert.equal(statSync(paths.profilePatch).mode & 0o777, 0o600)
  const info = await handle.profile.runtimeInfo(probe)
  assert.deepEqual(info.executorNotes?.length, 1)
  assert.match(info.executorNotes?.[0] ?? '', new RegExp(`跳过 provider leaky：${LITERAL_KEY_REASON.slice(0, 12)}`, 'u'))
  assert.equal(info.userMcpNote, undefined, '跳过的 provider 不借 userMcpNote（它会把组合标成「用户 MCP 不可用」）')
  const owners = () => runner.dumps.filter(d => d[d.indexOf('--profile') + 1] === 'orkest').length
  const before = owners()
  const mtime = statSync(paths.profilePatch).mtimeMs
  const session = await handle.adapter.open({ executionId: 'exe_p', workspace: box.workspace, prompt: '' })
  assert.equal(owners(), before + 1, '每次拉起前同步一次')
  assert.equal(statSync(paths.profilePatch).mtimeMs, mtime, '内容相同不重写')
  await session.dispose()
})

test('dump 输出只在内存里解析：不写日志、不落盘', async () => {
  const runner = new FakeDshRunner()
  runner.memberDumpEdit = t => t.replace(/(- id: session-title\n {2}name: .*\n {2}config:\n)/u, '$1    marker: DUMP_ONLY_MARKER_7f3a\n')
  const logged: string[] = []
  const methods = ['log', 'info', 'warn', 'error', 'debug'] as const
  const saved = methods.map(m => console[m])
  for (const m of methods) console[m] = (...args: unknown[]) => { logged.push(args.map(String).join(' ')) }
  try {
    const { box, handle } = setup(runner)
    const probe = await handle.profile.probe()
    assert.equal(probe.state, 'online', probe.offlineReason)
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(d => (d.isDirectory() ? files(join(dir, d.name)) : [join(dir, d.name)]))
    for (const file of files(box.root)) assert.doesNotMatch(readFileSync(file, 'utf8'), /DUMP_ONLY_MARKER/u, file)
  } finally {
    methods.forEach((m, i) => { console[m] = saved[i] as never })
  }
  assert.equal(logged.some(l => l.includes('DUMP_ONLY_MARKER')), false)
})

test('字面密钥跳过的原因只指向 dsh 凭据，不建议环境变量（成员进程读不到启动环境变量）', () => {
  assert.match(LITERAL_KEY_REASON, /\.credentials\.yaml/u)
  assert.doesNotMatch(LITERAL_KEY_REASON, /或环境变量/u)
})
