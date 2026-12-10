/**
 * F041 T007 [TEST] / T008 / FR-002 / AC-002 —— ACP 替身驱动的派工、续派、用量与锚点（design §4「open / continue」、§4「Event / Trace」）。
 *
 * 进程替身按 dsh 0.2.1 的报文形状应答（`initialize` 的 `agentInfo` = deepseek-harness-acp；`model` 分组、值 `["p","m"]`；
 * `usage_update {used,size}`；`session/prompt` 回执只有 `stopReason`，R2-9）。
 *
 * - 派工：经 runner.spawn（底层 `ctx.subprocess`，#1）拉起私有 profile 进程，工作目录 = 派工目录（#48），`session/new` 的 cwd
 *   同为派工目录；prompt 原样作为本轮唯一的文本块；组合的模型 / 深度经 `session/set_config_option` 以 dsh 的原值下发；
 *   文本流式成事件；轮次结束带上下文占用（取最后一次 `usage_update`）、**不带**每轮 token 用量（dsh ACP 不提供）；
 *   模型没声明上下文窗口（没有 `usage_update`）时两者都不带；
 * - 续派：同一进程、同一 ACP 会话再发 `session/prompt`；按轮覆盖模型 / 深度；广告里没有的值结构化拒绝（不静默忽略）；
 * - 锚点：经执行器共享层起执行时，镜像会话里先写 `user/message.source.rpcId = executionId`（#10），交给 dsh 的 prompt 不带锚点；
 *   所有权记录的 CLI 会话 id = ACP 会话 id；
 * - 释放：`dispose` 回收进程。
 */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'

import type { ExecutorEvent } from '@qiaozhi/orkest-contracts'

import { createDshNativeAdapter, memberPathsOf } from '../src/index.ts'
import type { DshNativeAdapterHandle } from '../src/index.ts'
import { drain, waitFor } from '../../executor-acp/tests/support/fake-agent.ts'
import type { FakeAcpProcess } from '../../executor-acp/tests/support/fake-agent.ts'
import { Context } from '@deepseek-ai/cordis'
import { ExecutorRegistry } from '../../executor-shared/src/registry.ts'
import { fakeStore } from '../../executor-shared/tests/support/registry-harness.ts'
import { DSH_SESSION_ID } from './support/dsh-shapes.ts'
import { evidencePrompts, replay } from './support/evidence.ts'
import { ACCEPT_GATE, FakeDshRunner, dshSandbox } from './support/fake-dsh.ts'

const box = dshSandbox()
const handles: DshNativeAdapterHandle[] = []
after(async () => { await Promise.all(handles.map(h => h.disposeProcesses())); box.cleanup() })

function adapterOf(runner = new FakeDshRunner()): { handle: DshNativeAdapterHandle; runner: FakeDshRunner } {
  const handle = createDshNativeAdapter({ runner, owner: { name: 'orkest', home: box.home }, entryInputs: { hostEntry: box.bin, env: {}, node: '/usr/bin/node' }, gate: ACCEPT_GATE, timeouts: { turnIdleMs: 30_000 } })
  handles.push(handle)
  return { handle, runner }
}

/** 成员进程（探测进程之后拉起的那一个）。 */
function memberProc(runner: FakeDshRunner): FakeAcpProcess {
  const spawned = runner.spawns.at(-1)
  assert.ok(spawned)
  return spawned.proc
}

const text = (events: readonly ExecutorEvent[]): string => events.filter(e => e.kind === 'text').map(e => (e as { delta?: string }).delta ?? '').join('')

