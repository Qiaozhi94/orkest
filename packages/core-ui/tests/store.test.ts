/**
 * F003 T023 / T024 / T027 — 工作面 store：两路推送驱动、错误态与重试、乐观 pending 行与首响登记顺序、
 * 在飞执行订阅实时事件、终态执行读完整回答（进行中则稍后重读）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { approvalStatusOf } from '../src/client/approval-model.ts'
import { createWorkbenchStore } from '../src/client/data/store.ts'
import type { ExecutionLive } from '../src/client/data/store.ts'
import type { CoreApi } from '../src/client/data/api.ts'

/** 可手动推送 / 失败的异步流。 */
function channel<T>() {
  const queue: T[] = []
  let wake: (() => void) | undefined
  let failure: unknown
  let closed = false
  const iterable: AsyncIterable<T> = {
    [Symbol.asyncIterator]() {
      return {
        async next() {
          for (;;) {
            if (failure !== undefined) throw failure
            const v = queue.shift()
            if (v !== undefined) return { value: v, done: false }
            if (closed) return { value: undefined, done: true }
            await new Promise<void>(r => { wake = r })
          }
        },
        async return() { closed = true; return { value: undefined, done: true } },
      }
    },
  }
  return { iterable, push(v: T) { queue.push(v); wake?.() }, fail(e: unknown) { failure = e; wake?.() }, end() { closed = true; wake?.() }, get closed() { return closed } }
}

const tick = (): Promise<void> => new Promise(r => setTimeout(r, 5))

function fakeApi(over: Partial<CoreApi> = {}) {
  const taskStreams: ReturnType<typeof channel<readonly never[]>>[] = []
  const roomStreams: ReturnType<typeof channel<never>>[] = []
  const api = {
    watchTaskList: () => { const c = channel<readonly never[]>(); taskStreams.push(c); return c.iterable },
    watchRoom: () => { const c = channel<never>(); roomStreams.push(c); return c.iterable },
    executors: async () => [],
    combos: async () => [],
    executionEvents: () => channel<never>().iterable,
    executionAnswer: async () => ({ kind: 'complete', text: 'done' }),
    getTask: async () => null,
    ...over,
  } as unknown as CoreApi
  return { api, taskStreams, roomStreams }
}

const emptyView = (over: Record<string, unknown> = {}) => ({ room: null, participants: [], messages: [], dispatches: [], executions: [], timeline: [], ...over }) as never

test('任务列表：先 loading，推送到达转 ready；流报错（不自动重连）转 error，重试重新订阅并回到 loading', async () => {
  const { api, taskStreams } = fakeApi()
  const store = createWorkbenchStore(api, { streamGiveUpMs: 0 })
  store.start()
  assert.equal(store.getState().taskList.status, 'loading')
  taskStreams[0]?.push([])
  await tick()
  assert.deepEqual(store.getState().taskList, { status: 'ready', value: [] })
  taskStreams[0]?.fail(new Error('连接断了'))
  await tick()
  assert.deepEqual(store.getState().taskList, { status: 'error', message: '连接断了' })
  store.retryTaskList()
  assert.equal(store.getState().taskList.status, 'loading')
  assert.equal(taskStreams.length, 2)
  store.dispose()
})

test('BUG-20261004005：任务列表推送断开——保留旧列表、标重连中，退避后自动重订阅，首条推送到达即恢复', async () => {
  const { api, taskStreams } = fakeApi()
  const store = createWorkbenchStore(api, { streamRetryMs: 10 })
  store.start()
  taskStreams[0]?.push([{ taskId: 'T1' }] as never)
  await tick()
  taskStreams[0]?.fail(new Error('连接断了'))
  await tick()
  assert.equal(store.getState().taskList.status, 'ready', '断开期间保留上一次的列表')
  assert.equal(store.getState().reconnecting.taskList, true)
  await new Promise(r => setTimeout(r, 30))
  assert.equal(taskStreams.length, 2, '退避后自动重订阅，不用点重试')
  taskStreams[1]?.push([{ taskId: 'T1' }, { taskId: 'T2' }] as never)
  await tick()
  assert.equal(store.getState().reconnecting.taskList, false)
  const list = store.getState().taskList
  assert.equal(list.status === 'ready' ? list.value.length : -1, 2)
  store.dispose()
})

