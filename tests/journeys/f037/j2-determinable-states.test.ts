/**
 * T102 [TEST] · 旅程 J2：可判定三态不回归（US-001；AC-002）。护栏：现状已满足，T006 之后必须仍绿，不挂 todo。
 *
 * 支架：F035 的 harness（真实 storage-domain、sessions、JSONL 与接管事务；替身只有 CLI 适配器），与 J1 同一个崩溃点：
 * 派工 operation 停在 `handing_off`、没有 ExecutionRef 时关闭宿主，同目录重开后看对账结论。挂起点各不相同：
 * ① 会话从未创建——执行器服务的 start 挂起（executor-shared 建会话之前）；
 * ② 会话有先前一轮、没有本次锚点——执行器服务的 continue 挂起（锚点写入之前）；
 * ③ 日志里有本次锚点——假 CLI 的 continue 挂起（executor-shared 已把锚点落盘、正把这一轮交给 CLI）。
 * ①② 挂的是 executor-shared 服务实例上的方法（本旅程内的实例属性，重启即随旧实例丢弃），不改 Core。
 * 每例都先用真实上游读一次会话，确认构造出的正是该态，再断言结论。
 *
 * harness 经 `@qiaozhi/orkest-core-service` 的构建产物（lib）装配 Core：对账改动须先 `npm run build:core-service` 才反映到本旅程。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { Dispatch } from '@qiaozhi/orkest-core-domain'

import { accepted, CODEX, createHarness, stamp, waitFor } from '../f035/harness.ts'
import type { Harness } from '../f035/harness.ts'

const never = () => new Promise<never>(() => {})

/** 默认成员先完成一轮（会话日志里有它的锚点与回答），返回该成员与会话。 */
async function memberWithOneTurn(h: Harness, roomId: string): Promise<{ participantId: string; sessionId: string; cliSessionId: string }> {
  const d0 = await h.send(roomId, '先看一下安装段')
  const e0 = await h.execution(roomId, d0.dispatch_id)
  await h.emit(e0.executor_session_id, { kind: 'text', delta: '看过了', ...stamp })
  await h.emit(e0.executor_session_id, { kind: 'turn_completed', ...stamp })
  await h.ended(roomId, d0.dispatch_id)
  await waitFor(async () => (await h.view(roomId)).dispatches.find(x => x.dispatch_id === d0.dispatch_id)?.state === 'settled', '第一轮结算')
  return { participantId: d0.target_participant_id, sessionId: e0.executor_session_id, cliSessionId: (await h.process(e0.executor_session_id)).sessionRef.sessionId }
}

/** 发一条派工，等它停在交付窗口（handing_off 已写、无 ExecutionRef），返回派工与 intent。 */
async function stuckInWindow(h: Harness, roomId: string, target: { participantId: string } | { comboRef: string }) {
  const sent = accepted(await h.services.dispatch.send({ roomId, clientMessageId: 'stuck', body: '把安装段补上 Windows 说明', mentions: [target], mode: 'discuss' }))
  assert.ok(sent.ok)
  const d = sent.dispatches[0]!
  const op = () => h.store.list('operations').find(o => o.dispatch_id === d.dispatch_id && o.phase === 'handing_off')
  await waitFor(() => op() !== undefined, '派工进入 handing_off')
  const intent = op()!.intent as { session_id: string; execution_id: string; mode: string }
  return { d, intent }
}

async function after(h: Harness, roomId: string, d: Dispatch): Promise<{ dispatch: Dispatch | undefined; executions: number }> {
  const view = await h.view(roomId)
  return { dispatch: view.dispatches.find(x => x.dispatch_id === d.dispatch_id), executions: view.executions.filter(e => e.dispatch_id === d.dispatch_id).length }
}

const anchorIn = (events: readonly unknown[], executionId: string) => JSON.stringify(events).includes(`"rpcId":"${executionId}"`)

