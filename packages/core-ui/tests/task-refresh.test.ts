/**
 * F011-CODE-007 —— 选中任务的记录随推送刷新：别处改了目标（或关闭 / 恢复）后，Room 推送的 `taskLifecycle` 与本页记录不一致即静默重读，
 * 不闪 loading；`reloadTask` 供改目标冲突后就地取最新记录。两个 store 共用一个假后端模拟两页。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createWorkbenchStore } from '../src/client/data/store.ts'
import type { CoreApi } from '../src/client/data/api.ts'
import { goalConflictOf } from '../src/client/views/task/lifecycle-model.ts'

const tick = (): Promise<void> => new Promise(r => setTimeout(r, 5))

function channel<T>() {
  const queue: T[] = []
  let wake: (() => void) | undefined
  const iterable: AsyncIterable<T> = {
    [Symbol.asyncIterator]() {
      return {
        async next() {
          for (;;) {
            const v = queue.shift()
            if (v !== undefined) return { value: v, done: false }
            await new Promise<void>(r => { wake = r })
          }
        },
        async return() { return { value: undefined, done: true } },
      }
    },
  }
  return { iterable, push(v: T) { queue.push(v); wake?.() } }
}

/** 共享后端：一条任务记录，两页各自订阅 Room。 */
function backend() {
  let task = { task_id: 'T', goal: 'G1', goal_revision: 1, lifecycle: 'open' } as Record<string, unknown>
  const rooms: ReturnType<typeof channel<never>>[] = []
  let getTaskCalls = 0
  const api = (): CoreApi => ({
    watchTaskList: () => channel<never>().iterable,
    watchRoom: () => { const c = channel<never>(); rooms.push(c); return c.iterable },
    executors: async () => [], combos: async () => [],
    executionEvents: () => channel<never>().iterable,
    getTask: async () => { getTaskCalls += 1; return { ...task } },
  }) as unknown as CoreApi
  const view = () => ({ room: { room_id: 'R', task_id: 'T' }, participants: [], messages: [], dispatches: [], executions: [], timeline: [],
    lifecycleEvents: [], taskRooms: [], taskLifecycle: { lifecycle: task.lifecycle, goalRevision: task.goal_revision } }) as never
  return {
    api, rooms, get getTaskCalls() { return getTaskCalls },
    write(patch: Record<string, unknown>) { task = { ...task, ...patch }; for (const r of rooms) r.push(view()) },
    push() { for (const r of rooms) r.push(view()) },
  }
}

test('CODE-007：另一页改目标后，本页收到 Room 推送即重读任务，显示新目标与版本，期间不闪 loading', async () => {
  const b = backend()
  const a = createWorkbenchStore(b.api())
  const other = createWorkbenchStore(b.api())
  a.select({ taskId: 'T', roomId: 'R' }); other.select({ taskId: 'T', roomId: 'R' })
  b.push()
  await tick()
  assert.equal((a.getState().task as { value: { goal: string } }).value.goal, 'G1')
  const seen: string[] = []
  a.subscribe(() => { seen.push(a.getState().task?.status ?? 'none') })
  b.write({ goal: 'G2', goal_revision: 2 })
  await tick()
  const task = a.getState().task
  assert.equal(task?.status, 'ready')
  assert.deepEqual([(task as { value: { goal: string } }).value.goal, (task as { value: { goal_revision: number } }).value.goal_revision], ['G2', 2])
  assert.ok(!seen.includes('loading'), '静默重读，不回到 loading')
  a.dispose(); other.dispose()
})

test('CODE-007：生命周期变化（另一页关闭任务）同样重读；推送与记录一致时不重读', async () => {
  const b = backend()
  const a = createWorkbenchStore(b.api())
  a.select({ taskId: 'T', roomId: 'R' })
  b.push(); await tick()
  const calls = b.getTaskCalls
  b.push(); await tick()
  assert.equal(b.getTaskCalls, calls, '一致不重读')
  b.write({ lifecycle: 'closed' }); await tick()
  assert.equal((a.getState().task as { value: { lifecycle: string } }).value.lifecycle, 'closed')
  a.dispose()
})

