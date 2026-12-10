/**
 * F011 T013（`FR-009`、`IR-004`、`AC-009`；design §5「作用域可写判定」「调用它的入口」，DOC-004）——作用域闸接到全部派工入口：
 * - 临时闸（作用域有 pending 生命周期操作）→ `scope_closing`：普通发送、推荐确认（原样 / 修改后 / 按推荐发送）、落推荐、排期到点检查、
 *   协调调用发起；按有效任务覆盖同任务的全部 Room，Room 作用域的操作只闸该 Room；
 * - 持久状态 → `task_closed` / `task_archived` / `room_ended`（已结束会话拒绝消息，FR-006）；
 * - 普通交付 `deliver` 的两个临界段：不可写以返回值结算为 `scope_closing`（静默失效 #13），不进 handing_off、不调执行器；
 * - 结构断言锁住入口清单与调用。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { dispatchStartOperationIdOf } from '@qiaozhi/orkest-core-domain'
import type { Dispatch, Room } from '@qiaozhi/orkest-core-domain'

import { CoordinatorService } from '../src/logic.ts'
import type { Rejection } from '../src/logic.ts'
import { ensureUserParticipant } from '../src/room-writer.ts'
import { CLAUDE, CODEX, DEFAULT_FACTS, dispatchHarness } from './support/dispatch-harness.ts'
import { reload, sendMode } from './support/mode-harness.ts'
import { SCOPE_GATE_ENTRIES as ENTRIES, bodyOf } from './support/dispatch-entries.ts'

type H = Awaited<ReturnType<typeof dispatchHarness>>

async function harness(facts?: () => Promise<typeof DEFAULT_FACTS>) {
  const h = await dispatchHarness({ f005: { facts: facts ?? (() => DEFAULT_FACTS) } })
  const coordinator = new CoordinatorService({ ...h.f, comboFacts: async () => DEFAULT_FACTS }, h.dispatch)
  coordinator.attach()
  return { h, coordinator }
}

/** 直接立一条 pending 的生命周期操作（WindDown 挂闸时写的就是它）。 */
async function hold(h: H, scope: { taskId: string } | { roomId: string }, action = 'close'): Promise<void> {
  await h.f.store.put('operations', {
    operation_id: `opl_hold_${'taskId' in scope ? scope.taskId : scope.roomId}`, kind: 'lifecycle', state: 'pending', phase: 'closing', created_at: h.f.now(),
    intent: { action, scope, request: scope, targets: {} },
  })
}

async function room(h: H, id: string, taskId?: string, state: Room['state'] = 'active'): Promise<void> {
  await h.f.store.put('rooms', { room_id: id, ...(taskId === undefined ? {} : { task_id: taskId }), title: id, state, created_at: h.f.now() })
  await ensureUserParticipant(h.f, id)
}

const code = (r: unknown): string | undefined => (typeof r === 'object' && r !== null && 'code' in r ? (r as Rejection).code : undefined)
const send = (h: H, roomId: string, id: string) => h.dispatch.send({ roomId, clientMessageId: id, body: '@codex 干活', mentions: [{ comboRef: CODEX.comboRef }], mode: 'implement' })

async function propose(h: H, roomId: string, sourceId: string, notBefore?: number): Promise<Dispatch | Rejection> {
  return h.dispatch.propose({
    roomId, origin: 'member_recommended', sourceId, comboRef: CLAUDE.comboRef, mode: 'implement', instruction: '接着做',
    recommendation: { source: 'member', suggestion_id: sourceId, action: notBefore === undefined ? 'next_member' : 'pause_until_quota', rule: 'member_handoff', reason: 'r' },
    ...(notBefore === undefined ? {} : { notBefore }),
  })
}

test('任务作用域正在关闭：同任务的每个 Room 都拒绝发送（不写消息），独立 Room 照常', async () => {
  const { h } = await harness()
  try {
    await room(h, 'R2', h.task.task_id)
    await room(h, 'S')
    await hold(h, { taskId: h.task.task_id })
    const before = h.f.store.list('messages').length
    assert.equal(code(await send(h, h.room.room_id, 'm-1')), 'scope_closing')
    assert.equal(code(await send(h, 'R2', 'm-2')), 'scope_closing')
    assert.equal(h.f.store.list('messages').length, before, '被拒的发送不写消息')
    const solo = await send(h, 'S', 'm-3')
    assert.ok(solo.ok, JSON.stringify(solo))
  } finally { await h.f.close() }
})

test('Room 作用域的操作（结束会话 / 转成任务）只闸该 Room，同任务的其它 Room 照常', async () => {
  const { h } = await harness()
  try {
    await room(h, 'R2', h.task.task_id)
    await hold(h, { roomId: 'R2' }, 'end_room')
    assert.equal(code(await send(h, 'R2', 'm-1')), 'scope_closing')
    assert.ok((await send(h, h.room.room_id, 'm-2')).ok)
  } finally { await h.f.close() }
})

