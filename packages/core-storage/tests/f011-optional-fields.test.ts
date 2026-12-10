/**
 * F011 T004（`DR-002`–`DR-006`、`DR-008`、`NFR-002`、`AC-015`；design §3；静默失效 #2）——
 * Task / Room / 装配引用的 F011 可选字段、新表 `task_goals` / `lifecycle_events`、`operations.kind` 追加 `lifecycle` 之后：
 * 没有新表的旧目录用新 spec 重开，旧记录原样读回、不进备份跳过、不回填；新字段与新表可写、重启后原样读回。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import type { Dispatch, LifecycleEvent, Operation, Room, Task, TaskGoalRevision } from '@qiaozhi/orkest-core-domain'

import { CORE_DOMAIN_SPEC, CORE_TABLES, createCoreStore, recordSchemas } from '../src/index.ts'
import { bootRealDomain, tempRoot } from './support/real-domain.ts'

const AT = '2026-10-12T10:00:00.000Z'
const LEGACY_TASK = {
  task_id: 'tsk_legacy', goal: '旧目标', lifecycle: 'open', work_state: 'idle', pinned: false, starred: false, created_at: AT, updated_at: AT,
} as const satisfies Task
const LEGACY_ROOM = { room_id: 'rom_legacy', task_id: 'tsk_legacy', title: '主会话', state: 'active', created_at: AT } as const satisfies Room
const LEGACY_DISPATCH = {
  dispatch_id: 'dsp_legacy', room_id: 'rom_legacy', task_id: 'tsk_legacy', origin: 'user', target_participant_id: 'par_a',
  combo_snapshot: { executor_id: 'codex' }, instruction: '干活', context_sources: [], adoption: 'pending', state: 'settled', idempotency_key: 'k1',
  created_at: AT, mode: 'implement', mode_source: 'default',
  context_refs: [{ kind: 'task', id: 'tsk_legacy', role: 'goal', delivery: 'rendered' }],
} as const satisfies Dispatch

const GOAL: TaskGoalRevision = { id: 'tgr_1', task_id: 'tsk_legacy', revision: 1, goal: '旧目标', set_at: AT }
const EVENT: LifecycleEvent = {
  event_id: 'lce_1', kind: 'task_closed', task_id: 'tsk_legacy', actor: 'user', at: AT, detail: { stopped: ['dsp_a'], voided: ['dsp_b'] },
}
const LIFECYCLE_OP: Operation = {
  operation_id: 'opl_1', kind: 'lifecycle', state: 'pending', phase: 'closing', created_at: AT,
  intent: { action: 'close', scope: { taskId: 'tsk_legacy' }, request: { taskId: 'tsk_legacy' }, targets: {} },
}

function legacySpec() {
  const tables = CORE_TABLES.filter(name => name !== 'task_goals' && name !== 'lifecycle_events')
  return defineDomain({ ...CORE_DOMAIN_SPEC, tables: Object.fromEntries(tables.map(name => [name, domainTable<string, unknown>(recordSchemas[name])])) } as never)
}

test('表名追加 task_goals / lifecycle_events（只追加）', () => {
  assert.ok(CORE_TABLES.includes('task_goals'))
  assert.ok(CORE_TABLES.includes('lifecycle_events'))
})

test('旧目录（无 F011 表与字段）用新 spec 重开：旧记录原样读回；新表、新字段与 lifecycle 操作可写、重启后原样读回', async () => {
  const tmp = await tempRoot()
  try {
    const a = await bootRealDomain(tmp.root)
    const old = await a.facility.open(legacySpec()) as { table(n: string): { put(k: string, v: unknown): Promise<void> }; close(): Promise<void> }
    await old.table('tasks').put(LEGACY_TASK.task_id, LEGACY_TASK)
    await old.table('rooms').put(LEGACY_ROOM.room_id, LEGACY_ROOM)
    await old.table('dispatches').put(LEGACY_DISPATCH.dispatch_id, LEGACY_DISPATCH)
    await old.close()
    await a.dispose()

    const b = await bootRealDomain(tmp.root)
    const s1 = createCoreStore(b.facility)
    await s1.open()
    assert.deepEqual(s1.get('tasks', LEGACY_TASK.task_id), LEGACY_TASK, '旧任务原样读回、不回填 goal_revision')
    assert.deepEqual(s1.get('rooms', LEGACY_ROOM.room_id), LEGACY_ROOM, '旧 Room 原样读回、不回填 end_reason / linked_at')
    assert.deepEqual(s1.get('dispatches', LEGACY_DISPATCH.dispatch_id), LEGACY_DISPATCH, '旧派工原样读回、装配引用不回填 revision')
    assert.deepEqual([s1.list('task_goals'), s1.list('lifecycle_events')], [[], []], '新表起始为空')

    await s1.put('tasks', { ...LEGACY_TASK, task_id: 'tsk_new', goal_revision: 2, lifecycle: 'archived', archived_from: 'closed', archived_at: AT, closed_at: AT })
    await s1.put('rooms', { ...LEGACY_ROOM, room_id: 'rom_new', state: 'ended', ended_at: AT, end_reason: 'task_lifecycle', linked_at: AT })
    await s1.put('dispatches', { ...LEGACY_DISPATCH, dispatch_id: 'dsp_new', context_refs: [{ kind: 'task', id: 'tsk_new', role: 'goal', delivery: 'rendered', revision: 2 }] })
    await s1.put('task_goals', GOAL)
    await s1.put('lifecycle_events', EVENT)
    await s1.put('operations', LIFECYCLE_OP)
    await s1.close()
    await b.dispose()

    const c = await bootRealDomain(tmp.root)
    const s2 = createCoreStore(c.facility)
    await s2.open()
    const task = s2.get('tasks', 'tsk_new')
    assert.deepEqual([task?.goal_revision, task?.archived_from, task?.archived_at], [2, 'closed', AT])
    const room = s2.get('rooms', 'rom_new')
    assert.deepEqual([room?.end_reason, room?.linked_at], ['task_lifecycle', AT])
    assert.equal(s2.get('dispatches', 'dsp_new')?.context_refs?.[0]?.revision, 2)
    assert.deepEqual(s2.get('task_goals', GOAL.id), GOAL)
    assert.deepEqual(s2.get('lifecycle_events', EVENT.event_id), EVENT)
    assert.deepEqual(s2.get('operations', LIFECYCLE_OP.operation_id), LIFECYCLE_OP)
    await s2.close()
    await c.dispose()
  } finally { await tmp.cleanup() }
})

test('新字段的约束：goal_revision / revision 为正整数，end_reason / archived_from / 事件 kind 与 actor 拒绝词表外的值', () => {
  const task = { ...LEGACY_TASK }
  for (const goal_revision of [0, 1.5]) assert.equal(recordSchemas.tasks.safeParse({ ...task, goal_revision }).success, false, `goal_revision=${goal_revision}`)
  assert.equal(recordSchemas.tasks.safeParse({ ...task, archived_from: 'archived' }).success, false)
  assert.equal(recordSchemas.rooms.safeParse({ ...LEGACY_ROOM, end_reason: 'deleted' }).success, false)
  const badRef = { ...LEGACY_DISPATCH, context_refs: [{ kind: 'task', id: 't', role: 'goal', delivery: 'rendered', revision: 0 }] }
  assert.equal(recordSchemas.dispatches.safeParse(badRef).success, false)
  assert.equal(recordSchemas.task_goals.safeParse({ ...GOAL, revision: 0 }).success, false)
  assert.equal(recordSchemas.lifecycle_events.safeParse({ ...EVENT, kind: 'task_deleted' }).success, false)
  assert.equal(recordSchemas.lifecycle_events.safeParse({ ...EVENT, actor: 'coordinator' }).success, false)
  assert.equal(recordSchemas.operations.safeParse({ ...LIFECYCLE_OP, kind: 'teardown' }).success, false)
})

test('任务目标版本与事件只含必填字段即可通过（task_id / room_id / detail 各项 optional）', () => {
  assert.ok(recordSchemas.lifecycle_events.safeParse({ event_id: 'e', kind: 'room_ended', room_id: 'r', actor: 'system', at: AT, detail: {} }).success)
  assert.ok(recordSchemas.lifecycle_events.safeParse({ event_id: 'e', kind: 'goal_changed', task_id: 't', actor: 'user', at: AT, detail: { from: 1, to: 2 } }).success)
  for (const field of ['id', 'task_id', 'revision', 'goal', 'set_at'] as const) {
    const { [field]: _dropped, ...rest } = GOAL
    assert.equal(recordSchemas.task_goals.safeParse(rest).success, false, `task_goals.${field} 应为必填`)
  }
})