test('CODE-007：reloadTask 取最新记录写回 store（冲突后就地恢复用）', async () => {
  const b = backend()
  const a = createWorkbenchStore(b.api())
  a.select({ taskId: 'T', roomId: 'R' })
  await tick()
  b.write({ goal: 'G3', goal_revision: 3 }) // 推送里带新版本，但先手动重读
  const latest = await a.reloadTask()
  assert.equal(latest?.goal, 'G3')
  assert.equal((a.getState().task as { value: { goal: string } }).value.goal, 'G3')
  a.dispose()
})

test('CODE-007：冲突提示写明最新版本与目标，并说明再次保存以它为基线', () => {
  assert.equal(goalConflictOf({ goal: '新的目标', goal_revision: 3 } as never), '别处已改为第 3 版：「新的目标」。你的草稿保留，再次保存将覆盖第 3 版。')
})

/** 可扣住响应 / 注入失败的后端：getTask 在调用时取快照，`hold` 时等 release 才返回。 */
function gatedBackend() {
  let task = { task_id: 'T', goal: 'G1', goal_revision: 1, lifecycle: 'open' } as Record<string, unknown>
  const rooms: ReturnType<typeof channel<never>>[] = []
  const held: (() => void)[] = []
  let hold = false
  let failNext = 0
  let reads = 0
  const api = {
    watchTaskList: () => channel<never>().iterable,
    watchRoom: () => { const c = channel<never>(); rooms.push(c); return c.iterable },
    executors: async () => [], combos: async () => [],
    executionEvents: () => channel<never>().iterable,
    getTask: async () => {
      reads += 1
      if (failNext > 0) { failNext -= 1; throw new Error('暂时读不到') }
      const snap = { ...task }
      if (hold) await new Promise<void>(r => { held.push(r) })
      return snap
    },
  } as unknown as CoreApi
  const view = () => ({ room: { room_id: 'R', task_id: 'T' }, participants: [], messages: [], dispatches: [], executions: [], timeline: [],
    lifecycleEvents: [], taskRooms: [], taskLifecycle: { lifecycle: task.lifecycle, goalRevision: task.goal_revision } }) as never
  return {
    api, get reads() { return reads },
    set hold(v: boolean) { hold = v }, failOnce() { failNext += 1 },
    release() { for (const r of held.splice(0)) r() },
    write(patch: Record<string, unknown>) { task = { ...task, ...patch } },
    push() { for (const r of rooms) r.push(view()) },
  }
}
const goalOf = (s: ReturnType<typeof createWorkbenchStore>): string | undefined => (s.getState().task as { value?: { goal: string } } | undefined)?.value?.goal

test('CODE-007（Round 2）：首次读取在途时推送到了新版本——读回旧记录后与最新推送对账，再读一次', async () => {
  const b = gatedBackend()
  b.hold = true
  const a = createWorkbenchStore(b.api, { taskRefreshRetryMs: 5 })
  a.select({ taskId: 'T', roomId: 'R' }) // 首次读取取到 G1、被扣住
  await tick()
  b.write({ goal: 'G2', goal_revision: 2 })
  b.push()
  await tick()
  b.hold = false
  b.release()
  await tick(); await tick()
  assert.equal(goalOf(a), 'G2')
  a.dispose()
})

test('CODE-007（Round 2）：静默重读失败不吞掉——有界重试后显示新目标', async () => {
  const b = gatedBackend()
  const a = createWorkbenchStore(b.api, { taskRefreshRetryMs: 5 })
  a.select({ taskId: 'T', roomId: 'R' })
  b.push(); await tick()
  b.write({ goal: 'G2', goal_revision: 2 })
  b.failOnce()
  b.push()
  await tick(); await tick(); await tick()
  assert.equal(goalOf(a), 'G2')
  a.dispose()
})