test('派工：经 runner 拉起私有 profile 进程（cwd = 派工目录），session/new 在派工目录；组合的模型 / 深度以 dsh 原值下发；prompt 原样', async () => {
  const { handle, runner } = adapterOf()
  runner.efforts = { ...runner.efforts, 'deepseek-official/deepseek-v4-pro': ['', 'high'] }
  const session = await handle.adapter.open({ executionId: 'exe_1', workspace: box.workspace, prompt: '实现安装段', model: 'deepseek-official/deepseek-v4-pro', effort: 'high' })
  const events = drain(session.events)
  const proc = memberProc(runner)
  await waitFor(() => proc.requests('session/prompt').length === 1)
  const spawned = runner.spawns.at(-1)!
  const paths = memberPathsOf(box.home, 'orkest')
  assert.deepEqual(spawned.argv, ['/usr/bin/node', box.bin, '--profile', 'orkest-member-orkest', '--patch', paths.tierPatch('standard'), '--patch', paths.rootsPatch], '没带档位按标准档（T011）；数据根补丁最后')
  assert.equal(spawned.cwd, box.workspace, '#48：进程工作目录 = 派工目录')
  assert.equal(spawned.env?.['DSH_HOME'], box.home)
  assert.deepEqual(proc.requests('session/new').map(r => r.params?.['cwd']), [box.workspace])
  const sets = proc.requests('session/set_config_option').map(r => [r.params?.['configId'], r.params?.['value']])
  assert.deepEqual(sets, [['model', JSON.stringify(['deepseek-official', 'deepseek-v4-pro'])], ['reasoning_effort', 'high']])
  assert.deepEqual(proc.requests('session/prompt')[0]?.params?.['prompt'], [{ type: 'text', text: '实现安装段' }], 'prompt 原样、唯一文本块（锚点不进 prompt）')
  assert.equal(session.sessionRef.sessionId, DSH_SESSION_ID, 'CLI 会话 id = ACP 会话 id')
  assert.equal(session.executorId, 'dsh-native')
  proc.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'PO' } }, DSH_SESSION_ID)
  proc.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'NG' } }, DSH_SESSION_ID)
  proc.update({ sessionUpdate: 'usage_update', used: 3355, size: 65536 }, DSH_SESSION_ID)
  proc.update({ sessionUpdate: 'usage_update', used: 3411, size: 65536 }, DSH_SESSION_ID)
  proc.respond('session/prompt', { stopReason: 'end_turn' })
  await waitFor(() => events.some(e => e.kind === 'turn_completed'))
  assert.equal(text(events), 'PONG', '文本流式成事件')
  const done = events.find(e => e.kind === 'turn_completed') as { context?: unknown; usage?: unknown }
  assert.deepEqual(done.context, { used: 3411, window: 65536 }, '上下文占用取最后一次 usage_update')
  assert.equal(done.usage, undefined, 'dsh ACP 不给每轮 token 用量：不带 usage（不照抄、不估算）')
  await session.dispose()
  assert.ok(proc.terminated > 0, 'dispose 回收进程')
})

test('组合没带模型 / 深度：不切配置（用私有 profile 的缺省模型）；没有 usage_update：turn_completed 不带 context 也不带 usage', async () => {
  const { handle, runner } = adapterOf()
  const session = await handle.adapter.open({ executionId: 'exe_2', workspace: box.workspace, prompt: '只读问答' })
  const events = drain(session.events)
  const proc = memberProc(runner)
  await waitFor(() => proc.requests('session/prompt').length === 1)
  assert.equal(proc.requests('session/set_config_option').length, 0)
  proc.respond('session/prompt', { stopReason: 'end_turn' })
  await waitFor(() => events.some(e => e.kind === 'turn_completed'))
  const done = events.find(e => e.kind === 'turn_completed') as { context?: unknown; usage?: unknown }
  assert.deepEqual([done.context, done.usage], [undefined, undefined])
  await session.dispose()
})

test('续派：同一进程、同一 ACP 会话再发一轮；按轮覆盖模型 / 深度以 dsh 原值下发；广告里没有的值结构化拒绝、不发这一轮', async () => {
  const { handle, runner } = adapterOf()
  runner.efforts = { ...runner.efforts, 'deepseek-official/deepseek-flash': ['', 'low'] }
  const session = await handle.adapter.open({ executionId: 'exe_3', workspace: box.workspace, prompt: '第一轮' })
  const events = drain(session.events)
  const proc = memberProc(runner)
  const spawns = runner.spawns.length
  await waitFor(() => proc.requests('session/prompt').length === 1)
  proc.respond('session/prompt', { stopReason: 'end_turn' })
  await waitFor(() => events.filter(e => e.kind === 'turn_completed').length === 1)
  await session.continue('第二轮：记得上文吗', { model: 'deepseek-official/deepseek-flash', effort: 'low' })
  await waitFor(() => proc.requests('session/prompt').length === 2)
  assert.equal(runner.spawns.length, spawns, '续派不另起进程')
  const prompts = proc.requests('session/prompt')
  assert.deepEqual(prompts.map(p => p.params?.['sessionId']), [DSH_SESSION_ID, DSH_SESSION_ID], '同一 ACP 会话')
  assert.deepEqual(prompts[1]?.params?.['prompt'], [{ type: 'text', text: '第二轮：记得上文吗' }])
  assert.deepEqual(proc.requests('session/set_config_option').map(r => [r.params?.['configId'], r.params?.['value']]), [['model', JSON.stringify(['deepseek-official', 'deepseek-flash'])], ['reasoning_effort', 'low']])
  proc.respond('session/prompt', { stopReason: 'end_turn' })
  await waitFor(() => events.filter(e => e.kind === 'turn_completed').length === 2)
  await assert.rejects(session.continue('第三轮', { model: 'nope/none' }), (e: unknown) => (e as { code?: string }).code === 'unsupported' && /不支持 model = nope\/none/u.test((e as Error).message))
  await assert.rejects(session.continue('第三轮', { effort: 'max' }), (e: unknown) => (e as { code?: string }).code === 'unsupported')
  assert.equal(proc.requests('session/prompt').length, 2, '被拒的续派不发这一轮')
  await session.dispose()
})

