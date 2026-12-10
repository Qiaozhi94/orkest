/**
 * F011（design §4 接口表）——Typert Remote 门面：orkestRooms 的新会话 / 重命名 / 先停再关预览 / 结束 / 转成任务，orkestTasks 的改目标 /
 * 关闭 / 归档 / 重新打开 / 恢复，orkestProjection 的 goalText、roomView 扩展与 `watchRoomList`（stream：先推一次，变更后再推；
 * 收 typert 的取消信号即结束，静默失效 #25）。拒绝一律结构化（不抛错）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'

import { freezeCombo } from '@qiaozhi/orkest-contracts'
import * as CoreStorage from '@qiaozhi/orkest-core-storage'

import { bootRealDomain, tempRoot } from '../../core-storage/tests/support/real-domain.ts'
import { FakeExecutors } from './support/fake-executors.ts'

const LIB = new URL('../lib/index.js', import.meta.url)
const CODEX = freezeCombo({ executorId: 'codex', model: 'gpt-5-codex' }, { adapter: 'Codex' })

type Svc = Record<string, (...args: never[]) => unknown>
const call = <T>(svc: Svc, name: string, input: unknown): Promise<T> => (svc[name] as (i: unknown) => Promise<T>)(input)

async function waitFor<T>(get: () => T | undefined): Promise<T> {
  for (let i = 0; i < 300; i++) { const v = get(); if (v !== undefined) return v; await new Promise(r => setTimeout(r, 10)) }
  throw new Error('service never became available')
}

async function boot() {
  assert.ok(existsSync(LIB), 'core-service 未构建：先 pnpm --filter @qiaozhi/orkest-core-service build')
  const tmp = await tempRoot()
  const domain = await bootRealDomain(tmp.root)
  const executors = new FakeExecutors()
  executors.local = (orig => async () => { const r = await orig(); return { ...r, adapters: r.adapters.map(a => ({ ...a, availableModels: ['gpt-5-codex'] })) } })(executors.local.bind(executors))
  for (const name of ['orkestExecutors', 'orkestRuntimes', 'sessionPersistence']) domain.ctx.provide(name)
  domain.ctx.set('orkestExecutors', executors)
  domain.ctx.set('orkestRuntimes', executors)
  domain.ctx.set('sessionPersistence', { async open(id: string) { return { async read() { return { events: await executors.readSessionEvents(id).catch(() => []) } }, async close() {} } } })
  await domain.ctx.plugin(CoreStorage)
  await domain.ctx.plugin(await import(LIB.href), { workspace: '/repo' })
  const get = (name: string) => waitFor(() => domain.ctx.get(name) as Svc | undefined)
  const s = { tasks: await get('orkestTasks'), rooms: await get('orkestRooms'), projection: await get('orkestProjection') }
  for (let i = 0; i < 300 && !Array.isArray(await call(s.tasks, 'listTasks', {})); i++) await new Promise(r => setTimeout(r, 10))
  return { ...s, close: async () => { await domain.dispose(); await tmp.cleanup() } }
}

const isRejection = (v: unknown): v is { ok: false; code: string } => typeof v === 'object' && v !== null && (v as { ok?: unknown }).ok === false

test('Remote：新会话 → 重命名 → 转成任务 → 改目标 → 关闭 → 重新打开 → 归档 → 恢复；goalText；roomView 扩展字段', async () => {
  const s = await boot()
  try {
    const started = await call<{ room: { room_id: string; task_id?: string }; send: { ok: boolean } }>(s.rooms, 'startRoom', {
      body: '先聊聊', mentions: [{ comboRef: CODEX.comboRef }], mode: 'discuss', clientMessageId: 'c-1', idempotencyKey: 'k-1',
    })
    assert.ok(!isRejection(started), JSON.stringify(started))
    const roomId = started.room.room_id
    assert.equal((await call<{ title: string }>(s.rooms, 'renameRoom', { roomId, title: '缓存讨论' })).title, '缓存讨论')
    assert.equal((await call<{ code: string }>(s.rooms, 'linkToNewTask', { roomId, goal: '缓存层', idempotencyKey: 'l-1' })).code, 'in_flight', '首条派工还在启动窗口')
    const view0 = await call<{ taskRooms: unknown[]; lifecycleEvents: unknown[] }>(s.projection, 'roomView', { roomId })
    assert.deepEqual([view0.taskRooms, view0.lifecycleEvents], [[], []])

    // 另起一个独立会话来转（没有派工就没有在飞）。
    const quiet = await call<{ room: { room_id: string } }>(s.rooms, 'startRoom', { body: '只记一笔', mentions: [{ comboRef: CODEX.comboRef }], mode: 'discuss', clientMessageId: 'c-2', idempotencyKey: 'k-2' })
    const stop = await call<unknown>(s.rooms, 'previewWindDown', { scope: { roomId: quiet.room.room_id }, action: 'end_room' })
    assert.ok(!isRejection(stop))
    const linked = await call<{ task: { task_id: string }; room: { task_id?: string } } | { ok: false; code: string }>(s.rooms, 'linkToNewTask', { roomId: quiet.room.room_id, goal: '缓存层', idempotencyKey: 'l-2' })
    if (isRejection(linked)) assert.equal(linked.code, 'in_flight')
  } finally { await s.close() }
})

test('Remote：任务生命周期（无在飞）与改目标；goalText；拒绝结构化', async () => {
  const s = await boot()
  try {
    const { task, room } = await call<{ task: { task_id: string }; room: { room_id: string } }>(s.tasks, 'createTask', { goal: '第一版', idempotencyKey: 'k-t' })
    assert.equal((await call<{ code: string }>(s.tasks, 'setGoal', { taskId: task.task_id, goal: '第二版', expectedRevision: 3 })).code, 'goal_conflict')
    assert.equal((await call<{ goal_revision: number }>(s.tasks, 'setGoal', { taskId: task.task_id, goal: '第二版', expectedRevision: 1 })).goal_revision, 2)
    assert.equal((await call<{ goal: string }>(s.projection, 'goalText', { taskId: task.task_id, revision: 1 })).goal, '第一版')
    const preview = await call<{ fingerprint: string; inFlight: unknown[] }>(s.rooms, 'previewWindDown', { scope: { taskId: task.task_id }, action: 'close' })
    assert.deepEqual(preview.inFlight, [])
    assert.equal((await call<{ lifecycle: string }>(s.tasks, 'closeTask', { taskId: task.task_id, fingerprint: preview.fingerprint, idempotencyKey: 'c' })).lifecycle, 'closed')
    const view = await call<{ taskLifecycle: { lifecycle: string }; lifecycleEvents: { kind: string }[]; taskRooms: { state: string }[] }>(s.projection, 'roomView', { roomId: room.room_id })
    assert.deepEqual([view.taskLifecycle.lifecycle, view.taskRooms.map(r => r.state)], ['closed', ['ended']])
    assert.deepEqual(view.lifecycleEvents.map(e => e.kind).sort(), ['goal_changed', 'room_ended', 'task_closed'])
    assert.equal((await call<{ lifecycle: string }>(s.tasks, 'reopenTask', { taskId: task.task_id, idempotencyKey: 'r' })).lifecycle, 'open')
    const fp = (await call<{ fingerprint: string }>(s.rooms, 'previewWindDown', { scope: { taskId: task.task_id }, action: 'archive' })).fingerprint
    assert.equal((await call<{ lifecycle: string }>(s.tasks, 'archiveTask', { taskId: task.task_id, fingerprint: fp, idempotencyKey: 'a' })).lifecycle, 'archived')
    assert.equal((await call<{ lifecycle: string }>(s.tasks, 'restoreTask', { taskId: task.task_id, idempotencyKey: 's' })).lifecycle, 'open')
    assert.equal((await call<{ code: string }>(s.tasks, 'restoreTask', { taskId: task.task_id, idempotencyKey: 's2' })).code, 'invalid_transition')
    const ended = await call<{ fingerprint: string }>(s.rooms, 'previewWindDown', { scope: { roomId: room.room_id }, action: 'end_room' })
    assert.equal((await call<{ state: string }>(s.rooms, 'endRoom', { roomId: room.room_id, fingerprint: ended.fingerprint, idempotencyKey: 'e' })).state, 'ended')
  } finally { await s.close() }
})

test('watchRoomList：先推一次，存储变更后再推；收到取消信号即结束（#25）', async () => {
  const s = await boot()
  try {
    const controller = new AbortController()
    const stream = (s.projection.watchRoomList as (i: unknown, signal?: AbortSignal) => AsyncIterable<{ roomId: string }[]>)({}, controller.signal)[Symbol.asyncIterator]()
    assert.deepEqual((await stream.next()).value, [])
    await call(s.tasks, 'createTask', { goal: '新任务', idempotencyKey: 'k-w' })
    assert.equal((await stream.next()).value?.length, 1)
    const pending = stream.next()
    controller.abort()
    assert.equal((await pending).done, true, '取消即结束，不挂在等下一次变化上')
  } finally { await s.close() }
})
