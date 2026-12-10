/**
 * T105 [TEST] · 旅程 J5：失败与恢复边界（FR-001、FR-003、FR-008、NFR-002；AC-001、AC-004、AC-008、AC-010）。
 *
 * 支架：OpenCode 执行器插件的真实档案 / 适配器 / 深度目录，替身只有 runner（假 ACP 进程 + 假 CLI 子命令）；同一台「机器」
 * （同一个 runner、同一份持久化的深度目录存储）上按用户经历串起四幕：
 * 1. 1.x 在用、缓存期内被升级成 2.x：按 1.x 参数拉起，进程打印帮助即退出 → 立即 incompatible_version、作废判定，下一次探测认出 2.x；
 * 2. 升级后续派旧成员会话（F040 之前的记录，没有 launch_major），2.x 加载失败 → 结构化拒绝、写明原因、不换新会话；
 * 3. 读深度时探测进程中途退出、CLI 也删不掉会话 → 保留待删记录；重启（新适配器、同一份存储）后先补删、再补读；
 * 4. 缓存里有残缺记录（没有 efforts）→ 按「没缓存」处理并重读，不下发残缺档位。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { HANG, SESSION_ID, drain, waitFor } from '../../../packages/executor-acp/tests/support/fake-agent.ts'
import type { FakeAcpProcess } from '../../../packages/executor-acp/tests/support/fake-agent.ts'
import { EFFORT_UNIT, createOpencodeAdapter, openEffortStore } from '../../../packages/executor-opencode/src/index.ts'
import type { EffortStore } from '../../../packages/executor-opencode/src/index.ts'
import { effortAgent } from '../../../packages/executor-opencode/tests/support/effort-fixture.ts'
import { FakeRunner } from '../../../packages/executor-opencode/tests/support/fake-runner.ts'
import { v2Home } from '../../../packages/executor-opencode/tests/support/v2-fixture.ts'

/** 跨「重启」保留的存储（同一份表，两次 open 读回同样的行）。 */
function persistentFacility(): { open(spec: unknown): Promise<{ table(name: string): { put(k: string, v: unknown): Promise<void> } }> } {
  const tables = new Map<string, Map<string, unknown>>()
  const table = (name: string) => {
    const rows = tables.get(name) ?? new Map<string, unknown>()
    tables.set(name, rows)
    return { get: (k: string) => rows.get(k), entries: () => rows.entries(), put: async (k: string, v: unknown) => { rows.set(k, v) }, delete: async (k: string) => rows.delete(k) }
  }
  return { open: async (spec: unknown) => { assert.equal((spec as { name: string }).name, EFFORT_UNIT); return { table } } }
}

const home = v2Home()
const runner = new FakeRunner()
const facility = persistentFacility()
const OPEN = { executionId: 'j5-e1', workspace: '/w', prompt: 'hi' }
const adapterOn = (store: Promise<EffortStore>, autoRead = false) =>
  createOpencodeAdapter({ runner, home: home.home, hostEnv: {}, configRoot: home.root, effortStore: store, effortAutoRead: autoRead, log: () => undefined })
const asV2 = (proc: FakeAcpProcess): void => { effortAgent(proc, 2) }
/** 等异步条件成立（`waitFor` 只接同步谓词）。 */
async function until(check: () => Promise<boolean>, timeoutMs = 3000): Promise<void> {
  const end = Date.now() + timeoutMs
  while (!(await check())) {
    if (Date.now() > end) throw new Error('等待超时')
    await new Promise(resolve => { setTimeout(resolve, 5) })
  }
}