test('BUG-20261004005：连续失败按 1、2、4… 退避；重订阅本身也失败时继续重试', async t => {
  // BUG-20261010001：原写法用真实计时（等 15ms 测 10ms 的重试），verify 满负载时计时器晚到即红。
  // 只接管 setTimeout、手动拨钟，到点前后各查一次；微任务（流失败 → 安排重试）用不受接管的 setImmediate 排空。
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const settle = async (): Promise<void> => { for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)) }
  const { api, taskStreams } = fakeApi()
  const store = createWorkbenchStore(api, { streamRetryMs: 10 })
  store.start()
  taskStreams[0]?.fail(new Error('断'))
  await settle()
  t.mock.timers.tick(9)
  await settle()
  assert.equal(taskStreams.length, 1, '第一次等 10ms，9ms 时未到点')
  t.mock.timers.tick(1)
  await settle()
  assert.equal(taskStreams.length, 2)
  taskStreams[1]?.fail(new Error('还断'))
  await settle()
  t.mock.timers.tick(19)
  await settle()
  assert.equal(taskStreams.length, 2, '第二次等 20ms，19ms 时未到点')
  t.mock.timers.tick(1)
  await settle()
  assert.equal(taskStreams.length, 3)
  assert.equal(store.getState().taskList.status, 'loading', '从没读到过列表：重连期间仍是 loading，不闪错误态')
  store.dispose()
})

test('BUG-20261004005：自动重连超过放弃时长仍不成功——转错误态给「重试」', async () => {
  const { api, taskStreams } = fakeApi()
  const store = createWorkbenchStore(api, { streamRetryMs: 5, streamGiveUpMs: 30 })
  store.start()
  taskStreams[0]?.push([] as never)
  await tick()
  for (let i = 0; i < 6 && store.getState().taskList.status !== 'error'; i++) {
    taskStreams.at(-1)?.fail(new Error('一直断'))
    await new Promise(r => setTimeout(r, 25))
  }
  assert.deepEqual(store.getState().taskList, { status: 'error', message: '一直断' })
  assert.equal(store.getState().reconnecting.taskList, false)
  store.dispose()
})

test('BUG-20261004005：Room 推送断开——保留时间线、标重连中，自动重订阅后以新投影为准；切走 Room 后旧的重连作废', async () => {
  const { api, roomStreams } = fakeApi()
  const store = createWorkbenchStore(api, { streamRetryMs: 10 })
  store.select({ taskId: 'T', roomId: 'R1' })
  roomStreams[0]?.push(emptyView({ room: { room_id: 'R1' } }))
  await tick()
  roomStreams[0]?.fail(new Error('连接断了'))
  await tick()
  assert.equal(store.getState().room?.status, 'ready')
  assert.equal(store.getState().reconnecting.room, true)
  await new Promise(r => setTimeout(r, 30))
  assert.equal(roomStreams.length, 2)
  roomStreams[1]?.push(emptyView({ room: { room_id: 'R1' }, messages: [{ message_id: 'm' }] }))
  await tick()
  assert.equal(store.getState().reconnecting.room, false)
  roomStreams[1]?.fail(new Error('又断了'))
  await tick()
  store.select({ taskId: 'T2', roomId: 'R2' })
  await new Promise(r => setTimeout(r, 40))
  assert.equal(roomStreams.length, 3, '只有新 Room 的订阅，R1 的重连作废')
  assert.equal(store.getState().reconnecting.room, false)
  store.dispose()
})

test('切换 Room：旧订阅作废（它后来的推送不再覆盖新 Room），新 Room 从 loading 开始', async () => {
  const { api, roomStreams } = fakeApi()
  const store = createWorkbenchStore(api)
  store.select({ taskId: 'T1', roomId: 'R1' })
  store.select({ taskId: 'T2', roomId: 'R2' })
  assert.equal(store.getState().room?.status, 'loading')
  roomStreams[0]?.push(emptyView({ room: { room_id: 'R1' } }))
  await tick()
  assert.equal(store.getState().room?.status, 'loading', '旧 Room 的推送被丢弃')
  roomStreams[1]?.push(emptyView({ room: { room_id: 'R2' } }))
  await tick()
  const room = store.getState().room
  assert.equal(room?.status === 'ready' && (room.value as { room: { room_id: string } }).room.room_id, 'R2')
  store.dispose()
})

