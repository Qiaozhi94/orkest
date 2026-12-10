/**
 * F035 T016（FR-007 / AC-008）：dsh 0.2.1 的归档门控与 Orkest 成员 agent 的契约。
 *
 * 上游 `ArchivedSessionGate`（`api/session-controller/src/archived-session-gate.ts`）只挂在 `agent/pre-step` 上：会话被归档后，
 * 由 dsh agent 循环（`core/agent-loop/src/agent.ts:277`，唯一发出方）提出的 step 被拒。Orkest 的成员 agent 不经 dsh agent 循环，
 * 从不发 `agent/pre-step`——所以归档只经 `workspace/session-stop` 停掉在跑的一轮（AgentRegistry 调 `agent.cancel`），
 * 不会阻断之后的续派、接管与原地复活（静默失效 #18 / #19 的前提不变）。上游哪天让门控改挂别处、或 Orkest 自己发了
 * `agent/pre-step`，这里即红。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { Context } from '@deepseek-ai/cordis'
import { capabilityBits, stopArchiveOf, stopFailureOf, type ExecutorEvent } from '@qiaozhi/orkest-contracts'

import { ExecutorAgent } from '../src/agent.ts'
import { SessionEventMapper } from '../src/mapping.ts'
import { noteArchiveStop } from '../src/stop-request.ts'
import { ExecutorTelemetry } from '../src/telemetry.ts'
import type { ExecutorSession } from '../src/types.ts'

function controllableExecutor(): ExecutorSession & { emit(event: ExecutorEvent): void; stops: number; prompts: string[] } {
  const queue: ExecutorEvent[] = []
  let wake: (() => void) | undefined
  const state = { stops: 0, prompts: [] as string[] }
  return {
    executorId: 'claude-code',
    sessionRef: { executorId: 'claude-code', sessionId: 'cli-1' },
    events: { [Symbol.asyncIterator]: () => ({ next: async () => { while (queue.length === 0) await new Promise<void>(r => { wake = r }); return { value: queue.shift()!, done: false } } }) },
    async steer() {},
    async stop() { state.stops += 1 },
    async approve() {},
    async continue(prompt) { state.prompts.push(prompt) },
    async dispose() {},
    emit(event) { queue.push(event); wake?.(); wake = undefined },
    get stops() { return state.stops },
    get prompts() { return state.prompts },
  }
}

/** 根上挂一个「会话已归档」的 pre-step 门控（与上游 ArchivedSessionGate 同形：被问到就拒），记录被问了几次。 */
function archivedHost(): { ctx: Context; asked: () => number } {
  const ctx = new Context()
  let asked = 0
  ;(ctx as unknown as { on(name: string, listener: (...args: unknown[]) => unknown): void }).on('agent/pre-step', () => { asked++; return Promise.resolve({ kind: 'reject' }) })
  return { ctx, asked: () => asked }
}

const at = (n: number) => ({ at: n, elapsedMs: n })

test('成员 agent 跑完整一轮（文本 + 工具）从不发出 agent/pre-step：归档门控问不到它', async () => {
  const host = archivedHost()
  const executor = controllableExecutor()
  const session = { id: 's-1', append: () => 0 }
  const agent = new ExecutorAgent({
    sessionId: 's-1', session, parentCtx: host.ctx, executor, mapper: new SessionEventMapper({ sessionId: 's-1', executorId: 'claude-code', model: 'm' }),
    capabilities: capabilityBits({ stop: true, stream_events: true }), telemetry: new ExecutorTelemetry({ executionId: 'e-1', sessionId: 's-1', executorId: 'claude-code' }),
  })
  agent.start()
  agent.followup({ content: [{ type: 'text', text: '归档前' }], source: { kind: 'user', rpcId: 'e-1' } })
  executor.emit({ kind: 'status', state: 'running', ...at(1) })
  executor.emit({ kind: 'tool_use', callId: 'c1', name: 'Bash', input: { command: 'ls' }, ...at(2) } as ExecutorEvent)
  executor.emit({ kind: 'tool_result', callId: 'c1', output: 'a', status: 'completed', ...at(3) } as ExecutorEvent)
  executor.emit({ kind: 'text', delta: '好', ...at(4) })
  executor.emit({ kind: 'turn_completed', ...at(5) })
  await agent.whenIdle()
  assert.equal(host.asked(), 0, 'Orkest 成员 agent 不经 dsh agent 循环，不得发出 agent/pre-step')

  // 归档：上游 AgentRegistry 对 running 的 agent 调 cancel({ kind: 'user' })，停止经适配器下达。
  agent.followup({ content: [{ type: 'text', text: '长任务' }], source: { kind: 'user', rpcId: 'e-2' } })
  assert.equal(agent.status, 'running')
  agent.cancel({ kind: 'user' })
  assert.equal(executor.stops, 1, '归档停止经 agent.cancel 传到适配器')
  executor.emit({ kind: 'status', state: 'stopped', ...at(6) })
  await agent.whenIdle()

  // 会话仍在归档集合里：续派照常投递，门控依旧问不到。
  agent.followup({ content: [{ type: 'text', text: '归档后续派' }], source: { kind: 'user', rpcId: 'e-3' } })
  assert.deepEqual(executor.prompts, ['归档前', '长任务', '归档后续派'])
  executor.emit({ kind: 'turn_completed', ...at(7) })
  await agent.whenIdle()
  assert.equal(host.asked(), 0)
})