test('J2① 会话从未创建 → failed(start_interrupted)，不写 ExecutionRef', async () => {
  const h = await createHarness()
  try {
    const { room } = await h.room('F037 J2 会话从未创建')
    const executors = h.services.executors as unknown as { start: () => Promise<never> }
    executors.start = never
    const { d, intent } = await stuckInWindow(h, room.room_id, { comboRef: CODEX })
    assert.equal(intent.mode, 'start')
    await assert.rejects(h.read(intent.session_id), (e: Error) => e.name === 'SessionPersistenceNotFoundError', '前提：真实上游认定该会话不存在')
    const opened = h.opened.length
    await h.restart()
    const r = await after(h, room.room_id, d)
    assert.deepEqual([r.dispatch?.state, r.dispatch?.failure_code], ['failed', 'start_interrupted'])
    assert.equal(r.executions, 0)
    assert.equal(h.opened.length, opened, '不重发')
  } finally { await h.close() }
})

test('J2② 会话已有该成员先前一轮、没有本次锚点 → failed(start_interrupted)，不写 ExecutionRef', async () => {
  const h = await createHarness()
  try {
    const { room } = await h.room('F037 J2 可读无本次锚点')
    const member = await memberWithOneTurn(h, room.room_id)
    const executors = h.services.executors as unknown as { continue: () => Promise<never> }
    executors.continue = never
    const { d, intent } = await stuckInWindow(h, room.room_id, { participantId: member.participantId })
    assert.deepEqual([intent.mode, intent.session_id], ['continue', member.sessionId], '续派选中该成员原会话')
    const log = await h.read(intent.session_id)
    assert.ok(log.events.length > 0, '前提：会话日志可读且有先前一轮')
    assert.equal(anchorIn(log.events, intent.execution_id), false, '前提：日志里没有本次锚点')
    const opened = h.opened.length
    await h.restart()
    const r = await after(h, room.room_id, d)
    assert.deepEqual([r.dispatch?.state, r.dispatch?.failure_code], ['failed', 'start_interrupted'])
    assert.equal(r.executions, 0)
    assert.equal(h.opened.length, opened, '不重发、不接管')
  } finally { await h.close() }
})

test('J2③ 日志里有本次锚点 → 补 ExecutionRef 与 submitted 后接管（在飞轮次补闭合 → interrupted）', async () => {
  const h = await createHarness()
  try {
    const { room } = await h.room('F037 J2 有本次锚点')
    const member = await memberWithOneTurn(h, room.room_id)
    const cli = await h.process(member.sessionId)
    cli.continue = never
    const { d, intent } = await stuckInWindow(h, room.room_id, { participantId: member.participantId })
    assert.equal(intent.session_id, member.sessionId)
    await waitFor(async () => anchorIn((await h.read(intent.session_id)).events, intent.execution_id), '前提：本次锚点已落盘')
    const opened = h.opened.length
    await h.restart()
    await waitFor(async () => (await after(h, room.room_id, d)).executions > 0, '对账补写 ExecutionRef')
    const exec = await h.execution(room.room_id, d.dispatch_id)
    assert.equal(exec.execution_id, intent.execution_id)
    assert.equal(exec.executor_session_id, member.sessionId)
    const r = await after(h, room.room_id, d)
    assert.ok(r.dispatch?.submitted_at, '先补过 submitted')
    assert.notEqual(r.dispatch?.failure_code, 'start_interrupted')
    assert.notEqual(r.dispatch?.failure_code, 'delivery_unknown')
    assert.deepEqual(h.opened.slice(opened), [{ executorId: 'codex', resumeSessionId: member.cliSessionId }], '接管：按原 CLI 会话续接，没有新起执行')
    await waitFor(async () => (await h.execution(room.room_id, d.dispatch_id)).observed_state === 'interrupted', '接管补闭合在飞轮次')
    await waitFor(async () => (await after(h, room.room_id, d)).dispatch?.failure_code === 'interrupted', '派工按执行结算')
  } finally { await h.close() }
})