test('锚点（#10）：经执行器共享层起执行与续派，镜像会话先写 user/message.source.rpcId = executionId；所有权记录的 CLI 会话 id = ACP 会话 id', async () => {
  const { handle, runner } = adapterOf()
  // 真实注册表（只有会话与持久化是替身）：镜像会话的 append 即锚点写入处（executor-shared turn-anchor.test.ts 同法）。
  const appended: { type: string; data: unknown }[] = []
  const store = fakeStore()
  const registry = new ExecutorRegistry({
    runtimeId: 'local',
    parentCtx: new Context(),
    agents: { register: () => () => undefined },
    sessions: { create: id => ({ id, header: { id, version: 1, cwd: null }, snapshotEvents: () => [], append: (type: string, data: unknown) => { appended.push({ type, data }) } }) },
    store,
    persistence: { async create() { return { async append() {}, async flush() {}, async close() {} } }, async flush() {} },
    now: () => 1_700_000_000_000,
    newId: () => 'svc-generated',
  })
  registry.register(handle.adapter as never)
  const accepted = await registry.start({ executorId: 'dsh-native', workspace: box.workspace, prompt: '实现', sessionId: 's1', executionId: 'exe_anchor_1' })
  assert.equal(accepted.executionId, 'exe_anchor_1')
  const proc = memberProc(runner)
  await waitFor(() => proc.requests('session/prompt').length === 1)
  proc.respond('session/prompt', { stopReason: 'end_turn' })
  await waitFor(() => (store.records.get('s1') as { cliSessionId?: string } | undefined)?.cliSessionId === DSH_SESSION_ID)
  await registry.continue({ sessionId: 's1', prompt: '返工', executionId: 'exe_anchor_2' })
  await waitFor(() => proc.requests('session/prompt').length === 2)
  const anchors = appended.filter(e => e.type === 'user/message').map(e => (e.data as { source?: { rpcId?: string } }).source?.rpcId)
  assert.deepEqual(anchors, ['exe_anchor_1', 'exe_anchor_2'])
  assert.deepEqual(proc.requests('session/prompt').map(p => ((p.params?.['prompt'] ?? []) as { text?: string }[])[0]?.text), ['实现', '返工'], '交给 dsh 的 prompt 不带锚点')
  assert.equal((store.records.get('s1') as { workspace?: string } | undefined)?.workspace, box.workspace, '接管要用的工作目录随记录（requiresRecordedWorkspace）')
  proc.respond('session/prompt', { stopReason: 'end_turn' })
})

test('拉起前核验不通过：open 结构化拒绝，不拉起成员进程', async () => {
  const runner = new FakeDshRunner()
  const handle = createDshNativeAdapter({ runner, owner: { name: 'orkest', home: box.home }, entryInputs: { hostEntry: box.bin, env: {}, node: '/usr/bin/node' }, gate: { verify: async c => (c.purpose === 'member' ? { ok: false, reason: '启用行集合多了 subagent' } : { ok: true }) } })
  handles.push(handle)
  await handle.profile.probe()
  const before = runner.spawns.length
  await assert.rejects(handle.adapter.open({ executionId: 'exe_x', workspace: box.workspace, prompt: 'x' }), /拉起前核验不通过：启用行集合多了 subagent/u)
  assert.equal(runner.spawns.length, before)
})

// ---- T013 / FR-003 / AC-003：停止与引导（design §4「停止与续接」、§5「取消」、DQ-005） ----

