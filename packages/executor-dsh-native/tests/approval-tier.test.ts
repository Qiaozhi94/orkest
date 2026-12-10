/**
 * F041 T010 [TEST] / T011 / FR-004 / AC-004 —— 审批档映射与档位冻结透传（design §4「审批」「换档语义」、DQ-004、#27）；
 * F052 T035（`FR-011`, `AC-008`）：严格档不支持（`hooks-claude-code` 被 dsh 0.2.2 挪进 experimental，Q-002）。
 *
 * - 档位 → 拉起参数：每次拉起写一份档位补丁（`--patch`，排在数据根补丁之前）：标准 `approval.policy = ask`、自动 `never`；
 *   两档沙箱都是 `workspace-write`（工作区 = 进程 cwd）；不插任何 hook 行；
 * - 严格档 fail closed：描述报 `unsupported_tiers: ['strict']` 与原因（Core 置灰 / `tier_unsupported`）；拉起入口收到 strict 即抛
 *   `unsupported`，不探测、不写文件、不拉起；`tierPatchOf` / `writeLaunchFiles` 收到 strict 抛错；
 * - 冻结透传：档位来自交付时冻结的值（经执行器共享层的 start / 接管），续派换档不重拉起——两档都绑定进程（`process_bound_tiers`），
 *   换档按 F018 §5.5 提示「当前进程仍按旧策略」、下次拉起生效；
 * - 审批转交：`request_permission` → 审批卡（只有允许一次 / 拒绝；「总是允许」若出现即置灰写原因），应答回 dsh 的 optionId；
 * - `approvals_active` 由探测给出（拉起前核验通过才为 true），各档已知例外文案随描述符交给成员卡（F018 IR-002）。
 */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'

import { Context } from '@deepseek-ai/cordis'
import type { ExecutorEvent } from '@qiaozhi/orkest-contracts'
import { parse } from 'yaml'

import { DSH_NATIVE_DESCRIPTOR, JS_TAG, JsExpr, PERSISTENT_APPROVAL_UNAVAILABLE, STRICT_UNSUPPORTED_REASON, approvalConfigOf, createDshNativeAdapter, memberPathsOf, tierPatchOf, writeLaunchFiles } from '../src/index.ts'
import type { DshNativeAdapterHandle, MemberLaunchCheck } from '../src/index.ts'
import { drain, waitFor } from '../../executor-acp/tests/support/fake-agent.ts'
import type { FakeAcpProcess } from '../../executor-acp/tests/support/fake-agent.ts'
import { ExecutorRegistry } from '../../executor-shared/src/registry.ts'
import { fakeStore } from '../../executor-shared/tests/support/registry-harness.ts'
import { DSH_PERMISSION_OPTIONS, DSH_SESSION_ID } from './support/dsh-shapes.ts'
import { FakeDshRunner, dshSandbox } from './support/fake-dsh.ts'

const box = dshSandbox()
const handles: DshNativeAdapterHandle[] = []
after(async () => { await Promise.all(handles.map(h => h.disposeProcesses())); box.cleanup() })
const paths = memberPathsOf(box.home, 'orkest')

function adapterOf(runner = new FakeDshRunner()): { handle: DshNativeAdapterHandle; runner: FakeDshRunner; checks: MemberLaunchCheck[] } {
  const checks: MemberLaunchCheck[] = []
  const gate = { verify: async (check: MemberLaunchCheck) => { checks.push(check); return { ok: true as const } } }
  const handle = createDshNativeAdapter({ runner, owner: { name: 'orkest', home: box.home }, entryInputs: { hostEntry: box.bin, env: {}, node: '/usr/bin/node' }, gate, timeouts: { turnIdleMs: 30_000 } })
  handles.push(handle)
  return { handle, runner, checks }
}

const memberProc = (runner: FakeDshRunner): FakeAcpProcess => { const s = runner.spawns.at(-1); assert.ok(s); return s.proc }

/** 档位补丁（YAML，`!!js` 原样）。 */
function tierPatch(tier: 'standard' | 'auto'): unknown[] {
  return parse(readFileSync(paths.tierPatch(tier), 'utf8'), { customTags: [JS_TAG] }) as unknown[]
}

