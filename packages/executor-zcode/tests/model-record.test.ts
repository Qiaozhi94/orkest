/**
 * F008 FR-009 / AC-007 / 开发期决策 D2 —— 执行实际用的模型：
 * 组合模型段是占位 `default`（D1），会话日志里 assistant 消息的 `source.model` 必须是 CLI 报告的实际模型——
 * 新会话取 `session/create` 回执，每轮取 `role: main` 的 `modelRef`，会话期间变化时如实记本轮模型（固件 gate-q12-per-turn.log）。
 * 共享映射收 `orkest/turn-model` 改写模型；不收就会记成占位（反例锁定）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { CLI_DEFAULT_MODEL, turnModelOf } from '@qiaozhi/orkest-contracts'
import type { ExecutorEvent } from '@qiaozhi/orkest-contracts'

import { SessionEventMapper } from '../../executor-shared/src/mapping.ts'
import { evidenceWire } from './support/fake-zcode.ts'
import { harness, openReady } from './support/harness.ts'

const FIXTURE = 'gate-q12-per-turn.log'
const SESSION = 'sess_7c5e43fd-12e2-4bba-a088-b8c1fed43dcd'

/** 固件里按轮切分的 `session/event` 报文（以 turn.started 起头）。 */
function turnsOf(): Record<string, unknown>[][] {
  const turns: Record<string, unknown>[][] = []
  for (const w of evidenceWire(FIXTURE)) {
    if (w.direction !== 'in' || w.message.method !== 'session/event') continue
    const params = w.message.params ?? {}
    if (params['type'] === 'turn.started') turns.push([])
    turns.at(-1)?.push(params)
  }
  return turns
}

function sourceModels(events: readonly ExecutorEvent[], disableTurnModel = false): string[] {
  const mapper = new SessionEventMapper({ sessionId: 'dsh-1', executorId: 'zcode', model: CLI_DEFAULT_MODEL })
  const models: string[] = []
  mapper.beginTurn('first')
  for (const event of events) {
    if (disableTurnModel && turnModelOf(event) !== undefined) continue
    for (const mapped of mapper.push(event)) {
      const data = mapped.data as { message?: { role?: string; source?: { model?: string } } }
      if (mapped.type === 'assistant/message' && data.message?.role === 'assistant') models.push(String(data.message.source?.model))
    }
    if (event.kind === 'status' && event.state === 'idle' && !mapper.turnOpen) mapper.beginTurn('next')
  }
  return models
}

test('三轮（nothink / max / 会话期间换到 glm-4.7）：日志模型逐轮等于 CLI 报告的实际模型，不是占位', async () => {
  const turns = turnsOf()
  assert.equal(turns.length, 3)
  const h = harness()
  h.runner.onSpawn = proc => {
    proc.handlers.set('session/create', async (_m, fake) => {
      await fake.reverse('session/requestRuntimePreferences', { sessionId: SESSION, scope: 'runtime-materialization' })
      return { session: { sessionId: SESSION, mode: 'build', model: { providerId: 'bigmodel', modelId: 'glm-5.2' } } }
    })
  }
  const { session, proc, seen } = await openReady(h, { model: CLI_DEFAULT_MODEL })
  assert.equal(proc.requests('session/create')[0]?.params?.['model'], undefined, 'start 带占位时 create 请求里没有 model')
  for (const [i, turn] of turns.entries()) {
    await session.continue(`round ${String(i)}`, { model: CLI_DEFAULT_MODEL })
    for (const params of turn) proc.push({ method: 'session/event', params })
    await seen.waitFor(events => events.filter(e => e.kind === 'status' && e.state === 'idle').length === i + 1)
  }
  const reported = seen.events.map(turnModelOf).filter(m => m !== undefined)
  assert.deepEqual(reported, [{ model: 'bigmodel/glm-5.2' }, { model: 'bigmodel/glm-4.7' }])
  assert.deepEqual(sourceModels(seen.events), ['bigmodel/glm-5.2', 'bigmodel/glm-5.2', 'bigmodel/glm-4.7'])
  // 反例：共享映射不收本轮模型，日志就记成组合占位——这正是 D2 要防的。
  assert.deepEqual(sourceModels(seen.events, true), [CLI_DEFAULT_MODEL, CLI_DEFAULT_MODEL, CLI_DEFAULT_MODEL])
  await session.dispose()
})

test('时序（D2 风险①）：固件每轮 role: main 的 modelRef 都先于该轮第一条模型输出（思考 / 文本 / 工具入参）到达', () => {
  for (const [i, turn] of turnsOf().entries()) {
    const firstMain = turn.findIndex(e => e['type'] === 'session.updated' && ((e['payload'] as { model?: { role?: unknown } }).model?.role === 'main'))
    const firstOutput = turn.findIndex(e => e['type'] === 'model.streaming')
    assert.ok(firstMain >= 0, `第 ${String(i + 1)} 轮没有主模型报告`)
    assert.ok(firstOutput < 0 || firstMain < firstOutput, `第 ${String(i + 1)} 轮主模型晚于首条输出`)
  }
})

test('首轮（D2 风险②）：create 回执的模型先于首轮任何 assistant 落盘报出；日志里 zcode 的 source.model 永远不是占位字面量', async () => {
  const h = harness()
  const { session, proc, seen } = await openReady(h, { model: CLI_DEFAULT_MODEL, prompt: 'go' })
  proc.event('turn.started', {})
  proc.event('model.streaming', { kind: 'text_delta', delta: 'hi' })
  proc.event('turn.completed', {})
  await seen.waitFor(events => events.some(e => e.kind === 'turn_completed'))
  const firstModel = seen.events.findIndex(e => turnModelOf(e) !== undefined)
  const firstText = seen.events.findIndex(e => e.kind === 'text')
  assert.ok(firstModel >= 0 && firstModel < firstText)
  const models = sourceModels(seen.events)
  assert.deepEqual(models, ['bigmodel/glm-5.2'])
  assert.ok(!models.includes(CLI_DEFAULT_MODEL))
  await session.dispose()
})