test('发送受理：先登记首响、再写乐观 pending 行；推送带上同一 Dispatch 后乐观行撤掉', async () => {
  const order: string[] = []
  const d = { dispatch_id: 'd1', state: 'pending_start' }
  const { api, roomStreams } = fakeApi({ send: async () => ({ ok: true, message: {}, dispatches: [d], steers: [] }) as never })
  const store = createWorkbenchStore(api)
  store.select({ taskId: 'T', roomId: 'R' })
  store.subscribe(() => { if (store.getState().optimistic.length > 0 && !order.includes('render')) order.push('render') })
  await store.send({ roomId: 'R', clientMessageId: 'c', body: 'x', mentions: [] }, ids => { order.push(`expect:${ids.join(',')}`) })
  assert.deepEqual(order, ['expect:d1', 'render'])
  roomStreams[0]?.push(emptyView({ dispatches: [d] }))
  await tick()
  assert.equal(store.getState().optimistic.length, 0)
  store.dispose()
})

test('发送被拒：不写乐观行，拒绝原样返回', async () => {
  const { api } = fakeApi({ send: async () => ({ ok: false, code: 'member_in_flight', message: '在飞' }) as never })
  const store = createWorkbenchStore(api)
  const r = await store.send({ roomId: 'R', clientMessageId: 'c', body: 'x', mentions: [] })
  assert.equal(r.ok, false)
  assert.equal(store.getState().optimistic.length, 0)
  store.dispose()
})

test('在飞执行订阅实时事件（每个执行只订一次）；终态执行读完整回答，进行中则稍后重读', async () => {
  const events = channel<never>()
  let subscribed = 0
  let answers = 0
  const { api, roomStreams } = fakeApi({
    executionEvents: () => { subscribed += 1; return events.iterable },
    executionAnswer: async () => { answers += 1; return (answers === 1 ? { kind: 'in_progress' } : { kind: 'complete', text: '全文' }) as never },
  })
  const store = createWorkbenchStore(api)
  store.select({ taskId: 'T', roomId: 'R' })
  const running = emptyView({ executions: [{ execution_id: 'e1', dispatch_id: 'd', sequence: 1, observed_state: 'running' }] })
  roomStreams[0]?.push(running)
  roomStreams[0]?.push(running)
  await tick()
  assert.equal(subscribed, 1)
  events.push({ kind: 'text', delta: '你' } as never)
  await tick()
  assert.equal(store.getState().live.e1?.items.length, 1)
  roomStreams[0]?.push(emptyView({ executions: [{ execution_id: 'e1', dispatch_id: 'd', sequence: 1, observed_state: 'completed' }] }))
  await new Promise(r => setTimeout(r, 650))
  assert.equal(answers, 2, '进行中 → 稍后重读一次')
  assert.deepEqual(store.getState().answers.e1, { status: 'ready', value: { kind: 'complete', text: '全文' } })
  store.dispose()
})

const waiting = emptyView({ executions: [{ execution_id: 'e1', dispatch_id: 'd', sequence: 1, observed_state: 'waiting_approval' }] })
const approvalReq = { kind: 'approval_request', requestId: 'r1', approvalKind: 'command', detailJson: '"rm -rf build/"' } as never

test('BUG-20261004004：实时流在轮次结束前断开——不判结束、审批仍待应答；退避后重订阅，回放整体替换旧条目不重复', async () => {
  const streams: ReturnType<typeof channel<never>>[] = []
  const { api, roomStreams } = fakeApi({ executionEvents: () => { const c = channel<never>(); streams.push(c); return c.iterable } })
  const store = createWorkbenchStore(api, { liveRetryMs: 10 })
  store.select({ taskId: 'T', roomId: 'R' })
  roomStreams[0]?.push(waiting)
  await tick()
  streams[0]?.push(approvalReq)
  await tick()
  store.markAnswered('e1', 'r0', 'allow')
  streams[0]?.fail(new Error('连接被回收'))
  await tick()
  const dropped = store.getState().live.e1
  assert.equal(dropped?.ended, false, '断开不等于执行结束')
  assert.equal(approvalStatusOf(dropped as ExecutionLive, 0, 'waiting_approval'), 'pending', '断开后审批卡仍可应答')
  await new Promise(r => setTimeout(r, 30))
  assert.equal(streams.length, 2, '退避后按投影（仍在等审批）重订阅')
  streams[1]?.push(approvalReq)
  await tick()
  assert.equal(store.getState().live.e1?.items.length, 1, '回放的第一条整体替换旧条目，不重复')
  assert.deepEqual(store.getState().live.e1?.answered, { r0: 'allow' }, '本页的应答记录保留')
  store.dispose()
})