test('两档 → 档位补丁（数据根补丁恒在最后）：标准 policy = ask、自动 = never；沙箱 workspace-write、工作区 = 进程 cwd；不插 hook 行', async () => {
  for (const tier of ['standard', 'auto'] as const) {
    const { handle, runner, checks } = adapterOf()
    const session = await handle.adapter.open({ executionId: `exe_${tier}`, workspace: box.workspace, prompt: 'x', approvalTier: tier })
    const spawned = runner.spawns.at(-1)!
    assert.deepEqual(spawned.argv, ['/usr/bin/node', box.bin, '--profile', 'orkest-member-orkest', '--patch', paths.tierPatch(tier), '--patch', paths.rootsPatch], `${tier}：档位补丁在前、数据根补丁最后`)
    assert.deepEqual(checks.at(-1)?.argv, spawned.argv, '核验的 argv 与拉起完全相同')
    assert.equal(checks.at(-1)?.tier, tier)
    const rows = tierPatch(tier) as { id?: string; config?: Record<string, unknown>; insert?: { id: string; name: string; config: { configPath: string } }[] }[]
    assert.deepEqual(rows.find(r => r.id === 'approval')?.config, { policy: tier === 'auto' ? 'never' : 'ask' })
    const sandbox = rows.find(r => r.id === 'sandbox-policy')?.config
    assert.equal(sandbox?.['mode'], 'workspace-write')
    assert.ok(sandbox?.['workspaceRoot'] instanceof JsExpr && sandbox['workspaceRoot'].source === 'process.cwd()', '工作区 = 进程 cwd（派工目录）')
    assert.deepEqual(rows.flatMap(r => r.insert ?? []), [], `${tier}：不挂 hook 层`)
    assert.deepEqual(rows.map(r => r.id), ['approval', 'sandbox-policy'])
    assert.equal(statSync(paths.tierPatch(tier)).mode & 0o777, 0o600)
    await session.dispose()
  }
})

test('F052 T035：严格档不支持——描述报 unsupported_tiers 与原因；拉起入口收到 strict 即 unsupported（不探测、不核验、不写文件、不拉起）；补丁生成收到 strict 抛错', async () => {
  assert.deepEqual(DSH_NATIVE_DESCRIPTOR.unsupported_tiers, ['strict'])
  assert.deepEqual(DSH_NATIVE_DESCRIPTOR.unsupported_tier_reasons, { strict: STRICT_UNSUPPORTED_REASON })
  assert.equal(STRICT_UNSUPPORTED_REASON, '严格档依赖的 hook 插件已被 dsh 挪进 experimental')
  const { handle, runner, checks } = adapterOf()
  const before = existsSync(paths.dir) ? readdirSync(paths.dir).sort() : []
  const runs = runner.runs.length
  await assert.rejects(handle.adapter.open({ executionId: 'exe_s1', workspace: box.workspace, prompt: 'x', approvalTier: 'strict' }), (e: unknown) => (e as { code?: string }).code === 'unsupported' && /dsh 原生成员不支持严格档：严格档依赖的 hook 插件已被 dsh 挪进 experimental/u.test((e as Error).message))
  assert.deepEqual([runner.spawns.length, checks.length, runner.runs.length], [0, 0, runs], '不拉起、不核验、不探测')
  assert.deepEqual(existsSync(paths.dir) ? readdirSync(paths.dir).sort() : [], before, '不写档位补丁、不写 hook 文件')
  assert.throws(() => tierPatchOf('strict'), /不支持严格档/u)
  assert.throws(() => approvalConfigOf('strict'), /不支持严格档/u)
  await assert.rejects(writeLaunchFiles(paths, 'strict'), /不支持严格档/u)
  assert.equal(existsSync(paths.tierPatch('strict')), false)
  assert.doesNotMatch(tierPatchOf('standard') + tierPatchOf('auto'), /hooks-claude-code/u)
})

