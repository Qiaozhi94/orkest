/**
 * T009 / FR-005 / AC-004 — dsh Agent 运行时 face。
 *
 * 反向用例是重点：**去掉 scope 或 inbox 必须让用例变红**（spec FR-005 的两个
 * scenario：缺 scope 会被折叠成 `session/agent-busy`；缺 inbox 则 prompt 命令
 * 在读 `inbox.nextTurn` 时抛错）。正向用例单独通过不构成证据。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { Context } from '@deepseek-ai/cordis'
import { scopeOf } from '@deepseek-ai/dsh-scope'
import { ExecutorServiceError, capabilityBits, type ExecutorEvent } from '@qiaozhi/orkest-contracts'

import { ExecutorAgent, assertAgentFace } from '../src/agent.ts'
import { MEMBER_ATTACHMENT_REJECTION, MEMBER_MODEL_SELECT_REJECTION } from '../src/agent-model.ts'
import { SessionEventMapper } from '../src/mapping.ts'
import { ExecutorTelemetry } from '../src/telemetry.ts'
import type { ExecutorSession } from '../src/types.ts'

/** 记录所有 append 的假 session（结构上就是 dsh Session 的最小视图）。 */
function fakeSession(id = 'session-1'): { id: string; log: { type: string; data: unknown; surfaceOp?: string }[]; append: ExecutorSessionAppend } {
  const log: { type: string; data: unknown; surfaceOp?: string }[] = []
  return {
    id,
    log,
    append(type, data, opts) {
      log.push({ type, data, ...(opts === undefined ? {} : { surfaceOp: opts.surfaceOp }) })
      return log.length
    },
  }
}

type ExecutorSessionAppend = (type: string, data: unknown, opts?: { surfaceOp?: 'append' }) => unknown

/** 可控事件流的假适配器会话。 */
function fakeExecutor(): ExecutorSession & { emit(event: ExecutorEvent): void; end(): void; steers: string[]; stops: number; promptQueue: string[] } {
  const queue: ExecutorEvent[] = []
  let wake: (() => void) | undefined
  const state = { steers: [] as string[], stops: 0, promptQueue: [] as string[] }
  const events: AsyncIterable<ExecutorEvent> = {
    [Symbol.asyncIterator]: () => ({
      next: async () => {
        while (queue.length === 0) await new Promise<void>(resolve => { wake = resolve })
        return { value: queue.shift() as ExecutorEvent, done: false }
      },
    }),
  }
  return {
    executorId: 'codex',
    sessionRef: { executorId: 'codex', sessionId: 'thread-1' },
    events,
    async steer(message) { state.steers.push(message) },
    async stop() { state.stops += 1 },
    async approve() {},
    async continue(prompt) { state.promptQueue.push(prompt) },
    async dispose() {},
    emit(event) { queue.push(event); wake?.(); wake = undefined },
    end() { wake?.() },
    get steers() { return state.steers },
    get stops() { return state.stops },
    get promptQueue() { return state.promptQueue },
  }
}

function makeAgent(overrides: { capabilities?: ReturnType<typeof capabilityBits> } = {}): {
  agent: ExecutorAgent
  session: ReturnType<typeof fakeSession>
  executor: ReturnType<typeof fakeExecutor>
  telemetry: ExecutorTelemetry
} {
  const session = fakeSession()
  const executor = fakeExecutor()
  const telemetry = new ExecutorTelemetry({ executionId: 'exec-1', sessionId: session.id, executorId: 'codex' })
  const mapper = new SessionEventMapper({ sessionId: session.id, executorId: 'codex', model: 'gpt-5-codex' })
  const agent = new ExecutorAgent({
    sessionId: session.id,
    session,
    parentCtx: new Context(),
    executor,
    capabilities: overrides.capabilities ?? capabilityBits({ steer_followup: true, stop: true, stream_events: true }),
    telemetry,
    mapper,
  })
  return { agent, session, executor, telemetry }
}

test('FR-005：agent 自带 scope（scopeOf(agent.ctx) === agent），不是插件 ctx', () => {
  const parent = new Context()
  const { agent } = makeAgent()
  void parent
  assert.equal(scopeOf(agent.ctx), agent, 'scope 必须指向 agent 自己')
  assert.notEqual(agent.ctx, parent, '不得复用插件 ctx 兜底')
  assert.doesNotThrow(() => assertAgentFace(agent))
})

