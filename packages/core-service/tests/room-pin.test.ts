/**
 * F038 T003（`IR-001` / `AC-009`；design §4）—— `orkestRooms.setPinned`：会话置顶写 Room optional `pinned`（经
 * `serializeRoomWrite` 链，同 `archiveRoom`），会话列表投影带出 `pinned`；重复置顶幂等；不存在的会话 `room_not_found`。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { roomListOf } from '../src/room-list.ts'
import { lifecycleHarness, ok, refused } from './support/lifecycle-harness.ts'

test('置顶 / 取消置顶：写 Room optional pinned；列表投影带出；重复幂等；不存在 room_not_found', async () => {
  const x = await lifecycleHarness()
  try {
    await x.addRoom('P', {}, true)
    assert.equal(roomListOf(x.h.f.store).find(r => r.roomId === 'P')?.pinned, false, '缺省未置顶')

    const pinned = ok(await x.lifecycle.setRoomPinned({ roomId: 'P', pinned: true }))
    assert.equal(pinned.pinned, true)
    assert.equal(roomListOf(x.h.f.store).find(r => r.roomId === 'P')?.pinned, true)
    assert.deepEqual(ok(await x.lifecycle.setRoomPinned({ roomId: 'P', pinned: true })), pinned, '重复置顶幂等')

    const unpinned = ok(await x.lifecycle.setRoomPinned({ roomId: 'P', pinned: false }))
    assert.equal(unpinned.pinned, false)
    assert.equal(roomListOf(x.h.f.store).find(r => r.roomId === 'P')?.pinned, false)

    assert.equal(refused(await x.lifecycle.setRoomPinned({ roomId: 'rom_missing', pinned: true })).code, 'room_not_found')
    assert.equal(refused(await x.lifecycle.setRoomPinned({ roomId: '', pinned: true })).code, 'invalid_input', '空 roomId → invalid_input（F038-CODE-024）')
    assert.equal(refused(await x.lifecycle.setRoomPinned({ roomId: 'P', pinned: 'yes' as never })).code, 'invalid_input', '非布尔 pinned → invalid_input')
  } finally { await x.h.f.close() }
})

test('置顶是一条独立写：除 pinned 外其它字段不变、落盘记录带 pinned', async () => {
  const x = await lifecycleHarness()
  try {
    const before = await x.addRoom('Q', {}, true)
    const after = ok(await x.lifecycle.setRoomPinned({ roomId: 'Q', pinned: true }))
    assert.deepEqual({ ...after, pinned: undefined }, { ...before, pinned: undefined }, '除 pinned 外字段不变')
    assert.equal(x.h.f.store.get('rooms', 'Q')?.pinned, true, '落盘记录带 pinned')
  } finally { await x.h.f.close() }
})
