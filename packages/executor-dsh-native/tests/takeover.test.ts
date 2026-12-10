/**
 * F041 T017 / FR-007 / AC-007 / NFR-002 —— 接管与原地复活接入执行器共享层配方（design §5「进程」「接管」、§7「重启与恢复」）。
 *
 * dsh 原生成员不另写接管逻辑：两条分支都走 executor-shared 既有配方，新增的只有 `cliSessionId` 的来源 = ACP `session/new` 回执的
 * 会话 id（所有权记录里那一个）。
 * - 同实例原地复活（#19）：成员进程退出后续派 → 同一 Orkest 会话、同一 agent，新进程按记录 `session/resume`（cwd = 记录的派工目录），
 *   不发 `session/new`；换档拉起只换档位补丁，**数据根补丁相同且在最后**（R2-8：数据根相同才能续接）；续派交新进程，记得上文
 *   （回放 `round2-doc009-resume-strict-r2.json`）；启动档写回记录（#27）；
 * - 跨实例接管（重启）：新实例经 `createTakeoverRunner` → `registry.openForTakeover` 按记录续接，接管轮不发 prompt；
 * - 续接失败（数据根不同 → `session is not resumable`，`round2-doc009-resume-other-root-r3.json`）：以 protocol 带 dsh 原文报出、
 *   **不**静默 `session/new`（换会话由 Core 按 FR-007 决定并写原因）；
 * - 记录缺 `cliSessionId`：不起进程（零副作用）。
 */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'

import { Context } from '@deepseek-ai/cordis'

import { createDshNativeAdapter, memberPathsOf } from '../src/index.ts'
import type { DshNativeAdapterHandle } from '../src/index.ts'
import { drain, waitFor } from '../../executor-acp/tests/support/fake-agent.ts'
import type { FakeAcpProcess } from '../../executor-acp/tests/support/fake-agent.ts'
import { ExecutorRegistry } from '../../executor-shared/src/registry.ts'
import { createTakeoverRunner } from '../../executor-shared/src/takeover-runner.ts'
import { fakeStore } from '../../executor-shared/tests/support/registry-harness.ts'
import { DSH_SESSION_ID } from './support/dsh-shapes.ts'
import { evidencePrompts, replay } from './support/evidence.ts'
import { ACCEPT_GATE, FakeDshRunner, dshSandbox } from './support/fake-dsh.ts'

const box = dshSandbox()
const handles: DshNativeAdapterHandle[] = []
after(async () => { await Promise.all(handles.map(h => h.disposeProcesses())); box.cleanup() })

function adapterOf(runner = new FakeDshRunner()): DshNativeAdapterHandle {
  const handle = createDshNativeAdapter({ runner, owner: { name: 'orkest', home: box.home }, entryInputs: { hostEntry: box.bin, env: {}, node: '/usr/bin/node' }, gate: ACCEPT_GATE, timeouts: { turnIdleMs: 30_000 } })
  handles.push(handle)
  return handle
}

/** 真实注册表（只有 dsh 会话、持久化与所有权存储是替身）。 */
function registryOf(handle: DshNativeAdapterHandle, store = fakeStore()): { registry: ExecutorRegistry; store: ReturnType<typeof fakeStore>; registered: () => number } {
  let registered = 0
  const registry = new ExecutorRegistry({
    runtimeId: 'local',
    parentCtx: new Context(),
    agents: { register: () => { registered += 1; return () => undefined } },
    sessions: { create: id => ({ id, header: { id, version: 1, cwd: null }, snapshotEvents: () => [], append: () => undefined }) },
    store,
    persistence: { async create() { return { async append() {}, async flush() {}, async close() {} } }, async flush() {} },
    now: () => 1_700_000_000_000,
    newId: () => 'svc',
  })
  registry.register(handle.adapter as never)
  return { registry, store, registered: () => registered }
}

/** 成员进程（工作目录 = 派工目录；只读探测进程开在私有 profile 的探测目录，不算）。 */
const memberSpawns = (runner: FakeDshRunner) => runner.spawns.filter(s => s.cwd === box.workspace)

/** 等注册表看到进程已退出（`waitFor` 只认同步真值）。 */
async function untilExited(registry: ExecutorRegistry, sessionId: string): Promise<void> {
  const deadline = Date.now() + 3000
  while (await registry.sessionAlive(sessionId)) {
    if (Date.now() > deadline) throw new Error(`${sessionId} 一直存活`)
    await new Promise(resolve => { setTimeout(resolve, 10) })
  }
}

