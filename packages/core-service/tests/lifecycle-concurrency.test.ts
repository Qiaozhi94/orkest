/**
 * F011 生命周期动作与其它整行写方的交错（`AC-014` / `AC-018`；design §2「三条串行边界的分工」，DOC-004 / 018 / 019）。
 *
 * 做法：暂停生命周期动作的某一次 put（读到旧记录之后、落盘之前），趁机发起另一个改同一条记录的动作，再放行——
 * 两者都在同一条串行链里现读现写、只改本动作字段，所以各自字段都保留；不在链里就会互相覆盖。
 *
 * T015：关闭的 commit_task 与置顶 / 收藏、改名、改审批档交错（任务链）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { CoreStore } from '@qiaozhi/orkest-core-storage'

import { ApprovalPolicyService } from '../src/approval-policy.ts'
import { TaskService } from '../src/logic.ts'
import { RoomWriter } from '../src/room-writer.ts'
import { lifecycleHarness, ok } from './support/lifecycle-harness.ts'
import type { LifecycleHarness } from './support/lifecycle-harness.ts'

/** 可暂停下一次写某表的存储包装（多次包装共享同一个开关）。 */
function pausable() {
  let armed: string | undefined
  let release: (() => void) | undefined
  let paused: (() => void) | undefined
  const reached = new Promise<void>(resolve => { paused = resolve })
  // 同一个底层存储只包一次：串行链按存储对象登记（task-writes.ts），各服务须拿到同一个包装。
  const wrapped = new WeakMap<CoreStore, CoreStore>()
  const wrap = (store: CoreStore): CoreStore => wrapped.get(store) ?? wrapped.set(store, make(store)).get(store)!
  const make = (store: CoreStore): CoreStore => ({
    ...store,
    get: store.get.bind(store), list: store.list.bind(store), snapshot: store.snapshot.bind(store),
    nextMessageSeq: store.nextMessageSeq.bind(store), nextExecutionSequence: store.nextExecutionSequence.bind(store),
    open: store.open.bind(store), close: store.close.bind(store),
    put: async (table, record) => {
      if (armed === table) {
        armed = undefined
        const gate = new Promise<void>(resolve => { release = resolve })
        paused?.()
        await gate
      }
      return store.put(table, record)
    },
  })
  return { wrap, arm: (table: string) => { armed = table }, reached, release: () => release?.() }
}

async function closeWhile(x: LifecycleHarness, p: ReturnType<typeof pausable>, table: string, during: () => Promise<unknown>): Promise<void> {
  const fingerprint = ok(await x.lifecycle.previewWindDown({ scope: { taskId: x.h.task.task_id }, action: 'close' })).fingerprint
  p.arm(table)
  const closing = x.lifecycle.closeTask({ taskId: x.h.task.task_id, fingerprint, idempotencyKey: 'c' })
  await p.reached
  const other = during()
  await new Promise(r => setTimeout(r, 10))
  p.release()
  ok(await closing)
  await other
}

test('T015 关闭 commit_task 与置顶 / 收藏交错：两边字段都保留（任务链现读现写）', async () => {
  const p = pausable()
  const x = await lifecycleHarness({ wrapStore: p.wrap })
  try {
    await closeWhile(x, p, 'tasks', () => new TaskService({ ...x.h.f, store: p.wrap(x.h.f.store) }).setFlags(x.h.task.task_id, { pinned: true, starred: true }))
    const task = x.h.f.store.get('tasks', x.h.task.task_id)!
    assert.deepEqual([task.lifecycle, task.pinned, task.starred], ['closed', true, true])
  } finally { await x.h.f.close() }
})

test('T015 关闭 commit_task 与改名交错：lifecycle 与 title 都保留', async () => {
  const p = pausable()
  const x = await lifecycleHarness({ wrapStore: p.wrap })
  try {
    await closeWhile(x, p, 'tasks', () => new TaskService({ ...x.h.f, store: p.wrap(x.h.f.store) }).setTitle(x.h.task.task_id, '新标题'))
    const task = x.h.f.store.get('tasks', x.h.task.task_id)!
    assert.deepEqual([task.lifecycle, task.title], ['closed', '新标题'])
  } finally { await x.h.f.close() }
})