test('FR-005 反向用例：缺 scope 的 agent 面必须被判红', () => {
  const { agent } = makeAgent()
  const broken = { ...agent, ctx: new Context() } as ExecutorAgent
  assert.throws(() => assertAgentFace(broken), /scope/u)
})

test('FR-005：inbox 暴露 nextTurn / nextStep，且恒空（不缓存待投递消息）', () => {
  const { agent } = makeAgent()
  assert.deepEqual([...agent.inbox.nextTurn], [])
  assert.deepEqual([...agent.inbox.nextStep], [])
  agent.inbox.append()
  agent.inbox.prepend()
  agent.inbox.clear()
  assert.equal(agent.inbox.replace(), false)
  assert.deepEqual([...agent.inbox.nextTurn], [], '任何变更方法都不得让 inbox 变成非空')
  assert.deepEqual([...agent.inbox.nextStep], [])
})

test('FR-005 反向用例：缺 inbox 的 agent 面必须被判红', () => {
  const { agent } = makeAgent()
  // 同一个 agent 实例（scope 仍然自指），只把 inbox 换成不合规的形状。
  Object.defineProperty(agent, 'inbox', { value: {}, configurable: true })
  assert.throws(() => assertAgentFace(agent), /inbox/u)
})

test('FR-005：status 忠实反映 running / idle，且 whenIdle 在轮次终态后解析', async () => {
  const { agent, executor } = makeAgent()
  agent.start()
  assert.equal(agent.status, 'idle')
  agent.followup({ content: [{ type: 'text', text: '跑一轮' }], source: { kind: 'user', rpcId: 'rpc-1' } })
  assert.equal(agent.status, 'running')
  assert.deepEqual(executor.promptQueue, ['跑一轮'])
  let idle = false
  const waiting = agent.whenIdle().then(() => { idle = true })
  executor.emit({ kind: 'turn_completed', at: 1, elapsedMs: 5 })
  await waiting
  assert.equal(idle, true)
  assert.equal(agent.status, 'idle')
})

test('FR-005 / FR-004：事件泵把统一事件写进 session（text → assistant/message）', async () => {
  const { agent, session, executor, telemetry } = makeAgent()
  agent.start()
  agent.followup({ content: [{ type: 'text', text: '你好' }], source: { kind: 'user', rpcId: 'rpc-9' } })
  executor.emit({ kind: 'status', state: 'running', at: 1, elapsedMs: 1 })
  executor.emit({ kind: 'text', delta: 'hi', at: 2, elapsedMs: 2 })
  executor.emit({ kind: 'text', delta: ' there', at: 3, elapsedMs: 3 })
  executor.emit({ kind: 'turn_completed', at: 4, elapsedMs: 4 })
  await agent.whenIdle()

  const types = session.log.map(entry => entry.type)
  assert.ok(types.includes('user/message'))
  assert.ok(types.includes('turn/start') && types.includes('step/start'))
  assert.ok(types.includes('turn/end') && types.includes('step/end'))
  const assistant = session.log.find(entry => entry.type === 'assistant/message')
  assert.ok(assistant, '文本必须落成 assistant/message')
  const message = (assistant.data as { message: { content: { type: string; text: string }[] } }).message
  assert.equal(message.content.map(block => block.text).join(''), 'hi there', 'delta 必须按顺序累积')
  const user = session.log.find(entry => entry.type === 'user/message')
  assert.ok(user, '必须写出 user/message')
  assert.equal((user.data as { source: { rpcId?: string } }).source.rpcId, 'rpc-9', 'rpcId 必须落进日志（去重与乐观行退休）')
  assert.equal(telemetry.jsonl.length, 4, '四条事件四条 JSONL')
})

test('FR-007：引导追加——投递成功才写 user/message；投递被拒时不记为已接受', async () => {
  const { agent, session, executor } = makeAgent()
  agent.start()
  agent.followup({ content: [{ type: 'text', text: '第一轮' }] })
  executor.emit({ kind: 'status', state: 'running', at: 1, elapsedMs: 1 })
  const before = session.log.length
  agent.steer({ content: [{ type: 'text', text: '改一下方向' }], source: { kind: 'user', rpcId: 'rpc-2' } })
  await new Promise(resolve => setTimeout(resolve, 5))
  assert.deepEqual(executor.steers, ['改一下方向'])
  const appended = session.log.slice(before).filter(entry => entry.type === 'user/message')
  assert.equal(appended.length, 1, '投递成功必须写进会话日志')
  const steerMessage = appended[0]
  assert.ok(steerMessage)
  assert.equal((steerMessage.data as { source: { rpcId?: string } }).source.rpcId, 'rpc-2')
})