test('档位冻结透传（#27）：执行器共享层带来的档位决定拉起参数并写 launch_approval_tier；续派换档不重拉起；接管按调用方给的档位拉起', async () => {
  const { handle, runner, checks } = adapterOf()
  const store = fakeStore()
  const registry = new ExecutorRegistry({
    runtimeId: 'local',
    parentCtx: new Context(),
    agents: { register: () => () => undefined },
    sessions: { create: id => ({ id, header: { id, version: 1, cwd: null }, snapshotEvents: () => [], append: () => undefined }) },
    store,
    persistence: { async create() { return { async append() {}, async flush() {}, async close() {} } }, async flush() {} },
    now: () => 1_700_000_000_000,
    newId: () => 'svc',
  })
  registry.register(handle.adapter as never)
  await assert.rejects(registry.start({ executorId: 'dsh-native', workspace: box.workspace, prompt: '实现', sessionId: 's0', executionId: 'exe_f0', approvalTier: 'strict' }), (e: unknown) => /dsh 原生成员不支持严格档/u.test((e as Error).message), 'F052：经共享层的严格档也被拉起入口拒绝（共享层把非失败分类码归为 protocol，原因原样保留）')
  assert.equal(runner.spawns.filter(sp => sp.cwd !== paths.probeCwd).length, 0, '成员进程不拉起（只读探测进程不算）')
  await registry.start({ executorId: 'dsh-native', workspace: box.workspace, prompt: '实现', sessionId: 's1', executionId: 'exe_f1', approvalTier: 'standard' })
  const proc = memberProc(runner)
  await waitFor(() => proc.requests('session/prompt').length === 1)
  assert.equal(runner.spawns.at(-1)?.argv.includes(paths.tierPatch('standard')), true)
  assert.equal(checks.at(-1)?.tier, 'standard')
  proc.respond('session/prompt', { stopReason: 'end_turn' })
  await waitFor(() => (store.records.get('s1') as { launch_approval_tier?: string } | undefined)?.launch_approval_tier === 'standard')
  const spawns = runner.spawns.length
  await registry.continue({ sessionId: 's1', prompt: '续派换成自动档', executionId: 'exe_f2', approvalTier: 'auto' })
  await waitFor(() => proc.requests('session/prompt').length === 2)
  assert.equal(runner.spawns.length, spawns, '两档都绑定进程：续派换档不重拉起')
  assert.equal((store.records.get('s1') as { launch_approval_tier?: string }).launch_approval_tier, 'standard', '启动档不变：Core 据此提示「当前进程仍按旧策略」')
  proc.respond('session/prompt', { stopReason: 'end_turn' })

  const resumed = await handle.adapter.open({ executionId: 'exe_f3', workspace: box.workspace, prompt: '', resumeSessionId: DSH_SESSION_ID, approvalTier: 'auto' })
  assert.equal(runner.spawns.at(-1)?.argv.includes(paths.tierPatch('auto')), true, '接管 / 复活按冻结的档位拉起')
  await resumed.dispose()
})

test('审批转交：request_permission → 审批卡（允许一次 / 拒绝）；「总是允许」若出现即置灰写原因；应答回 dsh 的 optionId', async () => {
  const { handle, runner } = adapterOf()
  const session = await handle.adapter.open({ executionId: 'exe_a1', workspace: box.workspace, prompt: '跑命令', approvalTier: 'standard' })
  const events: ExecutorEvent[] = drain(session.events)
  const proc = memberProc(runner)
  await waitFor(() => proc.requests('session/prompt').length === 1)
  proc.update({ sessionUpdate: 'tool_call', toolCallId: 'call_1', title: 'bash', status: 'in_progress', rawInput: { command: 'echo HI' } }, DSH_SESSION_ID)
  const allowed = proc.request('session/request_permission', { sessionId: DSH_SESSION_ID, toolCall: { toolCallId: 'call_1' }, options: DSH_PERMISSION_OPTIONS })
  await waitFor(() => events.some(e => e.kind === 'approval_request'))
  const card = events.find(e => e.kind === 'approval_request') as unknown as { requestId: string; options: { kind: string; unavailable?: string }[]; subject?: { tool?: string } }
  assert.deepEqual(card.options.map(o => o.kind), ['allow_once', 'reject_once'])
  assert.equal(card.subject?.tool, 'bash')
  await session.approve({ requestId: card.requestId, decision: 'allow' })
  assert.deepEqual((await allowed).result, { outcome: { outcome: 'selected', optionId: 'allow-once' } })
  proc.update({ sessionUpdate: 'tool_call', toolCallId: 'call_2', title: 'write', status: 'in_progress', rawInput: { path: 'w.txt' } }, DSH_SESSION_ID)
  const denied = proc.request('session/request_permission', { sessionId: DSH_SESSION_ID, toolCall: { toolCallId: 'call_2' }, options: [...DSH_PERMISSION_OPTIONS, { optionId: 'always', name: 'Always', kind: 'allow_always' }] })
  await waitFor(() => events.filter(e => e.kind === 'approval_request').length === 2)
  const second = events.filter(e => e.kind === 'approval_request')[1] as unknown as { requestId: string; options: { kind: string; unavailable?: string }[] }
  assert.equal(second.options.find(o => o.kind === 'allow_always')?.unavailable, PERSISTENT_APPROVAL_UNAVAILABLE)
  assert.match(PERSISTENT_APPROVAL_UNAVAILABLE, /^dsh 不支持总是允许：/u)
  await session.approve({ requestId: second.requestId, decision: 'deny' })
  assert.deepEqual((await denied).result, { outcome: { outcome: 'selected', optionId: 'reject-once' } })
  proc.respond('session/prompt', { stopReason: 'end_turn' })
  await session.dispose()
})