test('J5 · 第 1–2 幕：缓存期内升级 → 立即失败并重新识别；旧记录续接加载失败 → 结构化拒绝、不换会话', async () => {
  const { adapter } = adapterOn(openEffortStore(facility))
  assert.equal((await adapter.runtimeInfo(await adapter.probe())).cliVersion, runner.detection.version)
  assert.match(runner.detection.version ?? '', /^1\./u)

  // 用户在外面升级：检测缓存还是 1.x，按 1.x 参数拉起，新版打印帮助即退出。
  runner.detection = { ...runner.detection, version: '2.0.32' }
  runner.onSpawn = proc => {
    proc.handlers.set('initialize', () => HANG)
    queueMicrotask(() => { proc.err('  Unrecognized flag: --pure in command opencode acp'); proc.die(1) })
  }
  const detects = runner.detectSpecs.length
  const started = Date.now()
  const failed = drain((await adapter.open(OPEN)).events)
  await waitFor(() => failed.some(e => e.kind === 'error'), 2000)
  assert.ok(Date.now() - started < 2000, '不等握手超时')
  assert.equal((failed.find(e => e.kind === 'error') as { code: string }).code, 'incompatible_version')
  await waitFor(() => runner.detectSpecs.length > detects)
  runner.onSpawn = asV2
  const after = await adapter.runtimeInfo(await adapter.probe())
  assert.equal(after.cliVersion, '2.0.32', '重新识别为 2.x')
  assert.equal(after.hostToolChannel, 'text_block')

  // 续派 F040 之前的成员会话：2.x 加载失败 → 按 1.x 创建处理，结构化拒绝，不发 session/new。
  runner.onSpawn = proc => {
    asV2(proc)
    for (const method of ['session/load', 'session/resume']) proc.handlers.set(method, () => ({ __error: { code: -32602, message: 'Session not found: ses_legacy' } }))
  }
  const spawned = runner.spawns.length
  const resumed = drain((await adapter.open({ ...OPEN, executionId: 'j5-e2', prompt: '', resumeSessionId: 'ses_legacy' })).events)
  await waitFor(() => resumed.some(e => e.kind === 'error'))
  const refusal = resumed.find(e => e.kind === 'error') as { code: string; message: string }
  assert.equal(refusal.code, 'incompatible_version')
  assert.match(refusal.message, /会话由 OpenCode 1\.x 创建，2\.x 无法续接/u)
  assert.equal(runner.spawns[spawned]!.proc.requests('session/new').length, 0, '不换新会话')
  runner.onSpawn = asV2
})

test('J5 · 第 3 幕：探测进程中途退出、CLI 删不掉 → 留待删记录；重启后先补删再补读（AC-004 / AC-008）', async () => {
  runner.onSpawn = proc => {
    effortAgent(proc, 2)
    proc.handlers.set('session/set_config_option', () => { proc.die(1); return new Promise(() => undefined) })
  }
  runner.sessionDelete = () => ({ code: 1, lines: [], stderr: 'database is locked', timedOut: false, truncated: false })
  const first = adapterOn(openEffortStore(facility)).adapter
  await first.probe()
  const result = await first.refreshModelEfforts()
  assert.equal(result.status, 'failed')
  assert.deepEqual((await openEffortStore(facility)).probeSessions().map(([id]) => id), [SESSION_ID], '删不掉 → 记录保留')

  // 重启：新适配器、同一份存储，自动读打开；这次进程正常、CLI 删得掉。
  runner.onSpawn = asV2
  runner.sessionDelete = () => ({ code: 0, lines: [], stderr: '', timedOut: false, truncated: false })
  const deletesBefore = runner.runs.filter(r => r.argv[1] === 'session').length
  const store = openEffortStore(facility)
  const restarted = adapterOn(store, true).adapter
  await restarted.probe()
  await until(async () => (await store).probeSessions().length === 0 && Object.keys((await store).efforts(2)).length === runner.models.length)
  const deletes = runner.runs.filter(r => r.argv[1] === 'session').slice(deletesBefore)
  assert.deepEqual(deletes[0]?.argv.slice(1), ['session', 'delete', SESSION_ID, '--standalone'], '先补删上次留下的探测会话')
  const info = await restarted.runtimeInfo(await restarted.probe())
  assert.deepEqual(info.modelEfforts?.['opencode-go/deepseek-v4.1-flash']?.efforts, ['none', 'minimal', 'low', 'medium', 'high', 'max'])
})

test('J5 · 第 4 幕：缓存里的残缺记录（没有 efforts）按「没缓存」处理并重读（NFR-002）', async () => {
  await (await facility.open({ name: EFFORT_UNIT })).table('model_efforts').put('2:opencode-go/glm-5.3', { read_at: 'x' })
  const store = openEffortStore(facility)
  assert.deepEqual((await store).missing(2, runner.models), ['opencode-go/glm-5.3'])
  const { adapter } = adapterOn(store, true)
  await adapter.probe()
  await until(async () => (await store).missing(2, runner.models).length === 0)
  const info = await adapter.runtimeInfo(await adapter.probe())
  assert.deepEqual(info.modelEfforts?.['opencode-go/glm-5.3'], { efforts: [] }, '重读后是「无深度」，不是残缺值')
})