test('停止（R2-8 证据回放）：session/cancel 通知；被中止的 bash（failed「tool call aborted」）记 cancelled，该轮 stopped 先于 turn_completed、不带用量；同进程下一轮照常', async () => {
  const [, cancelled, recall] = evidencePrompts('round2-doc009-cancel-r1.json')
  assert.ok(cancelled !== undefined && recall !== undefined)
  assert.equal(cancelled.result.stopReason, 'cancelled', '证据：被停止的一轮回执 cancelled')
  const { handle, runner } = adapterOf()
  const session = await handle.adapter.open({ executionId: 'exe_stop', workspace: box.workspace, prompt: cancelled.text, approvalTier: 'standard' })
  const events = drain(session.events)
  const proc = memberProc(runner)
  await waitFor(() => proc.requests('session/prompt').length === 1)
  const toolCallAt = cancelled.events.findIndex(e => 'tool_call' in e)
  await replay(proc, DSH_SESSION_ID, { ...cancelled, events: cancelled.events.slice(0, toolCallAt + 1) })
  await waitFor(() => events.some(e => e.kind === 'tool_use'))
  await session.stop()
  await waitFor(() => proc.requests('session/cancel').length === 1)
  assert.equal(proc.requests('session/cancel')[0]?.id, undefined, 'session/cancel 是通知')
  await replay(proc, DSH_SESSION_ID, { ...cancelled, events: cancelled.events.slice(toolCallAt + 1) })
  proc.respond('session/prompt', cancelled.result)
  await waitFor(() => events.some(e => e.kind === 'turn_completed'))
  assert.deepEqual((events.filter(e => e.kind === 'tool_result') as { status?: string }[]).map(r => r.status), ['cancelled'], '被中止的工具记取消（dsh 报的 failed 只进 raw）')
  const order = events.filter(e => e.kind === 'turn_completed' || (e.kind === 'status' && e.state === 'stopped')).map(e => e.kind)
  assert.deepEqual(order, ['status', 'turn_completed'], '停止的权威终态 stopped 先于 turn_completed')
  assert.equal('usage' in (events.find(e => e.kind === 'turn_completed') as object), false)
  await session.continue(recall.text)
  await waitFor(() => proc.requests('session/prompt').length === 2)
  await replay(proc, DSH_SESSION_ID, recall)
  proc.respond('session/prompt', recall.result)
  await waitFor(() => events.filter(e => e.kind === 'turn_completed').length === 2)
  assert.match(text(events), /REMEMBERED$/u, '同进程下一轮照常、记得上文')
  assert.equal(runner.spawns.at(-1)?.proc, proc, '停止不换进程')
  await session.dispose()
})

test('引导与排队：能力位 false 并写原因（dsh ACP 拒收运行中第二个 prompt）；经执行器共享层引导即结构化拒绝，不向 dsh 发第二个 prompt', async () => {
  const probe = await adapterOf().handle.profile.probe()
  assert.deepEqual([probe.capabilities.steer_followup, probe.capabilities.queue_followup], [false, false])
  assert.match(probe.reasons.steer_followup ?? '', /^dsh 不支持运行中追加：.*a prompt is already in flight/u)
  assert.match(probe.reasons.queue_followup ?? '', /^dsh 不支持排队：/u)
  const { handle, runner } = adapterOf()
  const registry = new ExecutorRegistry({
    runtimeId: 'local',
    parentCtx: new Context(),
    agents: { register: () => () => undefined },
    sessions: { create: id => ({ id, header: { id, version: 1, cwd: null }, snapshotEvents: () => [], append: () => undefined }) },
    store: fakeStore(),
    persistence: { async create() { return { async append() {}, async flush() {}, async close() {} } }, async flush() {} },
    now: () => 1_700_000_000_000,
    newId: () => 'svc',
  })
  registry.register(handle.adapter as never)
  await registry.start({ executorId: 'dsh-native', workspace: box.workspace, prompt: '长任务', sessionId: 's_steer', executionId: 'exe_steer' })
  const proc = memberProc(runner)
  await waitFor(() => proc.requests('session/prompt').length === 1)
  await assert.rejects(registry.steer({ sessionId: 's_steer', message: '顺便改一下' }), (e: unknown) => (e as { code?: string }).code === 'unsupported' && /steer_followup/u.test((e as Error).message))
  assert.equal(proc.requests('session/prompt').length, 1, '不向 dsh 发第二个 prompt')
  proc.respond('session/prompt', { stopReason: 'end_turn' })
})
