/**
 * T042 — core-storage / core-service 装成 Cordis 插件（spec IR-001–IR-004）。
 *
 * 真实 Cordis Context + 真实 storage-domain（临时目录）+ F002 替身服务；core-service 装的是**构建产物**
 * `lib/index.js`（Remote 门面含 TC39 装饰器，Node 类型擦除跑不了源码）——测试前需 `pnpm --filter
 * @qiaozhi/orkest-core-service build`（verify 已在测试前构建）。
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

async function waitFor<T>(get: () => T | undefined): Promise<T> {
  for (let i = 0; i < 300; i++) { const v = get(); if (v !== undefined) return v; await new Promise(r => setTimeout(r, 10)) }
  throw new Error('service never became available')
}

type Svc = Record<string, (...args: never[]) => unknown>

async function boot() {
  assert.ok(existsSync(LIB), 'core-service 未构建：先 pnpm --filter @qiaozhi/orkest-core-service build')
  const tmp = await tempRoot()
  const domain = await bootRealDomain(tmp.root)
  const executors = new FakeExecutors()
  for (const name of ['orkestExecutors', 'orkestRuntimes', 'sessionPersistence']) domain.ctx.provide(name)
  domain.ctx.set('orkestExecutors', executors)
  domain.ctx.set('orkestRuntimes', executors)
  domain.ctx.set('sessionPersistence', {
    async open(id: string) { return { async read() { return { events: await executors.readSessionEvents(id).catch(() => []) } }, async close() {} } },
  })
  await domain.ctx.plugin(CoreStorage)
  await domain.ctx.plugin(await import(LIB.href), { workspace: '/repo' })
  const get = (name: string) => waitFor(() => domain.ctx.get(name) as Svc | undefined)
  const services = { tasks: await get('orkestTasks'), rooms: await get('orkestRooms'), dispatch: await get('orkestDispatch'), projection: await get('orkestProjection') }
  // F033 FR-010：Remote 激活即注册，Core 启动完成前统一 not_ready——等到放行再用。
  for (let i = 0; i < 300 && !Array.isArray(await (services.tasks.listTasks as (i: unknown) => Promise<unknown>)({})); i++) await new Promise(r => setTimeout(r, 10))
  const storage = await waitFor(() => domain.ctx.get('orkestCoreStorage') as unknown as { store: { put(t: string, r: unknown): Promise<void> } } | undefined)
  // F020（IR-001）：服务端只读服务（非 Remote 门面），与门面同一门控。
  const attention = await get('orkestAttention') as unknown as { current(): readonly { code: string; roomId: string; taskId?: string; roomTitle?: string }[]; changes(signal?: AbortSignal): AsyncIterable<void> }
  return { ...services, attention, executors, storage, close: async () => { await domain.dispose(); await tmp.cleanup() } }
}

test('装载后四个 Remote 门面都注册为 Cordis 服务，且声明了 Typert 绑定', async () => {
  const s = await boot()
  try {
    for (const [key, svc] of Object.entries({ orkestTasks: s.tasks, orkestRooms: s.rooms, orkestDispatch: s.dispatch, orkestProjection: s.projection })) {
      assert.equal((svc as unknown as { typertRemote?: { serviceKey: string } }).typertRemote?.serviceKey, key)
    }
  } finally { await s.close() }
})

test('经门面走一遍：建任务 → Room 只有用户参与者 → @ 派工受理（启动对账已跑完）→ 任务列表可读', async () => {
  const s = await boot()
  try {
    const { task, room } = await (s.tasks.createTask as (i: unknown) => Promise<{ task: { task_id: string }; room: { room_id: string } }>)({ goal: '补全安装段', idempotencyKey: 'k-1' })
    const participants = await (s.rooms.listParticipants as (i: unknown) => Promise<{ kind: string }[]>)({ roomId: room.room_id })
    assert.deepEqual(participants.map(p => p.kind), ['user'])
    const sent = await (s.dispatch.send as (i: unknown) => Promise<{ ok: boolean; dispatches?: { state: string }[]; code?: string }>)({
      roomId: room.room_id, clientMessageId: 'm-1', body: '@codex 干活', mentions: [{ comboRef: CODEX.comboRef }],
    })
    assert.equal(sent.ok, true, `send 被拒：${sent.code}`)
    assert.equal(sent.dispatches?.[0]?.state, 'pending_start')
    const rows = await (s.projection.taskList as (i: unknown) => Promise<{ taskId: string; status: string }[]>)({})
    assert.deepEqual(rows.map(r => [r.taskId, r.status]), [[task.task_id, 'running']])
    const view = await (s.projection.roomView as (i: unknown) => Promise<{ messages: unknown[]; dispatches: unknown[] }>)({ roomId: room.room_id })
    assert.deepEqual([view.messages.length, view.dispatches.length], [1, 1])
  } finally { await s.close() }
})

test('executors / combos：在线状态、能力位与可 @ 的组合来自 F002 的执行器与运行时服务', async () => {
  const s = await boot()
  try {
    s.executors.setOffline('zcode', '未登录')
    const statuses = await (s.projection.executors as (i: unknown) => Promise<{ executorId: string; online: boolean; reason?: string; displayName: string }[]>)({})
    const zcode = statuses.find(x => x.executorId === 'zcode')
    assert.deepEqual([zcode?.online, zcode?.reason], [false, '未登录'])
    assert.equal(statuses.find(x => x.executorId === 'claude-code')?.displayName, 'Claude Code')
  } finally { await s.close() }
})

test('watchTaskList：先推一次当前列表，存储变更后再推（stream 经 domain/changed 驱动）', async () => {
  const s = await boot()
  try {
    const stream = (s.projection.watchTaskList as (i: unknown) => AsyncIterable<{ taskId: string }[]>)({})[Symbol.asyncIterator]()
    const first = await stream.next()
    assert.deepEqual(first.value, [])
    await (s.tasks.createTask as (i: unknown) => Promise<unknown>)({ goal: '新任务', idempotencyKey: 'k-2' })
    const second = await stream.next()
    assert.equal(second.value?.length, 1)
    await stream.return?.()
  } finally { await s.close() }
})

test('F020 IR-001 接线：orkestAttention 登记为 Cordis 服务；current() 与 Room 投影同源、changes() 经 domain/changed 再产出', async () => {
  const s = await boot()
  try {
    const { task, room } = await (s.tasks.createTask as (i: unknown) => Promise<{ task: { task_id: string }; room: { room_id: string; title: string } }>)({ goal: '提醒', idempotencyKey: 'k-a' })
    const ac = new AbortController()
    const it = s.attention.changes(ac.signal)[Symbol.asyncIterator]()
    assert.equal((await it.next()).done, false, '就绪后先产出一次')
    const now = new Date().toISOString()
    await s.storage.store.put('dispatches', {
      dispatch_id: 'dsp_a', room_id: room.room_id, origin: 'user', target_participant_id: 'par_a', combo_snapshot: { executor_id: 'codex', model: 'm' },
      instruction: 'x', context_sources: [], adoption: 'pending', state: 'submitted', idempotency_key: 'dsp_a', created_at: now, submitted_at: now,
    })
    await s.storage.store.put('executions', {
      execution_id: 'exe_a', dispatch_id: 'dsp_a', sequence: 1, executor_id: 'codex', runtime_id: 'local', executor_session_id: 's-a',
      observed_state: 'waiting_approval', cold_start: true, started_at: now, last_observed_at: now,
    })
    assert.equal((await it.next()).done, false, '存储变更后再产出')
    const items = s.attention.current()
    const view = await (s.projection.roomView as (i: unknown) => Promise<{ attention: { code: string }[] }>)({ roomId: room.room_id })
    assert.deepEqual(items.map(i => i.code), view.attention.map(i => i.code))
    assert.deepEqual([items[0]?.code, items[0]?.taskId, items[0]?.roomTitle], ['waiting_approval', task.task_id, room.title])
    ac.abort()
    assert.equal((await it.next()).done, true, '取消即结束')
  } finally { await s.close() }
})

test('CODE-010 接线：打开 watchRoom 流即对该 Room 的执行按需探测一次（问到 sessionAlive），不等定时扫描', async () => {
  const s = await boot()
  try {
    const { room } = await (s.tasks.createTask as (i: unknown) => Promise<{ room: { room_id: string } }>)({ goal: '探测', idempotencyKey: 'k-p' })
    const old = new Date(Date.now() - 120_000).toISOString()
    await s.storage.store.put('dispatches', {
      dispatch_id: 'dsp_p', room_id: room.room_id, origin: 'user', target_participant_id: 'par_p', combo_snapshot: { executor_id: 'codex', model: 'm' },
      instruction: 'x', context_sources: [], adoption: 'pending', state: 'submitted', idempotency_key: 'dsp_p', created_at: old, submitted_at: old,
    })
    await s.storage.store.put('executions', {
      execution_id: 'exe_p', dispatch_id: 'dsp_p', sequence: 1, executor_id: 'codex', runtime_id: 'local', executor_session_id: 's-probe',
      observed_state: 'running', cold_start: true, started_at: old, last_observed_at: old,
    })
    s.executors.setAlive('s-probe', false)
    const stream = (s.projection.watchRoom as (i: unknown) => AsyncIterable<unknown>)({ roomId: room.room_id })[Symbol.asyncIterator]()
    await stream.next()
    await new Promise(r => setTimeout(r, 100))
    assert.ok(s.executors.calls.sessionAlive.includes('s-probe'), '打开 Room 时问过 sessionAlive')
    await stream.return?.()
  } finally { await s.close() }
})
