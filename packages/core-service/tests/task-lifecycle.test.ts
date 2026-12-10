/**
 * F011 T015（`FR-010`、`FR-011`、`DR-002`、`DR-004`、`AC-010`、`AC-011`、`AC-018`；design §5「关闭 / 从 open 归档阶段」「重新打开 / 恢复阶段」）——
 * 任务生命周期动作：
 * - 关闭：先停再关 → `commit_task`（lifecycle / closed_at）→ `commit_rooms`（全部 active Room 结束，end_reason = task_lifecycle）
 *   → `commit_adoption`（无决定性事件的已结算派工判 adopted）→ `commit_events`；
 * - 归档（open / closed 两种起点，记 archived_from）、重新打开 / 恢复（恢复集合 = 全部 task_lifecycle 结束的 Room，仅最终 open 时恢复）；
 * - 指纹不符 scope_changed、非法转移 invalid_transition、停不下来 stop_failed（带 dispatchId / reason，任务不变）；
 * - 三段序列：关闭 → 归档 → 恢复到 closed → 重新打开；open → 归档 → 恢复 open；closed → 归档 → 恢复 closed。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { lifecycleOpIdOf } from '@qiaozhi/orkest-core-domain'
import type { Room } from '@qiaozhi/orkest-core-domain'

import { CLAUDE, ZCODE } from './support/dispatch-harness.ts'
import { lifecycleHarness, ok, refused } from './support/lifecycle-harness.ts'
import type { LifecycleHarness } from './support/lifecycle-harness.ts'
import { answered, delivered, reload } from './support/mode-harness.ts'

const T = (x: LifecycleHarness) => x.h.task.task_id
const roomOf = (x: LifecycleHarness, id: string): Room => x.h.f.store.get('rooms', id)!
const taskOf = (x: LifecycleHarness) => x.h.f.store.get('tasks', T(x))!
const fp = async (x: LifecycleHarness, action: 'close' | 'archive' = 'close') => ok(await x.lifecycle.previewWindDown({ scope: { taskId: T(x) }, action })).fingerprint
const close = async (x: LifecycleHarness, key = 'close-1') => x.lifecycle.closeTask({ taskId: T(x), fingerprint: await fp(x), idempotencyKey: key })
const archive = async (x: LifecycleHarness, key: string) => x.lifecycle.archiveTask({ taskId: T(x), fingerprint: await fp(x, 'archive'), idempotencyKey: key })

test('关闭（无在飞）：任务 closed + closed_at；全部活跃会话随任务结束、用户结束的不动；采纳判定；事件一条一动作 + 每个随任务结束的会话一条', async () => {
  const x = await lifecycleHarness()
  try {
    const impl = await answered(x.h, 'm-1', 'implement', '写好了。')
    assert.equal(reload(x.h, impl.dispatch_id).adoption, 'pending')
    await x.addRoom('R2')
    await x.addRoom('R3', { state: 'ended', ended_at: x.h.f.now(), end_reason: 'user' })
    const task = ok(await close(x))
    assert.deepEqual([task.lifecycle, typeof task.closed_at], ['closed', 'string'])
    assert.deepEqual([roomOf(x, x.h.room.room_id).state, roomOf(x, x.h.room.room_id).end_reason], ['ended', 'task_lifecycle'])
    assert.deepEqual([roomOf(x, 'R2').state, roomOf(x, 'R2').end_reason], ['ended', 'task_lifecycle'])
    assert.equal(roomOf(x, 'R3').end_reason, 'user')
    assert.equal(reload(x.h, impl.dispatch_id).adoption, 'adopted', '关闭即采纳')
    const events = x.h.f.store.list('lifecycle_events')
    const closed = events.filter(e => e.kind === 'task_closed')
    assert.equal(closed.length, 1)
    assert.deepEqual([...(closed[0]!.detail.room_ids ?? [])].sort(), [x.h.room.room_id, 'R2'].sort())
    const ended = events.filter(e => e.kind === 'room_ended')
    assert.deepEqual(ended.map(e => [e.room_id, e.actor, e.detail.reason]).sort(), [[x.h.room.room_id, 'system', 'task_lifecycle'], ['R2', 'system', 'task_lifecycle']].sort())
    assert.equal(x.h.f.store.get('operations', lifecycleOpIdOf('close', 'close-1'))?.state, 'settled')
  } finally { await x.h.f.close() }
})

test('关闭（有在飞、含推荐与排期）：先停再关，事件记被停止与作废的派工；之后往该任务发消息被拒', async () => {
  const x = await lifecycleHarness()
  try {
    x.stopsPromptly()
    const a = await delivered(x.h, 'm-1', 'implement')
    const b = await delivered(x.h, 'm-2', 'implement', [CLAUDE.comboRef])
    const rec = await x.propose()
    const sched = await x.propose(x.h.room.room_id, Date.UTC(2026, 9, 12, 12))
    const preview = ok(await x.lifecycle.previewWindDown({ scope: { taskId: T(x) }, action: 'close' }))
    assert.equal(preview.inFlight.length, 2)
    ok(await x.lifecycle.closeTask({ taskId: T(x), fingerprint: preview.fingerprint, idempotencyKey: 'c' }))
    assert.deepEqual([reload(x.h, a.dispatch_id).state, reload(x.h, b.dispatch_id).state], ['settled', 'settled'])
    assert.deepEqual([reload(x.h, rec.dispatch_id).state, reload(x.h, sched.dispatch_id).state], ['cancelled', 'cancelled'])
    const ev = x.h.f.store.list('lifecycle_events').find(e => e.kind === 'task_closed')!
    assert.deepEqual([...(ev.detail.stopped ?? [])].sort(), [a.dispatch_id, b.dispatch_id].sort())
    assert.deepEqual([...(ev.detail.voided ?? [])].sort(), [rec.dispatch_id, sched.dispatch_id].sort())
    assert.equal(reload(x.h, a.dispatch_id).adoption, 'pending', '主动停止不判采纳')
    const sent = await x.h.dispatch.send({ roomId: x.h.room.room_id, clientMessageId: 'after', body: '@codex', mentions: [{ comboRef: CLAUDE.comboRef }], mode: 'implement' })
    assert.equal(refused(sent).code, 'task_closed')
  } finally { await x.h.f.close() }
})

test('停不下来：stop_failed 带 dispatchId 与原因，任务保持 open、会话不结束、闸解除（操作 failed）', async () => {
  const x = await lifecycleHarness()
  try {
    const z = await delivered(x.h, 'm-1', 'implement', [ZCODE.comboRef])
    x.h.executors.setCapabilities('zcode', { stop: false })
    const r = refused(await close(x))
    assert.deepEqual([r.code, r.dispatchId], ['stop_failed', z.dispatch_id])
    assert.match(r.message, /停不下来/u)
    assert.match(r.reason ?? '', /等它跑完再关/u)
    assert.equal(taskOf(x).lifecycle, 'open')
    assert.equal(roomOf(x, x.h.room.room_id).state, 'active')
    assert.equal(x.h.f.store.get('operations', lifecycleOpIdOf('close', 'close-1'))?.state, 'failed')
    assert.equal(refused(await close(x)).code, 'stop_failed', '同键重放返回原失败；再试须新键')
  } finally { await x.h.f.close() }
})

test('指纹不符 → scope_changed（零写入）；非法转移 → invalid_transition', async () => {
  const x = await lifecycleHarness()
  try {
    const stale = await fp(x)
    await x.propose()
    assert.equal(refused(await x.lifecycle.closeTask({ taskId: T(x), fingerprint: stale, idempotencyKey: 'c1' })).code, 'scope_changed')
    assert.equal(x.h.f.store.list('operations').filter(o => o.kind === 'lifecycle').length, 0)
    assert.equal(refused(await x.lifecycle.reopenTask({ taskId: T(x), idempotencyKey: 'r1' })).code, 'invalid_transition')
    assert.equal(refused(await x.lifecycle.restoreTask({ taskId: T(x), idempotencyKey: 'r2' })).code, 'invalid_transition')
    ok(await close(x, 'c2'))
    assert.equal(refused(await x.lifecycle.previewWindDown({ scope: { taskId: T(x) }, action: 'close' })).code, 'invalid_transition', '已关闭的任务不再预览关闭')
    assert.equal(refused(await x.lifecycle.closeTask({ taskId: T(x), fingerprint: stale, idempotencyKey: 'c3' })).code, 'invalid_transition')
    assert.equal(refused(await x.lifecycle.closeTask({ taskId: 'tsk_missing', fingerprint: stale, idempotencyKey: 'c4' })).code, 'task_not_found')
  } finally { await x.h.f.close() }
})

test('重新打开：任务回到 open、只恢复随任务结束的会话（A、C），用户结束的 B 保持结束；已判的采纳不回落；能再派工', async () => {
  const x = await lifecycleHarness()
  try {
    const impl = await answered(x.h, 'm-1', 'implement', '写好了。')
    await x.addRoom('C')
    await x.addRoom('B', { state: 'ended', ended_at: x.h.f.now(), end_reason: 'user' })
    ok(await close(x))
    const task = ok(await x.lifecycle.reopenTask({ taskId: T(x), idempotencyKey: 'r1' }))
    assert.equal(task.lifecycle, 'open')
    assert.equal(typeof task.closed_at, 'string', 'closed_at 保留最近一次')
    for (const id of [x.h.room.room_id, 'C']) assert.deepEqual([roomOf(x, id).state, roomOf(x, id).end_reason, roomOf(x, id).ended_at], ['active', undefined, undefined], id)
    assert.deepEqual([roomOf(x, 'B').state, roomOf(x, 'B').end_reason], ['ended', 'user'])
    assert.equal(reload(x.h, impl.dispatch_id).adoption, 'adopted')
    const kinds = x.h.f.store.list('lifecycle_events').map(e => e.kind)
    assert.equal(kinds.filter(k => k === 'task_reopened').length, 1)
    assert.equal(kinds.filter(k => k === 'room_reopened').length, 2)
    assert.ok((await x.h.dispatch.send({ roomId: x.h.room.room_id, clientMessageId: 'again', body: '@claude', mentions: [{ comboRef: CLAUDE.comboRef }], mode: 'implement' })).ok)
  } finally { await x.h.f.close() }
})

test('序列：关闭 → 归档（from closed）→ 恢复到 closed → 重新打开：A / C 在最后一步恢复，B 始终结束', async () => {
  const x = await lifecycleHarness()
  try {
    await x.addRoom('C')
    await x.addRoom('B', { state: 'ended', ended_at: x.h.f.now(), end_reason: 'user' })
    ok(await close(x))
    const archived = ok(await archive(x, 'a1'))
    assert.deepEqual([archived.lifecycle, archived.archived_from], ['archived', 'closed'])
    const restored = ok(await x.lifecycle.restoreTask({ taskId: T(x), idempotencyKey: 's1' }))
    assert.equal(restored.lifecycle, 'closed')
    for (const id of [x.h.room.room_id, 'C', 'B']) assert.equal(roomOf(x, id).state, 'ended', `${id} 恢复到 closed 时会话保持结束`)
    ok(await x.lifecycle.reopenTask({ taskId: T(x), idempotencyKey: 'r1' }))
    assert.deepEqual([x.h.room.room_id, 'C', 'B'].map(id => roomOf(x, id).state), ['active', 'active', 'ended'])
  } finally { await x.h.f.close() }
})

test('序列：open → 归档 → 恢复 open（会话随归档结束、随恢复回来）；closed → 归档 → 恢复 closed（会话保持结束）', async () => {
  const x = await lifecycleHarness()
  try {
    await x.addRoom('C')
    const archived = ok(await archive(x, 'a1'))
    assert.deepEqual([archived.lifecycle, archived.archived_from], ['archived', 'open'])
    assert.deepEqual([roomOf(x, 'C').state, roomOf(x, 'C').end_reason], ['ended', 'task_lifecycle'])
    assert.equal(refused(await x.h.dispatch.send({ roomId: 'C', clientMessageId: 'z', body: '@claude', mentions: [{ comboRef: CLAUDE.comboRef }], mode: 'implement' })).code, 'task_archived')
    const restored = ok(await x.lifecycle.restoreTask({ taskId: T(x), idempotencyKey: 's1' }))
    assert.equal(restored.lifecycle, 'open')
    assert.deepEqual([roomOf(x, 'C').state, roomOf(x, x.h.room.room_id).state], ['active', 'active'])
    ok(await close(x, 'c2'))
    ok(await archive(x, 'a2'))
    assert.equal(ok(await x.lifecycle.restoreTask({ taskId: T(x), idempotencyKey: 's2' })).lifecycle, 'closed')
    assert.equal(roomOf(x, 'C').state, 'ended')
  } finally { await x.h.f.close() }
})

test('同键重放：settled 原样返回；同键异参 idempotency_conflict', async () => {
  const x = await lifecycleHarness()
  try {
    const f = await fp(x)
    const first = ok(await x.lifecycle.closeTask({ taskId: T(x), fingerprint: f, idempotencyKey: 'k' }))
    const again = ok(await x.lifecycle.closeTask({ taskId: T(x), fingerprint: 'whatever', idempotencyKey: 'k' }))
    assert.equal(again.closed_at, first.closed_at, '指纹只在首次比对')
    assert.equal(refused(await x.lifecycle.closeTask({ taskId: 'tsk_other', fingerprint: f, idempotencyKey: 'k' })).code, 'idempotency_conflict')
  } finally { await x.h.f.close() }
})