/** 起一轮并答完，等所有权记录写上 ACP 会话 id。 */
async function startAndSettle(registry: ExecutorRegistry, runner: FakeDshRunner, store: ReturnType<typeof fakeStore>, sessionId: string): Promise<FakeAcpProcess> {
  await registry.start({ executorId: 'dsh-native', workspace: box.workspace, prompt: '第一轮', sessionId, executionId: `exe_${sessionId}`, approvalTier: 'standard' })
  const proc = memberSpawns(runner).at(-1)!.proc
  await waitFor(() => proc.requests('session/prompt').length === 1)
  proc.respond('session/prompt', { stopReason: 'end_turn' })
  await waitFor(() => (store.records.get(sessionId) as { cliSessionId?: string } | undefined)?.cliSessionId === DSH_SESSION_ID)
  return proc
}

test('原地复活（#19）：进程退出后续派——新进程按记录 session/resume（cwd = 派工目录）、不发 session/new；换档只换档位补丁、数据根补丁相同且在最后；续派记得上文；启动档写回', async () => {
  const runner = new FakeDshRunner()
  const { registry, store, registered } = registryOf(adapterOf(runner))
  const first = await startAndSettle(registry, runner, store, 's1')
  const firstArgv = memberSpawns(runner).at(-1)!.argv
  first.die(0)
  await untilExited(registry, 's1')
  assert.equal(registered(), 1)

  await registry.takeover('s1', { approvalTier: 'auto' })
  const revived = memberSpawns(runner).at(-1)!
  assert.notEqual(revived.proc, first, '复活起新进程')
  await waitFor(() => revived.proc.requests('session/resume').length === 1)
  const resume = revived.proc.requests('session/resume')[0]?.params
  assert.deepEqual([resume?.['sessionId'], resume?.['cwd']], [DSH_SESSION_ID, box.workspace], 'cliSessionId = ACP 会话 id；ACP 按 cwd 定位会话')
  assert.equal(revived.proc.requests('session/new').length, 0, '不新起会话')
  assert.equal(revived.cwd, box.workspace)
  const paths = memberPathsOf(box.home, 'orkest')
  assert.equal(firstArgv.includes(paths.tierPatch('standard')), true)
  assert.equal(revived.argv.includes(paths.tierPatch('auto')), true, '按本次交付档（自动）拉起')
  assert.deepEqual([firstArgv.slice(-2), revived.argv.slice(-2)], [['--patch', paths.rootsPatch], ['--patch', paths.rootsPatch]], 'R2-8：数据根补丁相同且在最后，才能续接')
  assert.equal((store.records.get('s1') as { launch_approval_tier?: string } | undefined)?.launch_approval_tier, 'auto', '启动档写回记录（#27）')

  const [recall] = evidencePrompts('round2-doc009-resume-strict-r2.json')
  assert.ok(recall !== undefined)
  await registry.continue({ sessionId: 's1', prompt: recall.text, executionId: 'exe_recall' })
  await waitFor(() => revived.proc.requests('session/prompt').length === 1)
  assert.deepEqual(revived.proc.requests('session/prompt')[0]?.params?.['sessionId'], DSH_SESSION_ID, '续派进同一 ACP 会话')
  assert.equal(first.requests('session/prompt').length, 1, '旧进程不再收续派')
  assert.deepEqual(revived.proc.requests('session/prompt')[0]?.params?.['prompt'], [{ type: 'text', text: recall.text }])
  await replay(revived.proc, DSH_SESSION_ID, recall) // 证据：resume 之后新进程答 REMEMBERED（上下文由 dsh 私有会话续上）
  revived.proc.respond('session/prompt', recall.result)
  assert.deepEqual([registered(), memberSpawns(runner).length], [1, 2], '全程一个 agent；复活只多一个进程')
})

test('跨实例接管（重启）：新实例按所有权记录续接——session/resume 记录的 ACP 会话 id、接管轮不发 prompt、记录写启动档', async () => {
  const runnerA = new FakeDshRunner()
  const a = registryOf(adapterOf(runnerA))
  const procA = await startAndSettle(a.registry, runnerA, a.store, 's2')
  procA.die(0)
  // 新实例：同一份所有权记录（模拟重启后的存储域），新的适配器与 runner。
  const runnerB = new FakeDshRunner()
  const b = registryOf(adapterOf(runnerB), a.store)
  const attached: string[] = []
  const takeover = createTakeoverRunner({
    record: id => b.store.get(id),
    alreadyTakenOver: () => false,
    open: (record, opts) => b.registry.openForTakeover(record, opts),
    attach: async (id, opened) => { attached.push(`${id}:${opened.sessionRef.sessionId}`) },
  })
  await takeover('s2')
  const proc = memberSpawns(runnerB).at(-1)!.proc
  await waitFor(() => proc.requests('session/resume').length === 1)
  assert.equal(proc.requests('session/resume')[0]?.params?.['sessionId'], DSH_SESSION_ID)
  assert.equal(proc.requests('session/resume')[0]?.params?.['cwd'], box.workspace)
  assert.equal(proc.requests('session/new').length, 0)
  assert.equal(proc.requests('session/prompt').length, 0, '接管轮不是 Core 发起的轮次：不发 prompt')
  assert.deepEqual(attached, [`s2:${DSH_SESSION_ID}`])
  assert.equal((b.store.records.get('s2') as { launch_approval_tier?: string } | undefined)?.launch_approval_tier, 'standard', '不带档按记录的启动档')
})