test('T015 关闭 commit_task 与改审批档交错：lifecycle 与 approval_tier 都保留', async () => {
  const p = pausable()
  const x = await lifecycleHarness({ wrapStore: p.wrap })
  try {
    const policy = new ApprovalPolicyService({ ...x.h.f, store: p.wrap(x.h.f.store), scopeRootFor: async () => '/repo', fallbackWorkspace: '/repo' } as never)
    await closeWhile(x, p, 'tasks', () => policy.setTaskApprovalTier(x.h.task.task_id, 'strict'))
    const task = x.h.f.store.get('tasks', x.h.task.task_id)!
    assert.deepEqual([task.lifecycle, task.approval_tier], ['closed', 'strict'])
  } finally { await x.h.f.close() }
})

// ---------------------------------------------------------------- T016：Room 链（commit_rooms 与重命名 / 设置与清除协调载体）

type Store = LifecycleHarness['h']['f']['store']

/** 关闭的 commit_rooms 暂停在主会话的写上时发起 `during`，放行后用 `check` 看终态。 */
async function roomRaceDuringClose(during: (x: LifecycleHarness, writer: RoomWriter) => Promise<unknown>, check: (store: Store, roomId: string) => void): Promise<void> {
  const p = pausable()
  const x = await lifecycleHarness({ wrapStore: p.wrap })
  try {
    const writer = new RoomWriter({ ...x.h.f, store: p.wrap(x.h.f.store) })
    await closeWhile(x, p, 'rooms', () => during(x, writer))
    check(x.h.f.store, x.h.room.room_id)
  } finally { await x.h.f.close() }
}

test('T016 关闭 commit_rooms 与重命名交错：state = ended 与新标题都保留（Room 链）', async () => {
  await roomRaceDuringClose(x => x.lifecycle.renameRoom({ roomId: x.h.room.room_id, title: '改过的名字' }), (store, roomId) => {
    assert.deepEqual([store.get('rooms', roomId)!.state, store.get('rooms', roomId)!.title], ['ended', '改过的名字'])
  })
})

test('T016 关闭 commit_rooms 与设置协调载体交错：state = ended 与 coordinator_combo_ref 都保留', async () => {
  await roomRaceDuringClose((x, writer) => writer.setCoordinatorCarrier(x.h.room.room_id, 'codex/cli-login/gpt-5-codex/medium'), (store, roomId) => {
    assert.deepEqual([store.get('rooms', roomId)!.state, store.get('rooms', roomId)!.coordinator_combo_ref], ['ended', 'codex/cli-login/gpt-5-codex/medium'])
  })
})

test('T016 关闭 commit_rooms 与清除协调载体交错：state = ended 且载体已清', async () => {
  await roomRaceDuringClose(async (x, writer) => {
    await x.h.f.store.put('rooms', { ...x.h.f.store.get('rooms', x.h.room.room_id)!, coordinator_combo_ref: 'codex/x' })
    return writer.setCoordinatorCarrier(x.h.room.room_id, null)
  }, (store, roomId) => {
    assert.deepEqual([store.get('rooms', roomId)!.state, store.get('rooms', roomId)!.coordinator_combo_ref], ['ended', undefined])
  })
})

test('T018 转成任务的 link_room 与设置协调载体交错：task_id 与 coordinator_combo_ref 都保留', async () => {
  const p = pausable()
  const x = await lifecycleHarness({ wrapStore: p.wrap })
  try {
    await x.addRoom('S', {}, true)
    const writer = new RoomWriter({ ...x.h.f, store: p.wrap(x.h.f.store) })
    p.arm('rooms')
    const linking = x.lifecycle.linkToNewTask({ roomId: 'S', goal: 'g', idempotencyKey: 'l' })
    await p.reached
    const carrier = writer.setCoordinatorCarrier('S', 'codex/cli-login/gpt-5-codex/medium')
    await new Promise(r => setTimeout(r, 10))
    p.release()
    const { task } = ok(await linking)
    await carrier
    const room = x.h.f.store.get('rooms', 'S')!
    assert.deepEqual([room.task_id, room.coordinator_combo_ref], [task.task_id, 'codex/cli-login/gpt-5-codex/medium'])
  } finally { await x.h.f.close() }
})

test('T019 关闭 commit_task 与改目标交错：lifecycle 与新目标 / 版本都保留（同一任务链）', async () => {
  const p = pausable()
  const x = await lifecycleHarness({ wrapStore: p.wrap })
  try {
    await closeWhile(x, p, 'tasks', () => new TaskService({ ...x.h.f, store: p.wrap(x.h.f.store) }).setGoal(x.h.task.task_id, '改过的目标', 1))
    const task = x.h.f.store.get('tasks', x.h.task.task_id)!
    assert.deepEqual([task.lifecycle, task.goal, task.goal_revision], ['closed', '改过的目标', 2])
  } finally { await x.h.f.close() }
})