test('结构：执行器层源码不发出 agent/pre-step，也不读归档集合（接管与原地复活不受归档门控影响）', () => {
  const root = join(import.meta.dirname, '../..')
  const dirs = ['executor-shared', 'executor-codex', 'executor-claude-code', 'executor-acp', 'executor-opencode', 'runner-local'].map(p => join(root, p, 'src'))
  const offenders: string[] = []
  for (const dir of dirs) {
    for (const file of readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('.ts'))) {
      const text = readFileSync(join(dir, file), 'utf8')
      if (/agent\/pre-step|archivedSessionIds|workspaceRegistry/u.test(text)) offenders.push(join(dir, file))
    }
  }
  assert.deepEqual(offenders, [])
})

test('F035-CODE-003：归档经 agent.cancel 下达的停止被执行器拒绝 → 事件流里出现 stop-failed（Core 据此撤销该次归因）', async () => {
  const executor = controllableExecutor()
  executor.stop = async () => { throw new Error('archive stop rejected') }
  const seen: ExecutorEvent[] = []
  const agent = new ExecutorAgent({
    sessionId: 's-2', session: { id: 's-2', append: () => 0 }, parentCtx: new Context(), executor, onEvent: e => { seen.push(e) },
    mapper: new SessionEventMapper({ sessionId: 's-2', executorId: 'claude-code', model: 'm' }),
    capabilities: capabilityBits({ stop: true, stream_events: true }), telemetry: new ExecutorTelemetry({ executionId: 'e-9', sessionId: 's-2', executorId: 'claude-code' }),
  })
  agent.start()
  agent.followup({ content: [{ type: 'text', text: '长任务' }], source: { kind: 'user', rpcId: 'e-9' } })
  agent.cancel({ kind: 'user' })
  for (let i = 0; i < 20 && !seen.some(e => stopFailureOf(e) !== undefined); i++) await new Promise(r => setTimeout(r, 5))
  assert.deepEqual(seen.map(stopFailureOf).find(f => f !== undefined), { executionId: 'e-9', requestId: `${agent.id}#1` }, '停止失败进事件流，带发起时的身份')
  assert.equal(seen.some(e => stopArchiveOf(e) !== undefined), false, '不在归档广播里的停止不归因给归档')
  assert.equal(agent.status, 'running', '停止失败不结束本轮')
})

test('F035-CODE-006：停止失败事件带的是发起停止时的执行 id——停止 Promise 在下一次执行开始后才拒绝也一样', async () => {
  const executor = controllableExecutor()
  let rejectOld: (error: Error) => void = () => {}
  executor.stop = () => new Promise((_resolve, reject) => { rejectOld = reject })
  const seen: ExecutorEvent[] = []
  const telemetry = new ExecutorTelemetry({ executionId: 'exe-A', sessionId: 's-3', executorId: 'claude-code' })
  const agent = new ExecutorAgent({
    sessionId: 's-3', session: { id: 's-3', append: () => 0 }, parentCtx: new Context(), executor, onEvent: e => { seen.push(e) },
    mapper: new SessionEventMapper({ sessionId: 's-3', executorId: 'claude-code', model: 'm' }), capabilities: capabilityBits({ stop: true, stream_events: true }), telemetry,
  })
  agent.start()
  agent.followup({ content: [{ type: 'text', text: 'A' }], source: { kind: 'user', rpcId: 'exe-A' } })
  agent.cancel({ kind: 'user' })
  telemetry.beginExecution('exe-B')
  rejectOld(new Error('old stop rejected late'))
  for (let i = 0; i < 20 && !seen.some(e => stopFailureOf(e) !== undefined); i++) await new Promise(r => setTimeout(r, 5))
  assert.equal(seen.map(stopFailureOf).find(f => f !== undefined)?.executionId, 'exe-A')
})

