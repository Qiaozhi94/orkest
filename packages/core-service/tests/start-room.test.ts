/**
 * F011 T017（`FR-003`、`FR-005`、`DR-001`、`IR-001`、`AC-003`；design §5「独立会话与新会话的创建」）——`startRoom`：
 * 首条消息才建 Room（独立：无 task_id；任务内：写 task_id），一次服务端操作建 Room、用户参与者、首条消息与派工（与普通发送同一套
 * 解析、预检与在飞分流）；id 由幂等键派生，同键重放不产生第二个 Room；查闸（任务已关闭 / 已归档 / 正在处理）与预检不通过零写入。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { roomCreationIdsOf, userParticipantIdOf } from '@qiaozhi/orkest-core-domain'

import { CODEX } from './support/dispatch-harness.ts'
import { lifecycleHarness, ok, refused } from './support/lifecycle-harness.ts'
import type { LifecycleHarness } from './support/lifecycle-harness.ts'

const counts = (x: LifecycleHarness) => ['rooms', 'participants', 'messages', 'dispatches', 'idempotency'].map(t => x.h.f.store.list(t as 'rooms').length)
const start = (x: LifecycleHarness, over: Record<string, unknown> = {}) => x.lifecycle.startRoom({
  body: '帮我想想缓存怎么失效\n第二行', mentions: [{ comboRef: CODEX.comboRef }], mode: 'discuss', clientMessageId: 'c-1', idempotencyKey: 'k-1', ...over,
} as never)

test('独立会话首条消息：建无任务 Room（标题取首行）、用户参与者、首条消息与一条派工', async () => {
  const x = await lifecycleHarness()
  try {
    const r = ok(await start(x))
    const ids = roomCreationIdsOf('k-1')
    assert.equal(r.room.room_id, ids.room_id)
    assert.deepEqual([r.room.task_id, r.room.title, r.room.state], [undefined, '帮我想想缓存怎么失效', 'active'])
    assert.ok(x.h.f.store.get('participants', userParticipantIdOf(ids.room_id)))
    assert.ok(r.send.ok, JSON.stringify(r.send))
    const d = r.send.ok ? r.send.dispatches[0]! : undefined
    assert.deepEqual([d?.room_id, d?.task_id, d?.mode], [ids.room_id, undefined, 'discuss'])
    assert.equal(x.h.f.store.get('idempotency', ids.idempotency_key)?.object_id, ids.room_id)
  } finally { await x.h.f.close() }
})

test('同键重放：同一 Room、不产生第二个 Room / 消息 / 派工；同键异参（所属任务不同）idempotency_conflict', async () => {
  const x = await lifecycleHarness()
  try {
    const first = ok(await start(x))
    const before = counts(x)
    const again = ok(await start(x))
    assert.equal(again.room.room_id, first.room.room_id)
    assert.deepEqual(counts(x), before)
    assert.equal(refused(await start(x, { taskId: x.h.task.task_id })).code, 'idempotency_conflict')
  } finally { await x.h.f.close() }
})

test('转成任务之后同键重放原始请求（不带 taskId）：仍返回同一 Room，不误判冲突', async () => {
  const x = await lifecycleHarness()
  try {
    const first = ok(await start(x))
    await x.h.f.store.put('rooms', { ...first.room, task_id: x.h.task.task_id, linked_at: x.h.f.now() })
    assert.equal(ok(await start(x)).room.room_id, first.room.room_id)
  } finally { await x.h.f.close() }
})

test('预检不通过零写入：没 @ 组合 no_mention、空正文 invalid_input、无法识别的组合 unknown_target', async () => {
  const x = await lifecycleHarness()
  try {
    const before = counts(x)
    assert.equal(refused(await start(x, { mentions: [] })).code, 'no_mention')
    assert.equal(refused(await start(x, { body: '   ' })).code, 'invalid_input')
    assert.equal(refused(await start(x, { mentions: [{ comboRef: 'nope/x/y/z' }] })).code, 'unknown_target')
    assert.deepEqual(counts(x), before)
  } finally { await x.h.f.close() }
})

test('任务内新会话：写 task_id；任务已关闭 / 已归档 / 正在处理 → 拒绝且零写入；不存在的任务 task_not_found', async () => {
  const x = await lifecycleHarness()
  try {
    const T = x.h.task.task_id
    const r = ok(await start(x, { taskId: T, idempotencyKey: 'k-t', clientMessageId: 'c-t' }))
    assert.equal(r.room.task_id, T)
    assert.equal(r.send.ok && r.send.dispatches[0]?.task_id, T)
    const task = x.h.f.store.get('tasks', T)!
    const before = counts(x)
    await x.h.f.store.put('tasks', { ...task, lifecycle: 'closed', closed_at: x.h.f.now() })
    assert.equal(refused(await start(x, { taskId: T, idempotencyKey: 'k-2' })).code, 'task_closed')
    await x.h.f.store.put('tasks', { ...task, lifecycle: 'archived', archived_from: 'open', archived_at: x.h.f.now() })
    assert.equal(refused(await start(x, { taskId: T, idempotencyKey: 'k-3' })).code, 'task_archived')
    await x.h.f.store.put('tasks', task)
    await x.h.f.store.put('operations', { operation_id: 'opl_hold', kind: 'lifecycle', state: 'pending', phase: 'closing', created_at: x.h.f.now(), intent: { action: 'close', scope: { taskId: T }, request: {}, targets: {} } })
    assert.equal(refused(await start(x, { taskId: T, idempotencyKey: 'k-4' })).code, 'scope_closing')
    assert.deepEqual(counts(x), before)
    assert.equal(refused(await start(x, { taskId: 'tsk_missing', idempotencyKey: 'k-5' })).code, 'task_not_found')
  } finally { await x.h.f.close() }
})

// ---------------------------------------------------------------- F011-CODE-003：首派带齐输入框的派工参数；实例选择不合法零写入

test('F011-CODE-003：首条派工带上输入框的范围覆盖与粘贴标记（与普通发送同一套字段）', async () => {
  const x = await lifecycleHarness()
  try {
    const r = ok(await start(x, { override: { removed: [], expanded: true }, pasteMarks: [{ start: 0, end: 3 }] }))
    const d = r.send.ok ? r.send.dispatches[0]! : undefined
    assert.ok(d !== undefined, JSON.stringify(r.send))
    assert.equal(d?.context_policy?.overridden, true, '范围覆盖随首派落盘')
    assert.deepEqual(d?.paste_marks, [{ start: 0, end: 3 }], '粘贴标记随首派落盘')
  } finally { await x.h.f.close() }
})

test('F011-CODE-003：任务内新会话选了不合法的归入实例——预检即拒（combo_instance_mismatch），不建 Room、不写任何记录', async () => {
  const x = await lifecycleHarness()
  try {
    const before = counts(x)
    const out = await start(x, { taskId: x.h.task.task_id, mode: 'implement', comboInstanceId: 'cbi_not_a_candidate', idempotencyKey: 'k-bad' })
    assert.equal(refused(out).code, 'combo_instance_mismatch')
    assert.deepEqual(counts(x), before, '零写入')
  } finally { await x.h.f.close() }
})
