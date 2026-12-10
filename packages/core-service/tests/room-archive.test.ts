/**
 * BUG-20261012008 —— 会话归档 / 恢复：只有用户结束的会话能归档（活跃 → invalid_transition；随任务结束的 → invalid_transition，
 * 归档整个任务即可）；归档只写 `archived_at`，恢复只去掉它，不改 state、不删任何记录；会话列表带出 `archivedAt`。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { roomListOf } from '../src/room-list.ts'
import { lifecycleHarness, ok, refused } from './support/lifecycle-harness.ts'

test('归档已结束的独立会话：只加 archived_at；重复归档幂等；列表带出 archivedAt；恢复去掉它、仍是已结束', async () => {
  const x = await lifecycleHarness()
  try {
    const ended = await x.addRoom('S', { state: 'ended', ended_at: x.h.f.now(), end_reason: 'user' }, true)
    const archived = ok(await x.lifecycle.archiveRoom({ roomId: 'S' }))
    assert.equal(typeof archived.archived_at, 'string')
    assert.deepEqual({ ...archived, archived_at: undefined }, { ...ended, archived_at: undefined }, '只多一个 archived_at')
    assert.deepEqual(ok(await x.lifecycle.archiveRoom({ roomId: 'S' })), archived, '重复归档不改时间')
    assert.equal(roomListOf(x.h.f.store).find(r => r.roomId === 'S')?.archivedAt, archived.archived_at)
    const restored = ok(await x.lifecycle.restoreRoom({ roomId: 'S' }))
    assert.deepEqual(restored, ended, '恢复后与归档前一致（仍是已结束）')
    assert.equal('archived_at' in x.h.f.store.get('rooms', 'S')!, false, '落盘记录不留 archived_at')
    assert.equal(roomListOf(x.h.f.store).find(r => r.roomId === 'S')?.archivedAt, undefined)
    assert.deepEqual(ok(await x.lifecycle.restoreRoom({ roomId: 'S' })), ended, '未归档时恢复是空操作')
  } finally { await x.h.f.close() }
})

test('不能归档：活跃会话、随任务结束的会话（invalid_transition）；不存在 room_not_found', async () => {
  const x = await lifecycleHarness()
  try {
    assert.equal(refused(await x.lifecycle.archiveRoom({ roomId: x.h.room.room_id })).code, 'invalid_transition')
    await x.addRoom('T', { state: 'ended', ended_at: x.h.f.now(), end_reason: 'task_lifecycle' })
    const r = refused(await x.lifecycle.archiveRoom({ roomId: 'T' }))
    assert.equal(r.code, 'invalid_transition')
    assert.match(r.message, /归档整个任务/)
    assert.equal(refused(await x.lifecycle.archiveRoom({ roomId: 'rom_missing' })).code, 'room_not_found')
    assert.equal(refused(await x.lifecycle.restoreRoom({ roomId: 'rom_missing' })).code, 'room_not_found')
    assert.equal(x.h.f.store.get('rooms', 'T')?.archived_at, undefined)
  } finally { await x.h.f.close() }
})

test('任务内用户结束的会话也能归档', async () => {
  const x = await lifecycleHarness()
  try {
    await x.addRoom('R2', { state: 'ended', ended_at: x.h.f.now() })
    assert.equal(typeof ok(await x.lifecycle.archiveRoom({ roomId: 'R2' })).archived_at, 'string', 'end_reason 缺省读作 user')
  } finally { await x.h.f.close() }
})