test('BUG-20261004004：收到轮次结束事件后流结束——判结束、不重订阅', async () => {
  const streams: ReturnType<typeof channel<never>>[] = []
  const { api, roomStreams } = fakeApi({ executionEvents: () => { const c = channel<never>(); streams.push(c); return c.iterable } })
  const store = createWorkbenchStore(api, { liveRetryMs: 10 })
  store.select({ taskId: 'T', roomId: 'R' })
  roomStreams[0]?.push(waiting)
  await tick()
  streams[0]?.push(approvalReq)
  streams[0]?.push({ kind: 'status', state: 'stopped' } as never)
  await tick()
  streams[0]?.end()
  await new Promise(r => setTimeout(r, 30))
  assert.equal(store.getState().live.e1?.ended, true)
  assert.equal(approvalStatusOf(store.getState().live.e1 as ExecutionLive, 0, 'waiting_approval'), 'expired', '轮次真的结束了，未应答的审批失效')
  assert.equal(streams.length, 1)
  store.dispose()
})

test('断开时投影已是终态——下一次订阅读取历史过程', async () => {
  const streams: ReturnType<typeof channel<never>>[] = []
  const { api, roomStreams } = fakeApi({ executionEvents: () => { const c = channel<never>(); streams.push(c); return c.iterable } })
  const store = createWorkbenchStore(api, { liveRetryMs: 10 })
  store.select({ taskId: 'T', roomId: 'R' })
  roomStreams[0]?.push(waiting)
  await tick()
  roomStreams[0]?.push(emptyView({ executions: [{ execution_id: 'e1', dispatch_id: 'd', sequence: 1, observed_state: 'completed' }] }))
  streams[0]?.fail(new Error('连接被回收'))
  await new Promise(r => setTimeout(r, 40))
  assert.equal(streams.length, 2)
  const tool = { kind: 'tool_use', callId: 'history', name: 'read_file' }
  streams[1]?.push(tool as never)
  streams[1]?.end()
  await tick()
  assert.deepEqual(store.getState().live.e1?.items, [tool])
  assert.equal(store.getState().live.e1?.ended, true)
  store.dispose()
})

test('unknown 执行不订阅实时事件（等重新探测）；卸载后关闭所有流', async () => {
  let subscribed = 0
  const { api, roomStreams, taskStreams } = fakeApi({ executionEvents: () => { subscribed += 1; return channel<never>().iterable } })
  const store = createWorkbenchStore(api)
  store.start()
  store.select({ taskId: 'T', roomId: 'R' })
  roomStreams[0]?.push(emptyView({ executions: [{ execution_id: 'e1', dispatch_id: 'd', sequence: 1, observed_state: 'unknown' }] }))
  await tick()
  assert.equal(subscribed, 0)
  store.dispose()
  await tick()
  assert.equal(taskStreams[0]?.closed, true)
  assert.equal(roomStreams[0]?.closed, true)
})

test('执行器刷新进行中再次触发：在途期间的请求合并成一次补刷（启动 / 进 Room / 打开 @ 会连着触发；BUG-20261115004 起不再并进在途那次）', async () => {
  let calls = 0
  const { api } = fakeApi({ executors: async () => { calls += 1; await new Promise(r => setTimeout(r, 20)); return [] }, combos: async () => [] })
  const store = createWorkbenchStore(api)
  await Promise.all([store.refreshExecutors(), store.refreshExecutors(), store.refreshExecutors()])
  assert.equal(calls, 2, '在途一次 + 补刷一次（三次请求不放大成三次）')
  await store.refreshExecutors()
  assert.equal(calls, 3)
  store.dispose()
})

test('BUG-20261121001：afterProbe 刷新带 reuseLast（不起探测）；缺省不带；在途时排队的请求里有一个要探测，补刷就探测', async () => {
  const seen: string[] = []
  let gate: (() => void) | undefined
  const { api } = fakeApi({
    executors: async (o?: { reuseLast?: boolean }) => { seen.push(`e:${String(o?.reuseLast === true)}`); if (gate === undefined) await new Promise<void>(r => { gate = r }); return [] },
    combos: async (o?: { reuseLast?: boolean }) => { seen.push(`c:${String(o?.reuseLast === true)}`); return [] },
  } as Partial<CoreApi>)
  const store = createWorkbenchStore(api)
  const first = store.refreshExecutors({ afterProbe: true })
  await tick()
  assert.deepEqual(seen, ['e:true', 'c:true'], '探测后的同步沿用结论')
  const queued = [store.refreshExecutors({ afterProbe: true }), store.refreshExecutors()]
  gate?.()
  await Promise.all([first, ...queued])
  assert.deepEqual(seen.slice(2), ['e:false', 'c:false'], '排队里有要探测的请求：补刷探测')
  seen.length = 0
  await store.refreshExecutors()
  assert.deepEqual(seen, ['e:false', 'c:false'], '缺省探测')
  store.dispose()
})