function memberAgent(sessionId: string, executor = controllableExecutor()) {
  const seen: ExecutorEvent[] = []
  const agent = new ExecutorAgent({
    sessionId, session: { id: sessionId, append: () => 0 }, parentCtx: new Context(), executor, onEvent: e => { seen.push(e) },
    mapper: new SessionEventMapper({ sessionId, executorId: 'claude-code', model: 'm' }), capabilities: capabilityBits({ stop: true, stream_events: true }),
    telemetry: new ExecutorTelemetry({ executionId: `exe-${sessionId}`, sessionId, executorId: 'claude-code' }),
  })
  agent.start()
  agent.followup({ content: [{ type: 'text', text: '长任务' }], source: { kind: 'user', rpcId: `exe-${sessionId}` } })
  return { agent, seen, executor }
}

/** 上游 `ctx.parallel('workspace/session-stop')`：AgentRegistry 的监听器（cancel）与本层的归因监听器，按给定顺序注册。 */
function broadcastHost(order: 'registry-first' | 'attribution-first', lookup: (sessionId: string) => ExecutorAgent | undefined): Context {
  const ctx = new Context()
  const on = (ctx as unknown as { on(name: string, listener: (request: { sessionId: string }) => void): void }).on.bind(ctx)
  const registry = ({ sessionId }: { sessionId: string }) => { const a = lookup(sessionId); if (a?.status === 'running') a.cancel({ kind: 'user' }) }
  const attribution = ({ sessionId }: { sessionId: string }) => { noteArchiveStop(sessionId) }
  for (const listener of order === 'registry-first' ? [registry, attribution] : [attribution, registry]) on('workspace/session-stop', listener)
  return ctx
}

const broadcast = (ctx: Context, sessionId: string) =>
  (ctx as unknown as { parallel(name: string, request: { sessionId: string }): Promise<void> }).parallel('workspace/session-stop', { sessionId })

test('F035-CODE-007 Round 4：归档归因在发布时点定下——两种监听器注册顺序下，广播里的 cancel 都恰好发一条 stop-archived，身份即该次请求', async () => {
  for (const order of ['registry-first', 'attribution-first'] as const) {
    const a = memberAgent(`s-a-${order}`)
    const b = memberAgent(`s-b-${order}`)
    const ctx = broadcastHost(order, id => (id === a.agent.id ? a.agent : id === b.agent.id ? b.agent : undefined))
    await broadcast(ctx, a.agent.id)
    assert.deepEqual(a.seen.map(stopArchiveOf).filter(x => x !== undefined), [{ executionId: `exe-s-a-${order}`, requestId: `${a.agent.id}#1` }], order)
    assert.equal(a.executor.stops, 1)
    assert.deepEqual([b.seen.length, b.executor.stops], [0, 0], `${order}：其它成员不受影响`)
  }
})

test('F035-CODE-007 Round 4：不在同一同步轮里的停止不归因——广播时没有 cancel（agent 未在运行），之后另一轮的停止不带归档', async () => {
  for (const order of ['registry-first', 'attribution-first'] as const) {
    const a = memberAgent(`s-idle-${order}`)
    const ctx = broadcastHost(order, () => undefined)
    await broadcast(ctx, a.agent.id)
    a.agent.cancel({ kind: 'user' })
    await new Promise(r => setTimeout(r, 0))
    assert.equal(a.seen.some(e => stopArchiveOf(e) !== undefined), false, order)
    // 反向：先有一次普通停止，下一轮才来归档广播（agent 已不在运行，上游不再 cancel）——普通停止不被追认。
    const c = memberAgent(`s-prior-${order}`)
    c.agent.cancel({ kind: 'user' })
    await new Promise(r => setTimeout(r, 0))
    await broadcast(broadcastHost(order, () => undefined), c.agent.id)
    assert.equal(c.seen.some(e => stopArchiveOf(e) !== undefined), false, `${order}：前一轮的停止不被追认`)
  }
})

test('F035-CODE-007 Round 4：同一 agent 两次归档、第一次停止迟到被拒——事件流里两次归因身份不同，失败只带第一次的身份', async () => {
  const executor = controllableExecutor()
  const rejections: ((error: Error) => void)[] = []
  executor.stop = () => new Promise((resolve, reject) => { rejections.push(reject); if (rejections.length === 2) resolve() })
  const a = memberAgent('s-twice', executor)
  const ctx = broadcastHost('registry-first', () => a.agent)
  await broadcast(ctx, a.agent.id)
  await broadcast(ctx, a.agent.id)
  rejections[0]!(new Error('first rejected late'))
  for (let i = 0; i < 20 && !a.seen.some(e => stopFailureOf(e) !== undefined); i++) await new Promise(r => setTimeout(r, 5))
  const first = { executionId: 'exe-s-twice', requestId: `${a.agent.id}#1` }
  assert.deepEqual(a.seen.map(e => stopArchiveOf(e) ?? stopFailureOf(e)).filter(x => x !== undefined), [first, { ...first, requestId: `${a.agent.id}#2` }, first])
})
