/**
 * F033 T018 / FR-006 / AC-006 —— `orkestDispatch.startTask`：预检 → 建任务 → 首派一次完成。
 * 预检失败零写入；同一幂等键两次只有 1 个 Task / 消息 / Dispatch；同键异目标 `idempotency_conflict`；
 * ②③ 之间崩溃、③ 被拒之后原样重试都补齐；首派行为默认实现、可改讨论；首条消息即目标（goal_echo）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { startMessageIdOf, taskCreationIdsOf } from '@qiaozhi/orkest-core-domain'

import { DispatchService, startTask, TaskService } from '../src/logic.ts'
import { CODEX, dispatchHarness } from './support/dispatch-harness.ts'
import { promptOf } from './support/mode-harness.ts'

const counts = (h: Awaited<ReturnType<typeof dispatchHarness>>) => {
  const ids = taskCreationIdsOf('new-1')
  return {
    tasks: h.f.store.list('tasks').filter(t => t.task_id === ids.task_id).length,
    messages: h.f.store.list('messages').filter(m => m.room_id === ids.room_id).length,
    dispatches: h.f.store.list('dispatches').filter(d => d.room_id === ids.room_id).length,
  }
}
const input = { goal: '把卸载段也补上', comboRef: CODEX.comboRef, idempotencyKey: 'new-1' }

test('确认并开始：建任务 + 主 Room + 首条消息（正文 = 目标）+ 首派；行为缺省实现（mode_source default），可改讨论', async () => {
  const h = await dispatchHarness()
  try {
    const services = { tasks: new TaskService(h.f), dispatch: h.dispatch }
    const out = await startTask(services, input)
    assert.ok(out.ok, JSON.stringify(out))
    if (!out.ok) return
    assert.equal(out.task.goal, '把卸载段也补上')
    assert.equal(out.message.body, '把卸载段也补上')
    assert.equal(out.message.message_id, startMessageIdOf(out.room.room_id, out.task.task_id), '首条消息 id 由任务 id 确定性派生')
    assert.deepEqual([out.dispatches.length, out.dispatches[0]?.mode, out.dispatches[0]?.mode_source, out.dispatches[0]?.state], [1, 'implement', 'default', 'pending_start'])
    const discuss = await startTask(services, { ...input, idempotencyKey: 'new-2', behavior: 'discuss' })
    assert.ok(discuss.ok && discuss.dispatches[0]?.mode === 'discuss' && discuss.dispatches[0].mode_source === 'user')
  } finally { await h.f.close() }
})

test('预检失败零写入：执行器离线 → executor_unavailable；组合不认识 → unknown_target；目标为空 → invalid_input（不发请求到存储）', async () => {
  const h = await dispatchHarness()
  try {
    const services = { tasks: new TaskService(h.f), dispatch: h.dispatch }
    h.executors.setOffline('codex', 'missing_binary：找不到 codex')
    await h.dispatch.refreshAvailability()
    const offline = await startTask(services, input)
    assert.deepEqual(offline.ok ? [] : [offline.code, offline.taskId], ['executor_unavailable', undefined])
    const unknown = await startTask(services, { ...input, comboRef: 'nope//x' })
    assert.equal(unknown.ok ? '' : unknown.code, 'unknown_target')
    const empty = await startTask(services, { ...input, goal: '   ' })
    assert.equal(empty.ok ? '' : empty.code, 'invalid_input')
    assert.deepEqual(counts(h), { tasks: 0, messages: 0, dispatches: 0 })
  } finally { await h.f.close() }
})

test('Core 未就绪 → not_ready，零写入', async () => {
  const h = await dispatchHarness()
  try {
    const cold = new DispatchService({ ...h.f, executors: h.executors, timers: h.timers, workspace: '/repo', resolveCombo: () => CODEX } as never)
    const out = await startTask({ tasks: new TaskService(h.f), dispatch: cold }, input)
    assert.equal(out.ok ? '' : out.code, 'not_ready')
    assert.deepEqual(counts(h), { tasks: 0, messages: 0, dispatches: 0 })
    cold.close()
  } finally { await h.f.close() }
})

test('同一幂等键提交两次：1 个 Task / 1 条消息 / 1 个 Dispatch；同键配不同目标 → idempotency_conflict', async () => {
  const h = await dispatchHarness()
  try {
    const services = { tasks: new TaskService(h.f), dispatch: h.dispatch }
    const a = await startTask(services, input)
    const b = await startTask(services, input)
    assert.ok(a.ok && b.ok)
    assert.equal(a.ok && b.ok && a.dispatches[0]?.dispatch_id === b.dispatches[0]?.dispatch_id, true)
    assert.deepEqual(counts(h), { tasks: 1, messages: 1, dispatches: 1 })
    const conflict = await startTask(services, { ...input, goal: '另一个目标' })
    assert.equal(conflict.ok ? '' : conflict.code, 'idempotency_conflict')
    assert.deepEqual(counts(h), { tasks: 1, messages: 1, dispatches: 1 })
  } finally { await h.f.close() }
})

test('②③ 之间崩溃（任务已建、首派没发）：原样重试补齐首派，不重复建任务', async () => {
  const h = await dispatchHarness()
  try {
    const tasks = new TaskService(h.f)
    await tasks.createTask({ goal: input.goal, idempotencyKey: input.idempotencyKey })
    assert.deepEqual(counts(h), { tasks: 1, messages: 0, dispatches: 0 })
    const out = await startTask({ tasks, dispatch: h.dispatch }, input)
    assert.ok(out.ok)
    assert.deepEqual(counts(h), { tasks: 1, messages: 1, dispatches: 1 })
  } finally { await h.f.close() }
})

test('③ 被拒（预检之后状态变了）：返回拒绝 + taskId，任务留在列表；原样重试补齐', async () => {
  const h = await dispatchHarness()
  try {
    const tasks = new TaskService(h.f)
    const flaky = Object.create(h.dispatch) as DispatchService
    let once = true
    flaky.send = async (i) => { if (once) { once = false; return { ok: false, code: 'executor_unavailable', message: 'codex 刚刚离线' } } return h.dispatch.send(i) }
    const first = await startTask({ tasks, dispatch: flaky }, input)
    assert.deepEqual(first.ok ? [] : [first.code, first.taskId], ['executor_unavailable', taskCreationIdsOf('new-1').task_id])
    assert.deepEqual(counts(h), { tasks: 1, messages: 0, dispatches: 0 })
    const retry = await startTask({ tasks, dispatch: flaky }, input)
    assert.ok(retry.ok)
    assert.deepEqual(counts(h), { tasks: 1, messages: 1, dispatches: 1 })
  } finally { await h.f.close() }
})

test('首条消息即目标：交付时指令 ref 标 goal_echo、渲染为「（即任务目标）」，目标只出现一次', async () => {
  const h = await dispatchHarness()
  try {
    const out = await startTask({ tasks: new TaskService(h.f), dispatch: h.dispatch }, input)
    assert.ok(out.ok)
    if (!out.ok) return
    await h.elapse()
    const d = h.f.store.get('dispatches', out.dispatches[0]!.dispatch_id)
    assert.equal(d?.context_refs?.find(r => r.role === 'instruction')?.goal_echo, true)
    const prompt = promptOf(h, out.dispatches[0]!.dispatch_id)
    assert.equal(prompt.split('把卸载段也补上').length - 1, 1, `目标在交付文本里只出现一次：\n${prompt}`)
    assert.match(prompt, /（即任务目标）/)
  } finally { await h.f.close() }
})

test('F038-CODE-039：指令（instruction）只进首条消息 / 首派，任务目标仍是用户写的目标；缺省指令 = 目标；非字符串被拒', async () => {
  const h = await dispatchHarness()
  try {
    const services = { tasks: new TaskService(h.f), dispatch: h.dispatch }
    const out = await startTask(services, { ...input, idempotencyKey: 'ins-1', instruction: '把卸载段也补上\n\n---\n附件 notes.md：\n```\n细节\n```' })
    assert.ok(out.ok, JSON.stringify(out))
    if (!out.ok) return
    assert.equal(out.task.goal, '把卸载段也补上', '目标不含附件')
    assert.match(out.message.body, /附件 notes\.md/u, '首条消息 = 指令')
    assert.match(out.dispatches[0]?.instruction ?? '', /附件 notes\.md/u, '首派指令含附件')
    const plain = await startTask(services, { ...input, idempotencyKey: 'ins-2' })
    assert.ok(plain.ok && plain.message.body === '把卸载段也补上', '没给指令 = 目标')
    const bad = await startTask(services, { ...input, idempotencyKey: 'ins-3', instruction: 42 as never })
    assert.equal(bad.ok ? '' : bad.code, 'invalid_input')
  } finally { await h.f.close() }
})