test('执行器状态：读到之前 executorsLoaded = false（界面据此说「正在读取」而不是「都不在线」）', async () => {
  const { api } = fakeApi()
  const store = createWorkbenchStore(api)
  assert.equal(store.getState().executorsLoaded, false)
  await store.refreshExecutors()
  assert.equal(store.getState().executorsLoaded, true)
  store.dispose()
})

test('CODE-006：终态执行的回答一直读到 in_progress——重读有上限，到限后转可重试的错误态，不无限轮询', async () => {
  let reads = 0
  const { api, roomStreams } = fakeApi({ executionAnswer: async () => { reads += 1; return { kind: 'in_progress' } as never } })
  const store = createWorkbenchStore(api, { answerRetryMs: 5, answerRetryLimit: 3 })
  store.select({ taskId: 'T', roomId: 'R' })
  roomStreams[0]?.push(emptyView({ executions: [{ execution_id: 'e1', dispatch_id: 'd', sequence: 1, observed_state: 'completed' }] }))
  await new Promise(r => setTimeout(r, 120))
  assert.equal(reads, 4, '首读 + 3 次重读')
  const a = store.getState().answers.e1
  assert.equal(a?.status, 'error')
  assert.match(a?.status === 'error' ? a.message : '', /尚未落盘/)
  store.retryAnswer('e1')
  await new Promise(r => setTimeout(r, 60))
  assert.ok(reads > 4, '手动重试重新读取')
  store.dispose()
})

test('F033-CODE-033：startTask 成功时按 openIf 决定是否跳转——弹窗已关（openIf=false）迟到的成功不选中新任务', async () => {
  const ok = { ok: true, task: { task_id: 't1' }, room: { room_id: 'r1' } }
  const { api } = fakeApi({ startTask: async () => ok } as never)
  const store = createWorkbenchStore(api)
  const input = { goal: 'g', comboRef: 'c', behavior: 'implement', idempotencyKey: 'k' } as never
  await store.startTask(input, { openIf: () => false })
  assert.equal(store.getState().selection, undefined, '弹窗已关：不跳转')
  await store.startTask(input, { openIf: () => true })
  assert.equal(store.getState().selection?.taskId, 't1', '弹窗仍开着：照常进入新任务')
  store.dispose()
  const plain = createWorkbenchStore(fakeApi({ startTask: async () => ok } as never).api)
  await plain.startTask(input)
  assert.equal(plain.getState().selection?.taskId, 't1', '不传 openIf：保持原行为（成功即进入）')
  plain.dispose()
})

test('F011：选中独立会话（没有 taskId）——不读任务、清掉上一个任务的记录；在途的旧任务读取迟到也不回填', async () => {
  let resolveTask: ((t: unknown) => void) | undefined
  const gets: string[] = []
  const { api } = fakeApi({ getTask: (id: string) => { gets.push(id); return new Promise(r => { resolveTask = r }) } } as never)
  const store = createWorkbenchStore(api)
  store.select({ taskId: 't1', roomId: 'r1' })
  assert.deepEqual(store.getState().task, { status: 'loading' })
  store.select({ roomId: 'solo1' })
  assert.equal(store.getState().task, undefined)
  resolveTask?.({ task_id: 't1' })
  await tick()
  assert.equal(store.getState().task, undefined, '迟到的旧任务读取不回填')
  assert.deepEqual(gets, ['t1'], '独立会话不读任务')
  store.dispose()
})

test('BUG-20261115004：刷新执行器状态时又要求刷新——本次结束后再补刷一次，不并进在途的那次（否则拿不到在途期间探测出的新结论）', async () => {
  let calls = 0
  let release: (() => void) | undefined
  const first = new Promise<void>(r => { release = r })
  const { api } = fakeApi({
    executors: async () => {
      calls++
      if (calls === 1) { await first; return [{ executorId: 'x', online: true }] as never }
      return [{ executorId: 'x', online: false, reason: '替身未登录' }] as never
    },
  })
  const store = createWorkbenchStore(api)
  const a = store.refreshExecutors()
  const b = store.refreshExecutors() // 打开 @ 选择器后紧接着选中成员：第一次还在途
  release?.()
  await a
  await b
  assert.equal(calls, 2, '在途期间的请求补刷了一次')
  assert.equal((store.getState().executors[0] as { online: boolean }).online, false, '状态是补刷取到的新结论')
  const c = store.refreshExecutors()
  const d = store.refreshExecutors()
  await Promise.all([c, d])
  assert.ok(calls <= 4, '连续请求不会无限补刷')
  store.dispose()
})
