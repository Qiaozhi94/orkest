/**
 * T021 — `orkestProjection` 只读投影服务（spec FR-009 / IR-004；AC-009 / AC-018）。
 *
 * 投影只读：构造时只拿只读视图（get / list / snapshot），不持有任何 canonical 写能力；
 * 任务列表与时间线由 core-domain 的纯函数从 canonical 记录现算，不持久化投影。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { ProjectionService, TaskService } from '../src/logic.ts'
import { at, dispatchHarness } from './support/dispatch-harness.ts'

function readOnly(store: object) {
  return new Proxy(store, {
    get(target, prop, receiver) {
      if (prop === 'put' || prop === 'open' || prop === 'close') return () => { throw new Error(`projection must not call ${String(prop)}`) }
      return Reflect.get(target, prop, receiver)
    },
  }) as never
}

test('任务列表 / 时间线 / 按 Room 与派工查询：全部从 canonical 记录现算', async () => {
  const h = await dispatchHarness()
  try {
    const { dispatchId, executionId, sessionId } = await h.dispatched()
    await h.emit(sessionId, { kind: 'turn_completed', ...at(1) })
    const p = new ProjectionService({ store: readOnly(h.f.store), readSessionEvents: async () => [] })
    const [row] = p.taskList()
    assert.deepEqual([row?.taskId, row?.status], [h.task.task_id, 'completed'])
    const keys = p.roomTimeline(h.room.room_id).map(f => f.sourceKey)
    assert.ok(keys.includes(`dispatch:${dispatchId}:settled`) && keys.includes(`exec:${executionId}:completed`))
    assert.deepEqual(p.dispatchesOf(h.room.room_id).map(d => d.dispatch_id), [dispatchId])
    assert.deepEqual(p.executionsOf(dispatchId).map(e => e.execution_id), [executionId])
    assert.equal(p.messagesOf(h.room.room_id).length, 1)
  } finally { await h.f.close() }
})

test('executionAnswer 经只读日志读取器取回答（不复制正本）', async () => {
  const h = await dispatchHarness()
  try {
    const { executionId } = await h.dispatched()
    const reads: string[] = []
    const p = new ProjectionService({ store: readOnly(h.f.store), readSessionEvents: async id => { reads.push(id); return [] } })
    const answer = await p.executionAnswer(executionId)
    assert.equal(answer.kind, 'in_progress', '执行仍在进行、日志里还没有锚点轮次的结束')
    assert.equal(reads.length, 1)
  } finally { await h.f.close() }
})

test('IR-004：ProjectionService 不暴露任何写方法', () => {
  const methods = Object.getOwnPropertyNames(ProjectionService.prototype).filter(m => m !== 'constructor').sort()
  // F004 T016 新增只读的 dispatchPolicyView（dispatch.policy 的契约视图）；F005 T024 新增只读的 attention（派生提醒）；F009 T009 新增只读的 coordinatorCalls；
  // F033 T039 新增只读的 behaviors / comboInstances / defaultBehavior（行为档案与行为组合实例的派生视图）。
  // F016 T040 新增只读的 capabilityDispatchView / capabilityDispatchesOf（能力只读的派工视图）。F011 T020 新增只读的 memberSessionIds（成员会话 id 清单）。
  // F011 T019 / T020 新增只读的 goalText（按版本取目标正文）与 roomList（会话列表行）。F020 T004 新增只读的 attentionViews（全部 Room 的提醒 + 标题）。
  // F012 T021 新增只读的 referenceRepos（派工记过的参考仓，含已移除）。F043 新增只读的 roomWorkspace（独立会话的工作目录视图）。
  // F049-CODE-007 新增只读的 executionsForDispatches（一次扫描 executions 表按本 Room 派工集分组过滤）。
  assert.deepEqual(methods, ['attention', 'attentionViews', 'behaviors', 'capabilityDispatchView', 'capabilityDispatchesOf', 'comboInstances', 'coordinatorCalls', 'defaultBehavior', 'dispatchPolicyView', 'dispatchesOf', 'executionAnswer', 'executionsForDispatches', 'executionsOf', 'goalText', 'memberSessionIds', 'messagesOf', 'nativeCreatedAt', 'referenceRepos', 'roomList', 'roomTimeline', 'roomWorkspace', 'taskList'])
})

test('messagesOf / dispatchesOf 按 seq / 创建时间排序；只含该 Room 的记录', async () => {
  const h = await dispatchHarness()
  try {
    await h.dispatched('m-1', '@codex 一')
    const other = await new TaskService(h.f).createTask({ goal: '另一个任务', idempotencyKey: 'k-2' })
    const p = new ProjectionService({ store: readOnly(h.f.store), readSessionEvents: async () => [] })
    assert.deepEqual(p.messagesOf(other.room.room_id), [])
    assert.deepEqual(p.messagesOf(h.room.room_id).map(m => m.seq), [1])
  } finally { await h.f.close() }
})

test('dispatchesOf / executionsOf 按 Room / 派工隔离（补测：变异存活项）', async () => {
  const h = await dispatchHarness()
  try {
    const a = await h.dispatched('m-1', '@codex 一')
    await h.emit(a.sessionId, { kind: 'turn_completed', ...at(1) })
    const b = await h.dispatched('m-2', '@codex 二')
    const other = await new TaskService(h.f).createTask({ goal: '另一个任务', idempotencyKey: 'k-2' })
    const p = new ProjectionService({ store: readOnly(h.f.store), readSessionEvents: async () => [] })
    assert.deepEqual(p.dispatchesOf(other.room.room_id), [])
    assert.deepEqual(p.executionsOf(a.dispatchId).map(e => e.execution_id), [a.executionId])
    assert.deepEqual(p.executionsOf(b.dispatchId).map(e => e.execution_id), [b.executionId])
  } finally { await h.f.close() }
})

test('F009 IR-006：coordinatorCalls(roomId) 只含本 Room 的协调调用，recommend_args 转成 recommendArgsJson', async () => {
  const h = await dispatchHarness()
  try {
    const base = { room_id: h.room.room_id, trigger: 'user_asked', initiated_by: 'user', carrier_combo_ref: 'codex/cli-login/gpt-5-codex/medium', collab_meta_snapshot_id: 'snap', suggestion_ids: [], input_fields: [], created_at: '2026-09-26T08:00:00.000Z' }
    await h.f.store.put('coordinator_calls', { ...base, id: 'C-1', outcome: 'recommended', recommend_args: { action: 'done', reason: 'x' } } as never)
    await h.f.store.put('coordinator_calls', { ...base, id: 'C-2', room_id: 'other-room', outcome: 'failed', failure_reason: 'no_tool_call' } as never)
    const p = new ProjectionService({ store: readOnly(h.f.store), readSessionEvents: async () => [] })
    const calls = p.coordinatorCalls(h.room.room_id)
    assert.deepEqual(calls.map(c => c.id), ['C-1'])
    assert.equal('recommend_args' in (calls[0] as object), false)
    assert.deepEqual(JSON.parse(calls[0]?.recommendArgsJson ?? '{}'), { action: 'done', reason: 'x' })
  } finally { await h.f.close() }
})