test('推荐相关入口：落推荐、原样确认、修改后确认、按推荐发送、排期到点检查、协调调用发起都被闸住（零写入）', async () => {
  const { h, coordinator } = await harness()
  try {
    const rec = await propose(h, h.room.room_id, 'hs-1') as Dispatch
    const sched = await propose(h, h.room.room_id, 'hs-2', Date.UTC(2026, 9, 12, 12)) as Dispatch
    await hold(h, { taskId: h.task.task_id })
    assert.equal(code(await propose(h, h.room.room_id, 'hs-3')), 'scope_closing')
    assert.equal(code(await coordinator.confirm(rec.dispatch_id, { idempotencyKey: 'c-1' })), 'scope_closing')
    assert.equal(code(await coordinator.confirmModified(rec.dispatch_id, { idempotencyKey: 'c-2', instruction: '改一下' })), 'scope_closing')
    const bySend = await coordinator.confirmBySend({ roomId: h.room.room_id, clientMessageId: 'c-3', body: '按推荐', mentions: [{ comboRef: CLAUDE.comboRef }], recommendationId: rec.dispatch_id })
    assert.equal(code(bySend), 'scope_closing')
    assert.equal(reload(h, rec.dispatch_id).state, 'proposed')
    const checked = await h.dispatch.recordScheduleCheck(sched.dispatch_id, { notBefore: sched.not_before!, at: h.f.now(), result: 'postponed', newNotBefore: '2026-10-12T13:00:00.000Z' })
    assert.equal(checked, undefined, '排期检查不写')
    assert.equal(reload(h, sched.dispatch_id).schedule_check, undefined)
    assert.equal(code(await coordinator.askCoordinator(h.room.room_id, { reason: 'user_asked', idempotencyKey: 'ask-1' })), 'scope_closing')
    assert.equal(h.f.store.list('coordinator_calls').length, 0)
  } finally { await h.f.close() }
})

test('持久状态：任务已关闭 / 已归档、会话已结束（任务内与独立）分别拒绝 task_closed / task_archived / room_ended', async () => {
  const { h } = await harness()
  try {
    const task = h.f.store.get('tasks', h.task.task_id)!
    await h.f.store.put('tasks', { ...task, lifecycle: 'closed', closed_at: h.f.now() })
    assert.equal(code(await send(h, h.room.room_id, 'm-1')), 'task_closed')
    await h.f.store.put('tasks', { ...task, lifecycle: 'archived', archived_from: 'open', archived_at: h.f.now() })
    assert.equal(code(await send(h, h.room.room_id, 'm-2')), 'task_archived')
    await h.f.store.put('tasks', task)
    await room(h, 'R_end', h.task.task_id, 'ended')
    await room(h, 'S_end', undefined, 'ended')
    assert.equal(code(await send(h, 'R_end', 'm-3')), 'room_ended')
    assert.equal(code(await send(h, 'S_end', 'm-4')), 'room_ended')
  } finally { await h.f.close() }
})

test('deliver 第一个临界段：pending_start 之后挂闸 → 以返回值结算为 scope_closing，不进 handing_off、不调执行器', async () => {
  const { h } = await harness()
  try {
    const d = await sendMode(h, 'm-1', 'implement')
    await hold(h, { taskId: h.task.task_id })
    await h.elapse()
    const done = reload(h, d.dispatch_id)
    assert.deepEqual([done.state, done.failure_code], ['failed', 'scope_closing'])
    assert.notEqual(h.f.store.get('operations', dispatchStartOperationIdOf(d.dispatch_id))?.phase, 'handing_off')
    assert.equal(h.executors.calls.start.length, 0)
  } finally { await h.f.close() }
})

test('deliver 第二个临界段：交付途中（协作元信息取事实时）挂闸 → 推进 handing_off 之前结算为 scope_closing', async () => {
  let arm: (() => Promise<void>) | undefined
  const { h } = await harness(async () => { const go = arm; arm = undefined; await go?.(); return DEFAULT_FACTS })
  try {
    const d = await sendMode(h, 'm-1', 'implement')
    arm = () => hold(h, { taskId: h.task.task_id })
    await h.elapse()
    assert.equal(arm, undefined, '挂闸发生在交付途中')
    assert.deepEqual([reload(h, d.dispatch_id).state, reload(h, d.dispatch_id).failure_code], ['failed', 'scope_closing'])
    assert.equal(h.executors.calls.start.length, 0)
  } finally { await h.f.close() }
})

test('结构：入口清单逐个调用闸（deliver 两个临界段各一次）', () => {
  for (const [file, name, times, gate = 'scopeWritable('] of ENTRIES) {
    const source = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')
    const calls = bodyOf(source, name).split(gate).length - 1
    assert.ok(calls >= times, `${file} ${name} 调用 ${gate} ${calls} 次，至少 ${times} 次`)
  }
})

test('F011-CODE-004：协调调用的异步准备期间任务被关闭——准备完成后再判作用域，不登记调用、不启动载体，拒绝写明原因', async () => {
  let release: (() => void) | undefined
  const gate = new Promise<void>(r => { release = r })
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  const coordinator = new CoordinatorService({ ...h.f, comboFacts: async () => { await gate; return DEFAULT_FACTS } }, h.dispatch)
  coordinator.attach()
  try {
    const pending = coordinator.askCoordinator(h.room.room_id, { reason: 'user_asked', idempotencyKey: 'ask-race' })
    await new Promise(r => setTimeout(r, 5))
    const task = h.f.store.get('tasks', h.task.task_id)!
    await h.f.store.put('tasks', { ...task, lifecycle: 'closed', closed_at: h.f.now() })
    release?.()
    assert.equal(code(await pending), 'task_closed')
    assert.equal(h.f.store.list('coordinator_calls').length, 0, '不登记 pending、不启动载体')
  } finally { await h.f.close() }
})
