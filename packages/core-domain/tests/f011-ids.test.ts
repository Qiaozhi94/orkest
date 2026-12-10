/**
 * F011 T005（`DR-003`、`DR-008`；design §3「键」，DOC-009）——目标版本、生命周期事件 / 操作、独立 Room 创建的确定性 id：
 * 同输入同 id、异输入异 id、各种类不撞；全部 path-safe，且**经真实 `CoreStore.put`** 落盘（不只比正则）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createCoreStore } from '../../core-storage/src/index.ts'
import { bootRealDomain, tempRoot } from '../../core-storage/tests/support/real-domain.ts'
import {
  goalRevisionIdOf, isPathSafeId, lifecycleEventIdOf, lifecycleOpIdOf, roomCreationIdsOf, taskCreationIdsOf,
} from '../src/index.ts'

const AT = '2026-10-12T10:00:00.000Z'

test('同输入同 id；版本号、序号、动作、幂等键任一不同即不同 id', () => {
  assert.equal(goalRevisionIdOf('tsk_1', 2), goalRevisionIdOf('tsk_1', 2))
  assert.notEqual(goalRevisionIdOf('tsk_1', 2), goalRevisionIdOf('tsk_1', 3))
  assert.notEqual(goalRevisionIdOf('tsk_1', 2), goalRevisionIdOf('tsk_2', 2))
  assert.equal(lifecycleOpIdOf('close', 'k1'), lifecycleOpIdOf('close', 'k1'))
  assert.notEqual(lifecycleOpIdOf('close', 'k1'), lifecycleOpIdOf('archive', 'k1'))
  assert.notEqual(lifecycleOpIdOf('close', 'k1'), lifecycleOpIdOf('close', 'k2'))
  const op = lifecycleOpIdOf('close', 'k1')
  assert.equal(lifecycleEventIdOf(op, 0), lifecycleEventIdOf(op, 0))
  assert.notEqual(lifecycleEventIdOf(op, 0), lifecycleEventIdOf(op, 1))
  assert.deepEqual(roomCreationIdsOf('k1'), roomCreationIdsOf('k1'))
  assert.notEqual(roomCreationIdsOf('k1').room_id, roomCreationIdsOf('k2').room_id)
})

test('无拼接歧义、各种类不撞：独立 Room 与新建任务的主 Room 同键不同 id', () => {
  assert.notEqual(lifecycleOpIdOf('a|b', 'c'), lifecycleOpIdOf('a', 'b|c'))
  const room = roomCreationIdsOf('k1')
  const task = taskCreationIdsOf('k1')
  assert.notEqual(room.room_id, task.room_id)
  assert.notEqual(room.idempotency_key, task.idempotency_key)
  assert.match(goalRevisionIdOf('t', 1), /^tgr_/)
  assert.match(lifecycleEventIdOf('o', 0), /^lce_/)
  assert.match(lifecycleOpIdOf('close', 'k'), /^opl_/)
  assert.match(room.room_id, /^rom_/)
})

test('含 `:` `/` `.` 的输入派生出的 id 都 path-safe，并经真实 CoreStore.put 落盘、重开读回', async () => {
  const nasty = 'client:1/../x.y'
  const goalId = goalRevisionIdOf(nasty, 1)
  const opId = lifecycleOpIdOf('link_to_task', nasty)
  const eventId = lifecycleEventIdOf(opId, 3)
  const room = roomCreationIdsOf(nasty)
  for (const id of [goalId, opId, eventId, room.room_id, room.idempotency_key]) assert.ok(isPathSafeId(id), id)

  const tmp = await tempRoot()
  try {
    const a = await bootRealDomain(tmp.root)
    const s1 = createCoreStore(a.facility)
    await s1.open()
    await s1.put('task_goals', { id: goalId, task_id: 'tsk_1', revision: 1, goal: 'g', set_at: AT })
    await s1.put('operations', { operation_id: opId, kind: 'lifecycle', state: 'pending', phase: 'link_room', created_at: AT })
    await s1.put('lifecycle_events', { event_id: eventId, kind: 'room_linked', room_id: room.room_id, actor: 'user', at: AT, detail: { task_id: 'tsk_1' } })
    await s1.put('rooms', { room_id: room.room_id, title: 't', state: 'active', created_at: AT })
    await s1.put('idempotency', { idempotency_key: room.idempotency_key, kind: 'start_room', object_id: room.room_id, created_at: AT })
    await s1.close()
    await a.dispose()

    const b = await bootRealDomain(tmp.root)
    const s2 = createCoreStore(b.facility)
    await s2.open()
    assert.equal(s2.get('task_goals', goalId)?.goal, 'g')
    assert.equal(s2.get('operations', opId)?.kind, 'lifecycle')
    assert.equal(s2.get('lifecycle_events', eventId)?.kind, 'room_linked')
    assert.equal(s2.get('rooms', room.room_id)?.task_id, undefined)
    assert.equal(s2.get('idempotency', room.idempotency_key)?.object_id, room.room_id)
    await s2.close()
    await b.dispose()
  } finally { await tmp.cleanup() }
})