test('标准 / 自动档不挂运行期闸：工作区内写入本就不问，结果帧照常（F041 的严格档运行期闸随严格档删除，F052）', async () => {
  for (const tier of ['standard', 'auto'] as const) {
    const { handle, runner } = adapterOf()
    const session = await handle.adapter.open({ executionId: `exe_g_${tier}`, workspace: box.workspace, prompt: '写文件', approvalTier: tier })
    const events: ExecutorEvent[] = drain(session.events)
    const proc = memberProc(runner)
    await waitFor(() => proc.requests('session/prompt').length === 1)
    proc.update({ sessionUpdate: 'tool_call', toolCallId: 'call_w', title: 'write', status: 'in_progress', rawInput: { path: 'w.txt' } }, DSH_SESSION_ID)
    proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 'call_w', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'Created file' } }] }, DSH_SESSION_ID)
    await waitFor(() => events.some(e => e.kind === 'tool_result'))
    proc.respond('session/prompt', { stopReason: 'end_turn' })
    await waitFor(() => events.some(e => e.kind === 'turn_completed'))
    assert.equal(events.some(e => e.kind === 'error'), false, `${tier}：工作区内写入本就不问，不挂闸`)
    assert.equal(proc.terminated, 0)
    await session.dispose()
  }
})

test('approvals_active 由探测给出：在线且拉起前核验通过才为 true；核验不过为 false 并写原因（不声明）', async () => {
  assert.equal(DSH_NATIVE_DESCRIPTOR.capabilities.approvals_active, false, '描述符不声明')
  const { handle } = adapterOf()
  const probe = await handle.profile.probe()
  assert.equal(probe.state, 'online', probe.offlineReason)
  assert.equal(probe.capabilities.approvals_active, true)
  assert.match(probe.reasons.approvals_active ?? '', /拉起前核验通过/u)
  const runner = new FakeDshRunner()
  const refused = createDshNativeAdapter({ runner, owner: { name: 'orkest', home: box.home }, entryInputs: { hostEntry: box.bin, env: {}, node: '/usr/bin/node' }, gate: { verify: async () => ({ ok: false, reason: 'isolation：启用行集合多了 subagent' }) } })
  handles.push(refused)
  const down = await refused.profile.probe()
  assert.equal(down.capabilities.approvals_active, false)
  assert.match(down.reasons.approvals_active ?? '', /启用行集合多了 subagent/u)
})

test('各档已知例外（design §4 例外表）随描述符交给成员卡：读取类工具不经审批、/tmp 写入不来问、自动档带升级直接拒；严格档不支持、不写例外', () => {
  const ex = DSH_NATIVE_DESCRIPTOR.tier_exceptions ?? {}
  for (const tier of ['standard', 'auto'] as const) assert.match(ex[tier] ?? '', /read \/ grep \/ glob.*不经审批.*其它 dsh 成员的私有会话/u, tier)
  assert.equal(ex.strict, undefined)
  assert.match(ex.standard ?? '', /\/tmp/u)
  assert.match(ex.auto ?? '', /带升级的请求不问、直接拒/u)
  assert.deepEqual(DSH_NATIVE_DESCRIPTOR.process_bound_tiers, ['standard', 'auto'])
})
