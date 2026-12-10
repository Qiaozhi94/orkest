/**
 * T015 — `orkestTasks` 与 `orkestRooms`（spec FR-001 / FR-002 / IR-001 / IR-002；AC-001 / AC-012）。
 *
 * - 创建任务即建主 Room 与用户参与者；不创建 Coordinator 参与者（ADR-0011）；
 * - 同一幂等键重复创建返回同一对象；中途崩溃后重试补齐、不改写已写记录；
 * - 不提供 `work_state` 写接口；参与者与消息的写入口只在包内可见（供 `send` 调用）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { defaultMemberIdOf, taskCreationIdsOf, userParticipantIdOf } from '@qiaozhi/orkest-core-domain'

import * as publicApi from '../src/logic.ts'
import { RoomService, TaskService } from '../src/logic.ts'
import { RoomWriter } from '../src/room-writer.ts'
import { coreFixture } from './support/core.ts'

test('创建任务：同时建主 Room 与唯一的用户参与者，Task.work_state 恒为 idle', async () => {
  const f = await coreFixture()
  try {
    const tasks = new TaskService(f)
    const { task, room } = await tasks.createTask({ goal: '把 README 的安装段补全\n细节见 issue', idempotencyKey: 'k-1' })
    const ids = taskCreationIdsOf('k-1')
    assert.deepEqual([task.task_id, room.room_id], [ids.task_id, ids.room_id])
    assert.equal(task.goal, '把 README 的安装段补全\n细节见 issue')
    assert.equal(task.title, undefined, 'UX-003：创建时不要求取标题')
    assert.deepEqual([task.lifecycle, task.work_state], ['open', 'idle'])
    assert.equal(room.task_id, task.task_id)
    const participants = new RoomService(f).listParticipants(room.room_id)
    assert.deepEqual(participants.map(p => [p.participant_id, p.kind]), [[userParticipantIdOf(room.room_id), 'user']], '不创建 Coordinator 参与者')
  } finally { await f.close() }
})

test('同一幂等键重复创建返回同一对象，不产生第二个 Task / Room', async () => {
  const f = await coreFixture()
  try {
    const tasks = new TaskService(f)
    const first = await tasks.createTask({ goal: 'g', idempotencyKey: 'k-1' })
    f.tick()
    const again = await tasks.createTask({ goal: 'g', idempotencyKey: 'k-1' })
    assert.deepEqual(again, first)
    assert.equal(tasks.listTasks().length, 1)
    assert.equal(f.store.list('rooms').length, 1)
  } finally { await f.close() }
})

test('同一幂等键但目标不同：结构化拒绝（调用方 bug），不改写已有任务', async () => {
  const f = await coreFixture()
  try {
    const tasks = new TaskService(f)
    await tasks.createTask({ goal: 'g', idempotencyKey: 'k-1' })
    await assert.rejects(tasks.createTask({ goal: '另一个目标', idempotencyKey: 'k-1' }), /idempotency/)
    assert.equal(tasks.listTasks()[0]?.goal, 'g')
  } finally { await f.close() }
})

test('F018-CODE-006：同一幂等键但初始审批档不同 → 拒绝；比的是创建请求的初始档，任务后来改档不影响原请求重试', async () => {
  const f = await coreFixture()
  try {
    const tasks = new TaskService(f)
    const first = await tasks.createTask({ goal: 'g', idempotencyKey: 'k-1', approvalTier: 'strict' })
    assert.equal(f.store.get('idempotency', taskCreationIdsOf('k-1').idempotency_key)?.approval_tier, 'strict', '幂等记录存初始档')
    await assert.rejects(tasks.createTask({ goal: 'g', idempotencyKey: 'k-1', approvalTier: 'auto' }), /idempotency/)
    // F013 DOC-009：幂等只比显式档——不带档的重试命中原记录、沿用原档（不再按「缺省即标准档」判冲突）
    assert.equal((await tasks.createTask({ goal: 'g', idempotencyKey: 'k-1' })).task.approval_tier, 'strict', '不带档重试：沿用原档')
    // 用户之后把任务改到自动档：原请求（严格档）重试仍得到同一任务，不被误拒
    await f.store.put('tasks', { ...first.task, approval_tier: 'auto' })
    const again = await tasks.createTask({ goal: 'g', idempotencyKey: 'k-1', approvalTier: 'strict' })
    assert.equal(again.task.task_id, first.task.task_id)
    await assert.rejects(tasks.createTask({ goal: 'g', idempotencyKey: 'k-1', approvalTier: 'auto' }), /idempotency/, '与当前档相同也不算同一请求')
    // 修复前写的幂等记录没有初始档：无从比对，不拒绝
    const legacy = taskCreationIdsOf('k-legacy')
    await tasks.createTask({ goal: 'h', idempotencyKey: 'k-legacy', approvalTier: 'auto' })
    const { approval_tier: _drop, ...rest } = f.store.get('idempotency', legacy.idempotency_key)!
    await f.store.put('idempotency', rest)
    assert.equal((await tasks.createTask({ goal: 'h', idempotencyKey: 'k-legacy', approvalTier: 'strict' })).task.task_id, legacy.task_id)
  } finally { await f.close() }
})

test('F018-CODE-006（Round 2）：同一幂等键、不同初始档同时提交——只有一个成功，另一个被拒；同档同时提交都得到同一任务', async () => {
  const f = await coreFixture()
  try {
    const tasks = new TaskService(f)
    const [a, b] = await Promise.allSettled([
      tasks.createTask({ goal: 'g', idempotencyKey: 'k-race', approvalTier: 'standard' }),
      tasks.createTask({ goal: 'g', idempotencyKey: 'k-race', approvalTier: 'strict' }),
    ])
    assert.deepEqual([a.status, b.status], ['fulfilled', 'rejected'])
    assert.match(b.status === 'rejected' ? String(b.reason) : '', /idempotency/)
    const ids = taskCreationIdsOf('k-race')
    assert.deepEqual([f.store.get('tasks', ids.task_id)?.approval_tier, f.store.get('idempotency', ids.idempotency_key)?.approval_tier], ['standard', 'standard'])
    const same = await Promise.all([1, 2].map(() => tasks.createTask({ goal: 'h', idempotencyKey: 'k-same', approvalTier: 'auto' })))
    assert.equal(same[0]!.task.task_id, same[1]!.task.task_id)
  } finally { await f.close() }
})

test('创建中途崩溃（只写了 Task）：重试补齐 Room / 参与者 / 幂等记录，已写的 Task 不被改写', async () => {
  const f = await coreFixture()
  try {
    const ids = taskCreationIdsOf('k-1')
    const early = f.now()
    await f.store.put('tasks', { task_id: ids.task_id, goal: 'g', lifecycle: 'open', work_state: 'idle', pinned: false, starred: false, created_at: early, updated_at: early })
    f.tick(5000)
    const { task, room } = await new TaskService(f).createTask({ goal: 'g', idempotencyKey: 'k-1' })
    assert.equal(task.created_at, early, '已写的 Task 保持原样')
    assert.ok(f.store.get('rooms', room.room_id))
    assert.ok(f.store.get('participants', userParticipantIdOf(room.room_id)))
    assert.ok(f.store.get('idempotency', ids.idempotency_key))
  } finally { await f.close() }
})

test('重启后任务与 Room 可读回（getTask / getRoom / listTasks）', async () => {
  let f = await coreFixture()
  try {
    const { task, room } = await new TaskService(f).createTask({ goal: 'g', idempotencyKey: 'k-1' })
    f = await f.reopen()
    assert.deepEqual(new TaskService(f).getTask(task.task_id), task)
    assert.deepEqual(new RoomService(f).getRoom(room.room_id), room)
    assert.deepEqual(new TaskService(f).listTasks().map(t => t.task_id), [task.task_id])
  } finally { await f.close() }
})

test('IR-001：TaskService 不提供任何 work_state / 状态写接口（spec §5）', () => {
  const methods = Object.getOwnPropertyNames(TaskService.prototype)
  // F009 T012 的 setFlags 只写置顶 / 收藏、F033 T026 的 setTitle 只写标题（既有字段）、F011 T019 的 setGoal 只写目标与版本，都不是状态写接口；
  // work_state 仍无写入口，lifecycle 只经生命周期动作（lifecycle-service.ts）写。
  // F011-CODE-001 的 healGoalEvents 只续完中断的改目标、补写修改事件，同样不是状态写接口。
  // F012 的 createChecked 是 createTask 的拒绝版，projectPrecheck 只读，setProject 只写既有字段 project_id，都不是状态写接口。
  assert.deepEqual(methods.filter(m => m !== 'constructor').sort(), ['createChecked', 'createTask', 'getTask', 'healGoalEvents', 'listTasks', 'migrateStarredToPinned', 'projectPrecheck', 'setFlags', 'setGoal', 'setProject', 'setTitle'])
})

test('IR-002：RoomService 对外只读；参与者与消息的写入口不在包的公开导出里', () => {
  const methods = Object.getOwnPropertyNames(RoomService.prototype).filter(m => m !== 'constructor').sort()
  assert.deepEqual(methods, ['getRoom', 'listParticipants'])
  assert.equal('RoomWriter' in publicApi, false, '写入口只在包内可见，供 send 调用')
})

test('包内写入口：确保默认成员（确定性 id、幂等）与追加消息（seq 递增、body_digest）', async () => {
  const f = await coreFixture()
  try {
    const { room } = await new TaskService(f).createTask({ goal: 'g', idempotencyKey: 'k-1' })
    const writer = new RoomWriter(f)
    const combo = 'codex/cli-login/gpt-5-codex/medium'
    const member = await writer.ensureDefaultMember(room.room_id, combo)
    assert.equal(member.participant_id, defaultMemberIdOf(room.room_id, combo))
    f.tick()
    const again = await writer.ensureDefaultMember(room.room_id, combo)
    assert.deepEqual(again, member, '同组合再次 @ 复用默认成员，joined_at 不变')
    assert.equal(new RoomService(f).listParticipants(room.room_id).length, 2)
    const m1 = await writer.appendMessage({ roomId: room.room_id, messageId: 'msg_a', body: '@codex 干活', mentions: [member.participant_id] })
    const m2 = await writer.appendMessage({ roomId: room.room_id, messageId: 'msg_b', body: '第二条', mentions: [] })
    assert.deepEqual([m1.seq, m2.seq], [1, 2])
    assert.equal(m1.author_participant_id, userParticipantIdOf(room.room_id))
    assert.match(m1.body_digest, /^[0-9a-f]{64}$/)
    const replay = await writer.appendMessage({ roomId: room.room_id, messageId: 'msg_a', body: '@codex 干活', mentions: [member.participant_id] })
    assert.deepEqual(replay, m1, '同一消息 id 重放返回已写记录，不分配新 seq')
  } finally { await f.close() }
})

test('包内写入口：Room 不存在时拒绝写参与者与消息', async () => {
  const f = await coreFixture()
  try {
    const writer = new RoomWriter(f)
    await assert.rejects(writer.ensureDefaultMember('rom_missing', 'codex/x'), /room/)
    await assert.rejects(writer.appendMessage({ roomId: 'rom_missing', messageId: 'msg_a', body: 'x', mentions: [] }), /room/)
  } finally { await f.close() }
})

// ------------------------------------------------ 补测：变异存活项

test('Room 标题取目标首行；默认成员 kind = agent 且带 combo_ref；参与者按 Room 隔离（补测）', async () => {
  const f = await coreFixture()
  try {
    const tasks = new TaskService(f)
    const a = await tasks.createTask({ goal: '第一行\n第二行', idempotencyKey: 'k-a' })
    const b = await tasks.createTask({ goal: '另一个', idempotencyKey: 'k-b' })
    assert.equal(a.room.title, '第一行')
    const member = await new RoomWriter(f).ensureDefaultMember(a.room.room_id, 'codex/x')
    assert.deepEqual([member.kind, member.combo_ref], ['agent', 'codex/x'])
    const rooms = new RoomService(f)
    assert.equal(rooms.listParticipants(a.room.room_id).length, 2)
    assert.deepEqual(rooms.listParticipants(b.room.room_id).map(p => p.kind), ['user'])
  } finally { await f.close() }
})
