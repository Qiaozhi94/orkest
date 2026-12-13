/**
 * F011 T016（`FR-006`、`FR-009`、`TR-001`、`AC-006`；design §5「结束会话阶段」）——会话（Room）的重命名与结束：
 * - 重命名：Room 链内现读现写、只改 title；空标题 invalid_input；不存在 room_not_found；独立与任务内都可改；
 * - 结束：先停再关（同任务的其它 Room 不受影响）→ `commit_room`（ended + ended_at + end_reason = user）→ `commit_events`；
 *   已结束 → room_ended；指纹不符 → scope_changed；停不下来 → stop_failed、会话保持活跃；结束后拒绝消息（room_ended），记录可读。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { lifecycleOpIdOf } from '@qiaozhi/orkest-core-domain'

import { CLAUDE, CODEX, ZCODE } from './support/dispatch-harness.ts'
import { lifecycleHarness, ok, refused } from './support/lifecycle-harness.ts'
import type { LifecycleHarness } from './support/lifecycle-harness.ts'
import { answered, delivered, reload } from './support/mode-harness.ts'

const fpOf = async (x: LifecycleHarness, roomId: string) => ok(await x.lifecycle.previewWindDown({ scope: { roomId }, action: 'end_room' })).fingerprint
const end = async (x: LifecycleHarness, roomId: string, key = 'end-1') => x.lifecycle.endRoom({ roomId, fingerprint: await fpOf(x, roomId), idempotencyKey: key })

test('重命名：只改标题（trim）；空标题 invalid_input；不存在 room_not_found；独立会话也可改', async () => {
  const x = await lifecycleHarness()
  try {
    const before = x.h.f.store.get('rooms', x.h.room.room_id)!
    const renamed = ok(await x.lifecycle.renameRoom({ roomId: x.h.room.room_id, title: '  调研会话  ' }))
    assert.deepEqual(renamed, { ...before, title: '调研会话', title_source: 'manual' })
    assert.equal(refused(await x.lifecycle.renameRoom({ roomId: x.h.room.room_id, title: '   ' })).code, 'invalid_input')
    assert.equal(refused(await x.lifecycle.renameRoom({ roomId: 'rom_missing', title: 'x' })).code, 'room_not_found')
    await x.addRoom('S', {}, true)
    assert.equal(ok(await x.lifecycle.renameRoom({ roomId: 'S', title: '独立' })).title, '独立')
  } finally { await x.h.f.close() }
})

test('结束会话（无在飞）：ended + end_reason = user + 事件；之后拒绝消息（room_ended），消息与派工仍可读；同任务其它会话照常', async () => {
  const x = await lifecycleHarness()
  try {
    const done = await answered(x.h, 'm-1', 'implement', '写好了。')
    await x.addRoom('R2')
    const room = ok(await end(x, x.h.room.room_id))
    assert.deepEqual([room.state, room.end_reason, typeof room.ended_at], ['ended', 'user', 'string'])
    const ev = x.h.f.store.list('lifecycle_events').filter(e => e.kind === 'room_ended')
    assert.deepEqual(ev.map(e => [e.room_id, e.actor, e.detail.reason]), [[x.h.room.room_id, 'user', 'user']])
    assert.equal(refused(await x.h.dispatch.send({ roomId: x.h.room.room_id, clientMessageId: 'z', body: '@codex', mentions: [{ comboRef: CODEX.comboRef }], mode: 'implement' })).code, 'room_ended')
    assert.equal(reload(x.h, done.dispatch_id).state, 'settled', '记录可读')
    assert.ok((await x.h.dispatch.send({ roomId: 'R2', clientMessageId: 'y', body: '@codex', mentions: [{ comboRef: CODEX.comboRef }], mode: 'implement' })).ok)
    assert.equal(refused(await x.lifecycle.previewWindDown({ scope: { roomId: x.h.room.room_id }, action: 'end_room' })).code, 'room_ended')
    assert.equal(refused(await x.lifecycle.endRoom({ roomId: x.h.room.room_id, fingerprint: 'x', idempotencyKey: 'end-2' })).code, 'room_ended')
  } finally { await x.h.f.close() }
})

test('结束会话（有在飞）：先停再结束，只停本会话的成员；事件记被停止的派工', async () => {
  const x = await lifecycleHarness()
  try {
    x.stopsPromptly()
    await x.addRoom('R2')
    const here = await delivered(x.h, 'm-1', 'implement')
    const there = await delivered(x.h, 'm-2', 'implement', [CLAUDE.comboRef], { roomId: 'R2' })
    const preview = ok(await x.lifecycle.previewWindDown({ scope: { roomId: x.h.room.room_id }, action: 'end_room' }))
    assert.deepEqual(preview.inFlight.map(i => i.dispatchId), [here.dispatch_id])
    ok(await x.lifecycle.endRoom({ roomId: x.h.room.room_id, fingerprint: preview.fingerprint, idempotencyKey: 'e' }))
    assert.deepEqual([reload(x.h, here.dispatch_id).state, reload(x.h, there.dispatch_id).state], ['settled', 'submitted'])
    const ev = x.h.f.store.list('lifecycle_events').find(e => e.kind === 'room_ended')!
    assert.deepEqual(ev.detail.stopped, [here.dispatch_id])
  } finally { await x.h.f.close() }
})

test('结束会话：停不下来 → stop_failed、会话保持活跃；指纹不符 → scope_changed；同键重放原样返回', async () => {
  const x = await lifecycleHarness()
  try {
    x.h.executors.setCapabilities('zcode', { stop: false })
    await delivered(x.h, 'm-1', 'implement', [ZCODE.comboRef])
    assert.equal(refused(await end(x, x.h.room.room_id)).code, 'stop_failed')
    assert.equal(x.h.f.store.get('rooms', x.h.room.room_id)?.state, 'active')
    await x.addRoom('R2')
    const stale = await fpOf(x, 'R2')
    await x.propose('R2')
    assert.equal(refused(await x.lifecycle.endRoom({ roomId: 'R2', fingerprint: stale, idempotencyKey: 'e2' })).code, 'scope_changed')
    const fresh = await fpOf(x, 'R2')
    const first = ok(await x.lifecycle.endRoom({ roomId: 'R2', fingerprint: fresh, idempotencyKey: 'e3' }))
    assert.deepEqual(ok(await x.lifecycle.endRoom({ roomId: 'R2', fingerprint: 'ignored', idempotencyKey: 'e3' })), first)
    assert.equal(x.h.f.store.get('operations', lifecycleOpIdOf('end_room', 'e3'))?.state, 'settled')
  } finally { await x.h.f.close() }
})