test('FR-007：能力位 false 时同步抛结构化拒绝，且不把消息记为已接受', () => {
  const { agent, session, executor } = makeAgent({ capabilities: capabilityBits({ steer_followup: false }) })
  agent.start()
  agent.followup({ content: [{ type: 'text', text: '第一轮' }] })
  const before = session.log.length
  assert.throws(
    () => agent.steer({ content: [{ type: 'text', text: '插一句' }] }),
    (error: unknown) => error instanceof ExecutorServiceError && error.code === 'unsupported',
  )
  assert.deepEqual(executor.steers, [], '不得投递')
  assert.equal(session.log.length, before, '不得写成已接受')
})

test('FR-007：没有在飞轮次时引导追加同步拒绝（排队不可用）', () => {
  const { agent } = makeAgent()
  agent.start()
  assert.throws(() => agent.steer({ content: [{ type: 'text', text: '插一句' }] }), /没有在飞轮次/u)
})

test('FR-005：cancel 停当前轮，runMaintenance 的信号随之 abort', async () => {
  const { agent, executor } = makeAgent()
  agent.start()
  agent.followup({ content: [{ type: 'text', text: '长任务' }] })
  const maintenance = agent.runMaintenance(async signal => {
    assert.equal(signal.aborted, false)
    await new Promise(resolve => setTimeout(resolve, 20))
    return signal.aborted
  })
  agent.cancel({ kind: 'user' })
  assert.equal(executor.stops, 1, 'cancel 必须把停止传到适配器')
  assert.equal(await maintenance, true, '维护任务必须收到 abort')
})

test('F052 FR-005：model 面——current() 为 undefined（成员模型不是 dsh 的 provider / model 选择），select() 抛写明原因的错误', () => {
  const { agent, session } = makeAgent()
  assert.doesNotThrow(() => assertAgentFace(agent))
  assert.equal(agent.model.current(), undefined)
  const before = session.log.length
  assert.throws(() => agent.model.select({ provider: 'deepseek', model: 'deepseek-chat' }), (error: unknown) => error instanceof Error && error.message === MEMBER_MODEL_SELECT_REJECTION)
  assert.match(MEMBER_MODEL_SELECT_REJECTION, /组合/u)
  assert.equal(session.log.length, before, '拒绝不写会话日志')
})

test('F052 FR-005 反向用例：缺 model 或 model 缺子方法的 agent 面必须被判红', () => {
  const { agent } = makeAgent()
  Object.defineProperty(agent, 'model', { value: undefined, configurable: true })
  assert.throws(() => assertAgentFace(agent), /model\.current/u)
  Object.defineProperty(agent, 'model', { value: { current: () => undefined }, configurable: true })
  assert.throws(() => assertAgentFace(agent), /model\.select/u)
})

test('F052 FR-005：带图输入在 followup / steer 当场拒绝（结构化 Remote 错误 session/attachment-invalid），不写日志、不投递', () => {
  const { agent, session, executor } = makeAgent()
  agent.start()
  const image = { content: [{ type: 'text', text: '看图' }, { type: 'image', attachment: { id: 'a1' } }], source: { kind: 'user', rpcId: 'rpc-img' } }
  const isRejection = (error: unknown): boolean => {
    const e = error as { isDSHRemoteError?: unknown; code?: unknown; message?: unknown; details?: { reason?: unknown } }
    return e.isDSHRemoteError === true && e.code === 'session/attachment-invalid' && e.message === MEMBER_ATTACHMENT_REJECTION && e.details?.reason === 'MODEL_DOES_NOT_SUPPORT_IMAGES'
  }
  assert.throws(() => agent.followup(image), isRejection)
  assert.deepEqual(executor.promptQueue, [], '不投递')
  assert.equal(session.log.length, 0, '不写 user/message、不开轮')
  assert.equal(agent.status, 'idle')
  agent.followup({ content: [{ type: 'text', text: '先跑一轮' }] })
  const before = session.log.length
  assert.throws(() => agent.steer(image), isRejection)
  assert.throws(() => agent.send(image, 'next-step', true), isRejection, 'send 经 steer 同样拒绝')
  assert.deepEqual(executor.steers, [])
  assert.equal(session.log.length, before)
})
