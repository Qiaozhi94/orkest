/**
 * BUG-20261005004 — 接管恢复的会话续接一轮时，消息 id、轮号、步号接着已落盘的事件往下编，不从 1 重来与旧轮撞号。
 * 事件形状取自日用会话日志（`ses_508525277b48…`：第 5 行与第 13 行的 user/message id 同为 `…-user-1-1-1`）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { stampEvent } from '@qiaozhi/orkest-contracts'

import { SessionEventMapper, UNKNOWN_MODEL } from '../src/mapping.ts'
import { fakeSession, makeRegistry } from './support/registry-harness.ts'

const SID = 'ses_x'
/** 一轮已结算的会话：user-1-1-1 → assistant-1-1-2，外加 dsh 自己的事件（无 turn / id）。 */
const STORED = [
  { type: 'session', data: {} },
  { type: 'user/message', data: { id: `${SID}-user-1-1-1`, role: 'user' } },
  { type: 'turn/start', data: { turn: 1 } },
  { type: 'step/start', data: { turn: 1, step: 1 } },
  { type: 'session/title', data: { title: 't' } },
  { type: 'assistant/message', data: { turn: 1, step: 1, message: { id: `${SID}-assistant-1-1-2` } } },
  { type: 'step/end', data: { turn: 1, step: 1 } },
  { type: 'turn/end', data: { turn: 1 } },
  { type: 'session/end-seed', data: {} },
]
const OPTIONS = { sessionId: SID, executorId: 'codex', model: 'm' }

test('BUG-20261005004：恢复的会话接着编号——下一轮是 turn 2、user-2-1-3（step 每轮从 1 起，BUG-20261005005），不与旧轮撞号', () => {
  const first = SessionEventMapper.resuming(OPTIONS, STORED).beginTurn('接着做')
  assert.deepEqual(first.map(e => e.type), ['user/message', 'turn/start', 'step/start'])
  assert.equal((first[0]!.data as { id: string }).id, `${SID}-user-2-1-3`)
  assert.deepEqual(first[1]!.data, { turn: 2 })
  assert.deepEqual(first[2]!.data, { turn: 2, step: 1 })
})

test('BUG-20261005004：全新会话（没有旧事件）照旧从 user-1-1-1 开始；别的会话的 id 不参与编号', () => {
  assert.equal((SessionEventMapper.resuming(OPTIONS, []).beginTurn('x')[0]!.data as { id: string }).id, `${SID}-user-1-1-1`)
  const foreign = [{ type: 'user/message', data: { id: 'other-user-9-9-99' } }]
  assert.equal((SessionEventMapper.resuming(OPTIONS, foreign).beginTurn('x')[0]!.data as { id: string }).id, `${SID}-user-1-1-1`)
})

test('BUG-20261005004：接管装配（adopt 带 restored）后续派写下的 user/message 接着编号', async () => {
  const { registry } = makeRegistry()
  const appended: { type: string; data: unknown }[] = []
  const session = { id: SID, append: (type: string, data: unknown) => { appended.push({ type, data }) } }
  registry.adopt(SID, session, fakeSession(), undefined, undefined, undefined, { restored: STORED })
  await registry.continue({ sessionId: SID, prompt: '接着做' })
  const user = appended.find(e => e.type === 'user/message')
  assert.equal((user?.data as { id?: string } | undefined)?.id, `${SID}-user-2-1-3`)
})

/** 已落盘会话里 assistant 记的模型（F008-CODE-001）：取最后一条。 */
const WITH_MODEL = [
  ...STORED.slice(0, 5),
  { type: 'assistant/message', data: { turn: 1, step: 1, message: { id: `${SID}-assistant-1-1-2`, role: 'assistant', source: { kind: 'model', provider: 'claude-code', model: 'claude-opus-4-1' } } } },
  ...STORED.slice(6),
]

test('F008-CODE-001：接管时不知道模型（unknown）→ 接着已落盘的最后一个 assistant 模型记；调用方给了模型就用调用方的', () => {
  /** 续一轮（一段文本 + 结束），返回这一轮 assistant 记的模型。 */
  const modelOf = (model: string, restored: readonly unknown[]): unknown => {
    const mapper = SessionEventMapper.resuming({ ...OPTIONS, model }, restored)
    mapper.beginTurn('接着做')
    const events = [...mapper.push(stampEvent({ kind: 'text', delta: '好' }, 1, 1)), ...mapper.push(stampEvent({ kind: 'turn_completed' }, 2, 2))]
    return (events.find(e => e.type === 'assistant/message')?.data as { message?: { source?: { model?: unknown } } } | undefined)?.message?.source?.model
  }
  assert.equal(modelOf(UNKNOWN_MODEL, WITH_MODEL), 'claude-opus-4-1')
  assert.equal(modelOf('gpt-5', WITH_MODEL), 'gpt-5')
  assert.equal(modelOf(UNKNOWN_MODEL, STORED), UNKNOWN_MODEL, '旧事件里没有模型：仍是占位，不编造')
})

test('F008-CODE-001：跨实例接管（adopt 不带模型）后续派一轮，assistant 记的是会话原模型、不是 unknown', async () => {
  const { registry } = makeRegistry()
  const appended: { type: string; data: unknown }[] = []
  const session = { id: SID, append: (type: string, data: unknown) => { appended.push({ type, data }) } }
  const opened = fakeSession('claude-code')
  registry.adopt(SID, session, opened, undefined, undefined, undefined, { restored: WITH_MODEL })
  await registry.continue({ sessionId: SID, prompt: '接着做' })
  opened.emit(stampEvent({ kind: 'text', delta: '续上了' }, 1, 1))
  opened.emit(stampEvent({ kind: 'turn_completed' }, 2, 2))
  const deadline = Date.now() + 2_000
  while (!appended.some(e => e.type === 'assistant/message') && Date.now() < deadline) await new Promise(resolve => { setTimeout(resolve, 5) })
  const assistant = appended.find(e => e.type === 'assistant/message')?.data as { message?: { source?: { model?: unknown } } } | undefined
  assert.equal(assistant?.message?.source?.model, 'claude-opus-4-1')
})
