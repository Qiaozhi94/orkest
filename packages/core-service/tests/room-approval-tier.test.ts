/**
 * F038 T004（`IR-002` / `AC-010`；design §4）—— Room 的审批档：
 * `startRoom` 独立上下文接受可选 `approvalTier` 写入 Room（带 `taskId` 忽略，任务档为准）；`setApprovalTier` 只对独立会话生效，
 * 任务里的会话 / 已结束 / 已归档拒绝；会话列表投影带出 `approvalTier`。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { CODEX, dispatchHarness } from './support/dispatch-harness.ts'
import { tierOfScope } from '../src/approval-effects.ts'
import { roomListOf } from '../src/room-list.ts'
import { lifecycleHarness, ok, refused } from './support/lifecycle-harness.ts'
import type { LifecycleHarness } from './support/lifecycle-harness.ts'

const start = (x: LifecycleHarness, over: Record<string, unknown> = {}) => x.lifecycle.startRoom({
  body: '聊聊缓存怎么失效', mentions: [{ comboRef: CODEX.comboRef }], mode: 'discuss', clientMessageId: 'c-1', idempotencyKey: 'k-1', ...over,
} as never)

test('startRoom 独立上下文接受 approvalTier 写入 Room；未给写默认档（F013）；任务内忽略', async () => {
  const x = await lifecycleHarness()
  try {
    const r = ok(await start(x, { approvalTier: 'strict' }))
    assert.equal(r.room.approval_tier, 'strict')
    assert.equal(roomListOf(x.h.f.store).find(row => row.roomId === r.room.room_id)?.approvalTier, 'strict')

    const plain = ok(await start(x, { idempotencyKey: 'k-2', clientMessageId: 'c-2' }))
    assert.equal(plain.room.approval_tier, 'standard', 'F013 DR-002：未给时写默认档（未装配默认档 = 常量 standard）')

    const inTask = ok(await start(x, { idempotencyKey: 'k-3', clientMessageId: 'c-3', taskId: x.h.task.task_id, approvalTier: 'auto' }))
    assert.equal(inTask.room.approval_tier, undefined, '任务内的会话忽略 approvalTier（取任务档）')
  } finally { await x.h.f.close() }
})

test('setApprovalTier：独立会话可设、投影带出、同值幂等；词表外值 invalid_input', async () => {
  const x = await lifecycleHarness()
  try {
    await x.addRoom('A', {}, true)
    const set = ok(await x.lifecycle.setRoomApprovalTier({ roomId: 'A', tier: 'auto' }))
    assert.equal(set.approval_tier, 'auto')
    assert.equal(roomListOf(x.h.f.store).find(r => r.roomId === 'A')?.approvalTier, 'auto')
    assert.deepEqual(ok(await x.lifecycle.setRoomApprovalTier({ roomId: 'A', tier: 'auto' })), set, '同值幂等')
    assert.equal(refused(await x.lifecycle.setRoomApprovalTier({ roomId: 'A', tier: 'loose' as never })).code, 'invalid_input')
  } finally { await x.h.f.close() }
})

test('setApprovalTier 拒绝：任务里的会话 / 已结束 / 已归档 / 不存在', async () => {
  const x = await lifecycleHarness()
  try {
    const taskRoom = await x.addRoom('T', {}, false)
    assert.equal(taskRoom.task_id, x.h.task.task_id)
    assert.equal(refused(await x.lifecycle.setRoomApprovalTier({ roomId: 'T', tier: 'strict' })).code, 'invalid_transition')

    await x.addRoom('E', { state: 'ended', ended_at: x.h.f.now(), end_reason: 'user' }, true)
    assert.equal(refused(await x.lifecycle.setRoomApprovalTier({ roomId: 'E', tier: 'strict' })).code, 'invalid_transition')

    await x.addRoom('AR', { state: 'ended', ended_at: x.h.f.now(), end_reason: 'user', archived_at: x.h.f.now() }, true)
    assert.equal(refused(await x.lifecycle.setRoomApprovalTier({ roomId: 'AR', tier: 'strict' })).code, 'invalid_transition')

    assert.equal(refused(await x.lifecycle.setRoomApprovalTier({ roomId: 'rom_missing', tier: 'strict' })).code, 'room_not_found')
  } finally { await x.h.f.close() }
})

test('独立会话按会话档交付并冻结（F038-CODE-004）：strict / auto 会话 → 快照与 start 档取会话档', async () => {
  const h = await dispatchHarness()
  try {
    for (const [roomId, tier] of [['room_strict', 'strict'], ['room_auto', 'auto']] as const) {
      await h.f.store.put('rooms', { room_id: roomId, title: roomId, state: 'active', created_at: h.f.now(), approval_tier: tier })
      const sent = await h.dispatch.send({ roomId, clientMessageId: `m-${roomId}`, body: '@codex 看看', mentions: [{ comboRef: CODEX.comboRef }], mode: 'implement' })
      assert.ok(sent.ok, sent.ok ? '' : `${sent.code}: ${sent.message}`)
      await h.elapse()
      assert.equal(h.f.store.get('dispatches', sent.dispatches[0]!.dispatch_id)?.approval_tier_snapshot, tier, `${roomId} 快照取会话档`)
      assert.equal(h.executors.calls.start.at(-1)?.approvalTier, tier, `${roomId} start 取会话档`)
    }
  } finally { await h.f.close() }
})

test('tierOfScope：独立会话取 Room 档、任务里的会话取任务档、都没有取全局缺省', async () => {
  const x = await lifecycleHarness()
  try {
    await x.addRoom('I', {}, true)
    assert.equal(tierOfScope(x.h.f, 'I'), 'standard', '独立会话缺字段 → 全局缺省标准')
    await x.h.f.store.put('rooms', { ...(x.h.f.store.get('rooms', 'I')!), approval_tier: 'strict' })
    assert.equal(tierOfScope(x.h.f, 'I'), 'strict', '独立会话取 Room 档')

    await x.addRoom('T', {}, false)
    assert.equal(tierOfScope(x.h.f, 'T'), 'standard', '任务里的会话取任务档（任务缺字段 → 标准）')
    await x.h.f.store.put('tasks', { ...x.h.task, approval_tier: 'auto' })
    assert.equal(tierOfScope(x.h.f, 'T'), 'auto', '任务档优先于 Room 档')

    assert.equal(tierOfScope(x.h.f, 'rom_missing'), 'standard', '不存在的作用域退回全局缺省')
  } finally { await x.h.f.close() }
})

test('linkToNewTask 未带 approvalTier 时取会话档（缺字段按标准）；显式传入以传入为准', async () => {
  const x = await lifecycleHarness()
  try {
    await x.addRoom('L1', { approval_tier: 'auto' }, true)
    assert.equal(ok(await x.lifecycle.linkToNewTask({ roomId: 'L1', goal: '转任务', idempotencyKey: 'lk1' })).task.approval_tier, 'auto', '缺省继承会话档')

    await x.addRoom('L2', {}, true)
    assert.equal(ok(await x.lifecycle.linkToNewTask({ roomId: 'L2', goal: '转任务2', idempotencyKey: 'lk2' })).task.approval_tier, 'standard', '会话缺字段 → 标准')

    await x.addRoom('L3', { approval_tier: 'auto' }, true)
    assert.equal(ok(await x.lifecycle.linkToNewTask({ roomId: 'L3', goal: '转任务3', approvalTier: 'strict', idempotencyKey: 'lk3' })).task.approval_tier, 'strict', '显式传入优先')
  } finally { await x.h.f.close() }
})

test('F038-CODE-026：转任务挂起期间改档被作用域闸拒绝（不是静默丢弃），文案说的是「改审批档」', async () => {
  let failTasks = true
  const x = await lifecycleHarness({
    wrapStore: store => new Proxy(store, {
      get(target, prop, receiver) {
        if (prop === 'put') return async (table: string, record: unknown) => {
          if (failTasks && table === 'tasks') throw new Error('注入：建任务写失败（操作保持 pending）')
          return (target.put as (t: string, r: unknown) => Promise<void>)(table, record)
        }
        return Reflect.get(target, prop, receiver)
      },
    }) as typeof store,
  })
  try {
    await x.addRoom('P', { approval_tier: 'auto' }, true)
    await assert.rejects(() => x.lifecycle.linkToNewTask({ roomId: 'P', goal: '转任务', idempotencyKey: 'lp-1' }), /注入/u)
    const r = refused(await x.lifecycle.setRoomApprovalTier({ roomId: 'P', tier: 'strict' }))
    assert.equal(r.code, 'scope_closing', '转任务挂起期间改档被拒')
    assert.match(r.message, /转成任务.*不能改审批档/u, '文案对得上被挡的动作（不是「派工或发消息」）')
    assert.equal(x.h.f.store.get('rooms', 'P')?.approval_tier, 'auto', '档位未变')
    failTasks = false
  } finally { await x.h.f.close() }
})

test('F038-CODE-026：未显式带档时，转任务取 pending 建立那一刻会话的档（读档不在队列外的窗口里）', async () => {
  // 模拟「用户改档」恰好落在 linkToNewTask 入口读档之后、pending 操作建立之前：建立 pending 的那次写之前把会话档改成严格。
  let changed = false
  const x = await lifecycleHarness({
    wrapStore: store => new Proxy(store, {
      get(target, prop, receiver) {
        if (prop === 'put') return async (table: string, record: { kind?: string }) => {
          if (!changed && table === 'operations' && record.kind === 'lifecycle') {
            changed = true
            await (target.put as (t: string, r: unknown) => Promise<void>)('rooms', { ...target.get('rooms', 'W')!, approval_tier: 'strict' })
          }
          return (target.put as (t: string, r: unknown) => Promise<void>)(table, record)
        }
        return Reflect.get(target, prop, receiver)
      },
    }) as typeof store,
  })
  try {
    await x.addRoom('W', { approval_tier: 'auto' }, true)
    const { task } = ok(await x.lifecycle.linkToNewTask({ roomId: 'W', goal: '转任务', idempotencyKey: 'lw-1' }))
    assert.equal(changed, true)
    assert.equal(task.approval_tier, 'strict', '取 pending 建立时的会话档，而不是更早读到的旧档')
  } finally { await x.h.f.close() }
})

test('F052-CODE-001：任务里的会话按任务档（tierOfScope），与新建默认档无关——两个方向', async () => {
  for (const [taskTier, defaultTier] of [['strict', 'standard'], ['standard', 'strict']] as const) {
    const x = await lifecycleHarness({ defaultTier: () => defaultTier })
    try {
      await x.h.f.store.put('tasks', { ...x.h.f.store.get('tasks', x.h.task.task_id)!, approval_tier: taskTier })
      await x.addRoom('T', {}, false)
      assert.equal(tierOfScope(x.h.f, 'T'), taskTier, `任务 ${taskTier} / 默认 ${defaultTier}`)
    } finally { await x.h.f.close() }
  }
})