test('CODE-013：在途的旧重读晚于本页保存返回——不覆盖已保存的新目标', async () => {
  const b = gatedBackend()
  const a = createWorkbenchStore(b.api, { taskRefreshRetryMs: 5 })
  a.select({ taskId: 'T', roomId: 'R' })
  b.push(); await tick()
  b.write({ goal: 'G2', goal_revision: 2 })
  b.hold = true
  b.push() // 触发重读，取到 G2 后被扣住
  await tick()
  b.hold = false
  b.write({ goal: 'G3', goal_revision: 3 })
  a.taskUpdated({ task_id: 'T', goal: 'G3', goal_revision: 3, lifecycle: 'open' } as never) // 本页保存成功
  const shown: (string | undefined)[] = []
  a.subscribe(() => { shown.push(goalOf(a)) })
  b.push()
  await tick()
  b.release() // 旧的 G2 晚到
  await tick(); await tick()
  assert.equal(goalOf(a), 'G3')
  assert.ok(!shown.includes('G2'), `保存后不得回退显示旧目标：${shown.join(' → ')}`)
  a.dispose()
})

/** 两个任务的可扣住后端（F011-CODE-015）。 */
function twoTaskBackend() {
  const tasks: Record<string, Record<string, unknown>> = {
    T: { task_id: 'T', goal: 'T1', goal_revision: 1, lifecycle: 'open' },
    B: { task_id: 'B', goal: 'B1', goal_revision: 1, lifecycle: 'open' },
  }
  const rooms: { roomId: string; c: ReturnType<typeof channel<never>> }[] = []
  const held: (() => void)[] = []
  let hold = false
  let reads = 0
  const api = {
    watchTaskList: () => channel<never>().iterable,
    watchRoom: (roomId: string) => { const c = channel<never>(); rooms.push({ roomId, c }); return c.iterable },
    executors: async () => [], combos: async () => [],
    executionEvents: () => channel<never>().iterable,
    getTask: async (id: string) => {
      reads += 1
      const snap = { ...tasks[id] }
      if (hold) await new Promise<void>(r => { held.push(r) })
      return snap
    },
  } as unknown as CoreApi
  const view = (taskId: string) => ({ room: { room_id: `R-${taskId}`, task_id: taskId }, participants: [], messages: [], dispatches: [], executions: [], timeline: [],
    lifecycleEvents: [], taskRooms: [], taskLifecycle: { lifecycle: tasks[taskId]?.lifecycle, goalRevision: tasks[taskId]?.goal_revision } }) as never
  return {
    api, get reads() { return reads },
    set hold(v: boolean) { hold = v },
    release() { for (const r of held.splice(0)) r() },
    write(taskId: string, patch: Record<string, unknown>) { tasks[taskId] = { ...tasks[taskId], ...patch } },
    push(taskId: string) { for (const r of rooms) if (r.roomId === `R-${taskId}`) r.c.push(view(taskId)) },
  }
}

test('CODE-015：手动重读（冲突恢复）在途时推送了新版本——读完后与最新推送对账，不停在旧版本', async () => {
  const b = twoTaskBackend()
  const a = createWorkbenchStore(b.api, { taskRefreshRetryMs: 5 })
  a.select({ taskId: 'T', roomId: 'R-T' })
  b.push('T'); await tick()
  b.hold = true
  const manual = a.reloadTask() // 取到 T1 后被扣住
  await tick()
  b.hold = false
  b.write('T', { goal: 'T2', goal_revision: 2 })
  b.push('T')
  await tick()
  b.release()
  await manual
  await tick(); await tick()
  assert.equal(goalOf(a), 'T2')
  a.dispose()
})

test('CODE-015：旧任务的重读在途时切到另一个任务——新任务的推送照常刷新，不被旧读取挡住', async () => {
  const b = twoTaskBackend()
  const a = createWorkbenchStore(b.api, { taskRefreshRetryMs: 5 })
  a.select({ taskId: 'T', roomId: 'R-T' })
  b.push('T'); await tick()
  b.hold = true
  void a.reloadTask() // T 的手动重读被扣住（之后不释放）
  await tick()
  b.hold = false
  a.select({ taskId: 'B', roomId: 'R-B' })
  b.push('B'); await tick()
  assert.equal(goalOf(a), 'B1')
  b.write('B', { goal: 'B2', goal_revision: 2 })
  b.push('B')
  await tick(); await tick()
  assert.equal(goalOf(a), 'B2')
  b.release() // 旧 T 响应最后才回来，不得改写 B
  await tick(); await tick()
  assert.equal(goalOf(a), 'B2')
  a.dispose()
})