test('续接失败（数据根不同 → session is not resumable）：protocol 带 dsh 原文；不静默 session/new', async () => {
  const runner = new FakeDshRunner()
  const [, failure] = JSON.parse(await import('node:fs').then(fs => fs.readFileSync(new URL('./fixtures/evidence/round2-doc009-resume-other-root-r3.json', import.meta.url), 'utf8'))) as [unknown, { error: { code: number; message: string } }]
  runner.onSpawn = proc => { proc.handlers.set('session/resume', () => ({ __error: failure.error })) }
  const handle = adapterOf(runner)
  const session = await handle.adapter.open({ executionId: 'takeover-s3', workspace: box.workspace, prompt: '', resumeSessionId: DSH_SESSION_ID })
  const events = drain(session.events)
  await waitFor(() => events.some(e => e.kind === 'error'))
  const error = events.find(e => e.kind === 'error') as { code: string; message: string }
  assert.equal(error.code, 'protocol')
  assert.match(error.message, /session is not resumable/u)
  assert.equal(runner.spawns.at(-1)!.proc.requests('session/new').length, 0, '不在这里换新会话')
})

test('记录缺 cliSessionId：复活以 unknown_session 拒绝，不起进程', async () => {
  const runner = new FakeDshRunner()
  const { registry, store } = registryOf(adapterOf(runner))
  const proc = await startAndSettle(registry, runner, store, 's4')
  proc.die(0)
  await untilExited(registry, 's4')
  const { cliSessionId: _dropped, ...legacy } = store.records.get('s4')!
  store.records.set('s4', legacy)
  const before = runner.spawns.length
  await assert.rejects(registry.takeover('s4'), { code: 'unknown_session' })
  assert.equal(runner.spawns.length, before)
})

/** 把所有权记录的启动档改成 strict（0.2.1 期间建的成员可能是严格档）。 */
function markStrict(store: ReturnType<typeof fakeStore>, sessionId: string): void {
  store.records.set(sessionId, { ...store.records.get(sessionId)!, launch_approval_tier: 'strict' } as never)
}

test('F052-CODE-006：记录写着 strict（0.2.1 期间的严格档成员）——同实例复活不带档时 fail closed：不拉起成员进程、不按 standard 降档、记录不改', async () => {
  const runner = new FakeDshRunner()
  const { registry, store } = registryOf(adapterOf(runner))
  const proc = await startAndSettle(registry, runner, store, 's5')
  proc.die(0)
  await untilExited(registry, 's5')
  markStrict(store, 's5')
  const before = memberSpawns(runner).length
  await assert.rejects(registry.takeover('s5'), /不支持严格档/u)
  assert.equal(memberSpawns(runner).length, before, '没有拉起成员进程（也没有按 standard 拉起）')
  assert.equal(memberSpawns(runner).filter(s => s.argv.includes(memberPathsOf(box.home, 'orkest').tierPatch('standard'))).length, 1, '成员进程只有最初那次 standard 拉起')
  assert.equal((store.records.get('s5') as { launch_approval_tier?: string }).launch_approval_tier, 'strict', '启动档不被改写成 standard')
})

test('F052-CODE-006：记录写着 strict——跨实例接管（重启）同样 fail closed：不拉起、不 attach、记录不改', async () => {
  const runnerA = new FakeDshRunner()
  const a = registryOf(adapterOf(runnerA))
  const procA = await startAndSettle(a.registry, runnerA, a.store, 's6')
  procA.die(0)
  markStrict(a.store, 's6')
  const runnerB = new FakeDshRunner()
  const b = registryOf(adapterOf(runnerB), a.store)
  const attached: string[] = []
  const takeover = createTakeoverRunner({
    record: id => b.store.get(id),
    alreadyTakenOver: () => false,
    open: (record, opts) => b.registry.openForTakeover(record, opts),
    attach: async id => { attached.push(id) },
  })
  await assert.rejects(Promise.resolve().then(() => takeover('s6')), /不支持严格档/u)
  assert.deepEqual([memberSpawns(runnerB).length, attached], [0, []], '新实例不拉起成员进程、不 attach')
  assert.equal((b.store.records.get('s6') as { launch_approval_tier?: string }).launch_approval_tier, 'strict')
})
