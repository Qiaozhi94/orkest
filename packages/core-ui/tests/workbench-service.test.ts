/**
 * F020 T005（`IR-002`、`AC-004`）—— 浏览器端客户端服务 `orkestWorkbench`：
 * - `current`：是否显示 Orkest 工作面、正显示的任务 / Room（任务面取 `Main` 发布的实际显示的 Room——只有会话 tab、没开草稿、
 *   不在新建页时才算，F020-CODE-001；会话面取会话面发布的选中会话）；
 * - `open(target)`：选中 `orkest-workbench` 面板 → 选任务 / Room → 定位派工；任务已关闭 / 归档、会话已结束时照样打开并返回
 *   `readonly`（界面上由输入框只读条说明原因）；找不到 Room 或引用的派工 / 协调调用时返回 `not_found`，**一步导航都不做**。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { createWorkbenchService } from '../src/client/workbench-service.ts'
import type { WorkbenchServiceDeps } from '../src/client/workbench-service.ts'
import { navigationState } from '../src/client/navigation-state.ts'
import { createSurfaceState } from '../src/client/surface-state.ts'
import { createValueCell, sameViewing } from '../src/client/threads-nav.ts'
import { tasksViewingOf } from '../src/client/tasks-viewing.ts'
import type { TasksShown } from '../src/client/tasks-viewing.ts'
import type { ThreadsTarget, ThreadsViewing } from '../src/client/threads-nav.ts'
import type { Selection } from '../src/client/data/store-types.ts'

function harness(opts: {
  rows?: readonly { taskId: string; roomId: string; needsAttention: boolean; attentionDispatchId: string }[]
  panel?: string | null
  views?: Record<string, unknown>
  failRoomView?: boolean
  gates?: Record<string, Promise<void>>
  actionInbox?: () => Promise<readonly { readonly approvals?: readonly { readonly requestId: string }[]; readonly inputs?: readonly { readonly requestId: string }[] }[]>
} = {}) {
  const panel = createValueCell<{ activePanelId: string | null }>({ activePanelId: opts.panel === undefined ? 'orkest-workbench' : opts.panel })
  const surface = createSurfaceState('tasks')
  const pending = createValueCell<ThreadsTarget | undefined>(undefined)
  const viewing = createValueCell<ThreadsViewing | undefined>(undefined)
  const tasksViewing = createValueCell<ThreadsViewing | undefined>(undefined, sameViewing)
  let selection: Selection | undefined
  const storeListeners = new Set<() => void>()
  const selects: Selection[] = []
  const store = {
    getState: () => ({ selection, taskList: { status: 'ready', value: opts.rows ?? [] } }),
    subscribe: (l: () => void) => { storeListeners.add(l); return () => { storeListeners.delete(l) } },
    select: (s: Selection) => { selects.push(s); selection = s; for (const l of storeListeners) l() },
  }
  const api = {
    roomView: async (roomId: string): Promise<unknown> => {
      await opts.gates?.[roomId] // 测试可控的读取完成时刻（交错的两次 open）
      if (opts.failRoomView === true) throw new Error('roomView 调用失败')
      return opts.views?.[roomId] ?? { room: null, dispatches: [], coordinatorCalls: [] }
    },
    ...(opts.actionInbox === undefined ? {} : { actionInbox: opts.actionInbox }),
  }
  const panels: string[] = []
  const service = createWorkbenchService({
    panelInfo: { getSnapshot: panel.get, subscribe: panel.subscribe },
    selectPanel: key => { panels.push(key); panel.set({ activePanelId: key }) },
    surface,
    connection: { get: () => ({ api, store }), subscribe: () => () => {} } as unknown as WorkbenchServiceDeps['connection'],
    threadsPending: pending,
    threadsViewing: viewing,
    tasksViewing,
  })
  /** 模拟任务面 `Main` 按实际显示发布（`usePublishTasksViewing` 的同一判定）。 */
  const show = (shown: TasksShown): void => { tasksViewing.set(tasksViewingOf(shown, selection)) }
  return { service, panel, surface, pending, viewing, tasksViewing, show, store, selects, panels }
}

const ROOM_TAB: TasksShown = { tab: 'room', roomDraft: false, newTask: false }

const taskRoom = (over: Record<string, unknown> = {}) => ({
  room: { room_id: 'R1', task_id: 'T1', state: 'active' },
  dispatches: [{ dispatch_id: 'D1' }, { dispatch_id: 'D2' }],
  coordinatorCalls: [{ id: 'C1', subject_dispatch_id: 'D1' }],
  taskLifecycle: { lifecycle: 'open', goalRevision: 1 },
  ...over,
})

test('current：不在 Orkest 工作面 → 只有 active: false（不报选中项，免得被当成「正在看」）', () => {
  const h = harness({ panel: 'conversation' })
  h.store.select({ taskId: 'T1', roomId: 'R1' })
  h.show(ROOM_TAB)
  assert.deepEqual(h.service.current.getSnapshot(), { active: false })
})

test('current：任务面取 Main 发布的正显示 Room；切任务与切走面板都通知订阅方，内容不变时快照不变', () => {
  const h = harness()
  let notified = 0
  const off = h.service.current.subscribe(() => { notified += 1 })
  assert.deepEqual(h.service.current.getSnapshot(), { active: true })
  h.store.select({ taskId: 'T1', roomId: 'R1' }); h.show(ROOM_TAB)
  assert.deepEqual(h.service.current.getSnapshot(), { active: true, taskId: 'T1', roomId: 'R1' })
  assert.equal(notified, 1)
  const first = h.service.current.getSnapshot()
  h.store.select({ taskId: 'T1', roomId: 'R1', focusDispatchId: 'D1' }); h.show(ROOM_TAB)
  assert.equal(h.service.current.getSnapshot(), first, '只换聚焦派工：快照同一对象')
  assert.equal(notified, 1)
  h.store.select({ taskId: 'T2', roomId: 'R2' }); h.show(ROOM_TAB)
  assert.deepEqual(h.service.current.getSnapshot(), { active: true, taskId: 'T2', roomId: 'R2' })
  h.panel.set({ activePanelId: 'plugins' })
  assert.deepEqual(h.service.current.getSnapshot(), { active: false })
  assert.equal(notified, 3)
  off()
  h.store.select({ taskId: 'T3', roomId: 'R3' }); h.show(ROOM_TAB)
  assert.equal(notified, 3, '退订后不再通知')
})

test('current（F020-CODE-001）：任务面只报「正显示」的 Room——概览 / 验收 / 资源 tab、＋新会话草稿、新建任务页都不报 roomId（不看 Selection）', () => {
  const h = harness()
  let notified = 0
  h.service.current.subscribe(() => { notified += 1 })
  h.store.select({ taskId: 'T1', roomId: 'R1' })
  const notShown: { name: string; shown: TasksShown }[] = [
    { name: '概览 tab', shown: { ...ROOM_TAB, tab: 'overview' } },
    { name: '验收 tab', shown: { ...ROOM_TAB, tab: 'acceptance' } },
    { name: '资源 tab', shown: { ...ROOM_TAB, tab: 'resources' } },
    { name: '会话 tab 开着＋新会话草稿', shown: { ...ROOM_TAB, roomDraft: true } },
    { name: '新建任务页', shown: { ...ROOM_TAB, newTask: true } },
    { name: '新建任务页（停在概览、草稿也开着）', shown: { tab: 'overview', roomDraft: true, newTask: true } },
  ]
  for (const { name, shown } of notShown) {
    h.show(shown)
    assert.deepEqual(h.service.current.getSnapshot(), { active: true }, `${name}：选中项还在，但主区没有显示该 Room`)
  }
  assert.equal(notified, 0, '一直没有正显示的 Room：快照不变')
  h.show(ROOM_TAB)
  assert.deepEqual(h.service.current.getSnapshot(), { active: true, taskId: 'T1', roomId: 'R1' }, '会话 tab、无草稿、非新建页：才算正显示')
  h.show({ ...ROOM_TAB, tab: 'overview' })
  assert.deepEqual(h.service.current.getSnapshot(), { active: true }, '切回概览：立刻撤回')
  assert.equal(notified, 2)
  h.tasksViewing.set(undefined); h.store.select({ taskId: 'T2', roomId: 'R2' })
  assert.deepEqual(h.service.current.getSnapshot(), { active: true }, '只改选中项、Main 没发布（未挂载）：不报')
})

test('current：会话面取会话面发布的选中会话（不看工作台 store）；独立会话没有 taskId', () => {
  const h = harness()
  h.store.select({ taskId: 'T1', roomId: 'R1' }); h.show(ROOM_TAB)
  let notified = 0
  h.service.current.subscribe(() => { notified += 1 })
  h.surface.set('threads')
  assert.deepEqual(h.service.current.getSnapshot(), { active: true }, '会话面还没选中 Orkest 会话（如原生会话）')
  h.viewing.set({ roomId: 'R9' })
  assert.deepEqual(h.service.current.getSnapshot(), { active: true, roomId: 'R9' })
  h.viewing.set({ roomId: 'R5', taskId: 'T5' })
  assert.deepEqual(h.service.current.getSnapshot(), { active: true, taskId: 'T5', roomId: 'R5' })
  h.surface.set('tasks')
  assert.deepEqual(h.service.current.getSnapshot(), { active: true, taskId: 'T1', roomId: 'R1' })
  assert.equal(notified, 4)
})

test('按任务待办打开只定位当前会话，不创建旧通知提示或误选其他会话', async () => {
  const rows = [{ taskId: 'T1', roomId: 'R1', needsAttention: true, attentionDispatchId: 'D2' }]
  const h = harness({ rows, views: { R1: taskRoom(), R2: taskRoom({ room: { room_id: 'R2', task_id: 'T1', state: 'active' } }) } })
  assert.equal(await h.service.open({ roomId: 'R1', focusTaskAttention: true }), 'opened')
  assert.deepEqual(h.selects, [{ taskId: 'T1', roomId: 'R1', focusDispatchId: 'D2', openRoom: true }])
  assert.equal(navigationState.get().focusNotice, undefined)
  assert.equal(await h.service.open({ roomId: 'R2', focusTaskAttention: true }), 'not_found')
  assert.equal(h.selects.length, 1)
  rows[0]!.needsAttention = false
  await h.service.open({ roomId: 'R1', focusTaskAttention: true })
  assert.deepEqual(h.selects.at(-1), { taskId: 'T1', roomId: 'R1', openRoom: true })
})

test('open：任务里的会话 → 选中工作面、切到任务面、选中任务与会话并定位派工，返回 opened', async () => {
  const h = harness({ panel: 'conversation', views: { R1: taskRoom() } })
  h.surface.set('threads')
  const out = await h.service.open({ roomId: 'R1', taskId: 'T1', ref: { kind: 'dispatch', id: 'D2' } })
  assert.equal(out, 'opened')
  assert.deepEqual(h.panels, ['orkest-workbench'])
  assert.equal(h.surface.get(), 'tasks')
  assert.deepEqual(h.selects, [{ taskId: 'T1', roomId: 'R1', focusDispatchId: 'D2', openRoom: true }])
  assert.deepEqual(h.service.current.getSnapshot(), { active: true }, '只改了选中项：Main 还没显示它')
  h.show(ROOM_TAB)
  assert.deepEqual(h.service.current.getSnapshot(), { active: true, taskId: 'T1', roomId: 'R1' })
})

test('open：任务归属以 Room 记录为准（独立会话转成任务后，旧通知带的 taskId 缺省或过时）', async () => {
  const h = harness({ views: { R1: taskRoom() } })
  assert.equal(await h.service.open({ roomId: 'R1' }), 'opened')
  assert.equal(await h.service.open({ roomId: 'R1', taskId: 'T-old' }), 'opened')
  assert.deepEqual(h.selects.map(s => s.taskId), ['T1', 'T1'])
})

test('open：任务已关闭 / 已归档 → 照样打开并定位，返回 readonly（输入框只读条说明原因）', async () => {
  for (const lifecycle of ['closed', 'archived'] as const) {
    const h = harness({ views: { R1: taskRoom({ taskLifecycle: { lifecycle, goalRevision: 1 } }) } })
    const out = await h.service.open({ roomId: 'R1', taskId: 'T1', ref: { kind: 'dispatch', id: 'D1' } })
    assert.equal(out, 'readonly', lifecycle)
    assert.deepEqual(h.panels, ['orkest-workbench'])
    assert.deepEqual(h.selects, [{ taskId: 'T1', roomId: 'R1', focusDispatchId: 'D1', openRoom: true }])
  }
})

test('open：独立会话 → 切到会话面并交给会话面选中（带定位派工）；已结束的返回 readonly', async () => {
  const solo = { room: { room_id: 'S1', state: 'active' }, dispatches: [{ dispatch_id: 'D7' }], coordinatorCalls: [] }
  const h = harness({ views: { S1: solo, S2: { ...solo, room: { room_id: 'S2', state: 'ended' } } } })
  assert.equal(await h.service.open({ roomId: 'S1', ref: { kind: 'dispatch', id: 'D7' } }), 'opened')
  assert.equal(h.surface.get(), 'threads')
  assert.deepEqual(h.pending.get(), { roomId: 'S1', focusDispatchId: 'D7' })
  assert.deepEqual(h.selects, [], '不在工作台 store 上选中（会话面有自己的 store）')
  assert.equal(await h.service.open({ roomId: 'S2' }), 'readonly')
  assert.deepEqual(h.pending.get(), { roomId: 'S2' })
})

test('open：找不到 Room / 派工 / 协调调用，或读不出 → not_found，不选面板、不切面、不改选中', async () => {
  const cases: { name: string; h: ReturnType<typeof harness>; target: Parameters<ReturnType<typeof harness>['service']['open']>[0] }[] = [
    { name: 'Room 不存在', h: harness({ panel: 'plugins' }), target: { roomId: 'R404' } },
    { name: '派工不在该 Room', h: harness({ panel: 'plugins', views: { R1: taskRoom() } }), target: { roomId: 'R1', ref: { kind: 'dispatch', id: 'D404' } } },
    { name: '协调调用不在该 Room', h: harness({ panel: 'plugins', views: { R1: taskRoom() } }), target: { roomId: 'R1', ref: { kind: 'coordinator_call', id: 'C404' } } },
    { name: '读取失败', h: harness({ panel: 'plugins', failRoomView: true }), target: { roomId: 'R1' } },
  ]
  for (const { name, h, target } of cases) {
    h.surface.set('threads')
    h.store.select({ taskId: 'T0', roomId: 'R0' })
    h.selects.length = 0
    assert.equal(await h.service.open(target), 'not_found', name)
    assert.deepEqual(h.panels, [], name)
    assert.equal(h.surface.get(), 'threads', name)
    assert.deepEqual(h.selects, [], name)
    assert.equal(h.pending.get(), undefined, name)
  }
})

test('open：协调调用目标 → 打开该 Room 不带聚焦派工（协调提醒行排在时间线末尾，时间线落到底部），返回 opened', async () => {
  const h = harness({ views: { R1: taskRoom() } })
  h.store.select({ taskId: 'T1', roomId: 'R1', focusDispatchId: 'D1' })
  h.selects.length = 0
  assert.equal(await h.service.open({ roomId: 'R1', taskId: 'T1', ref: { kind: 'coordinator_call', id: 'C1' } }), 'opened')
  assert.deepEqual(h.selects, [{ taskId: 'T1', roomId: 'R1', openRoom: true }], '清掉先前的聚焦派工，时间线滚到底部')
})

/** 一个由测试放行的闸。 */
function gate(): { readonly wait: Promise<void>; readonly open: () => void } {
  let open = (): void => {}
  const wait = new Promise<void>(resolve => { open = resolve })
  return { wait, open }
}

test('open（F020-CODE-007）：两次 open 交错完成——只有后发起的那次导航；先发起的晚到不改落点，返回值照实（目标在就不报 not_found）', async () => {
  const solo = { room: { room_id: 'S1', state: 'active' }, dispatches: [], coordinatorCalls: [] }
  const views = { R1: taskRoom(), R2: taskRoom({ room: { room_id: 'R2', task_id: 'T2', state: 'active' } }), S1: solo }
  {
    const slow = gate()
    const h = harness({ panel: 'conversation', views, gates: { R1: slow.wait } })
    const first = h.service.open({ roomId: 'R1', ref: { kind: 'dispatch', id: 'D1' } })
    const second = h.service.open({ roomId: 'R2' })
    assert.equal(await second, 'opened')
    slow.open()
    assert.equal(await first, 'opened', '目标存在：照实返回')
    assert.deepEqual(h.selects, [{ taskId: 'T2', roomId: 'R2', openRoom: true }], '先发起的晚到：不再选中 R1')
    assert.deepEqual(h.panels, ['orkest-workbench'])
  }
  {
    // 后发起的是独立会话：先发起的任务会话晚到，不得把工作面切回任务面。
    const slow = gate()
    const h = harness({ panel: 'conversation', views: { ...views, R1: taskRoom({ taskLifecycle: { lifecycle: 'closed', goalRevision: 1 } }) }, gates: { R1: slow.wait } })
    const first = h.service.open({ roomId: 'R1' })
    assert.equal(await h.service.open({ roomId: 'S1' }), 'opened')
    slow.open()
    assert.equal(await first, 'readonly', '已关闭任务的会话：照实报 readonly')
    assert.equal(h.surface.get(), 'threads')
    assert.deepEqual(h.pending.get(), { roomId: 'S1' })
    assert.deepEqual(h.selects, [])
  }
  {
    // 先发起的先完成：两次都照常导航（世代只拦「已有更新的 open」）。
    const h = harness({ views })
    assert.equal(await h.service.open({ roomId: 'R1' }), 'opened')
    assert.equal(await h.service.open({ roomId: 'R2' }), 'opened')
    assert.deepEqual(h.selects.map(s => s.roomId), ['R1', 'R2'])
  }
})

test('open（F056-CODE-017）：actionInbox 慢响应晚到时绝不覆盖更新的 open 导航、焦点与返回栈', async () => {
  navigationState.reset()
  const inboxGate = gate()
  const views = {
    R1: taskRoom({ room: { room_id: 'R1', task_id: 'T1', state: 'active' } }),
    R2: taskRoom({ room: { room_id: 'R2', task_id: 'T2', state: 'active' } }),
  }
  const h = harness({
    views,
    actionInbox: async () => {
      await inboxGate.wait
      return [{ approvals: [{ requestId: 'req_A' }] }]
    },
  })
  // 1. 先发起带 requestId 的 A（roomView 立即返回，挂起在 actionInbox）
  const first = h.service.open({ roomId: 'R1', requestId: 'req_A' })
  await Promise.resolve()
  await Promise.resolve()
  // 2. 用户转而打开 B（不带 requestId，立即完成）
  assert.equal(await h.service.open({ roomId: 'R2' }), 'opened')
  assert.deepEqual(h.selects, [{ taskId: 'T2', roomId: 'R2', openRoom: true }])
  // 3. 释放 A 的迟到 actionInbox：不得修改焦点、不得压栈、不得选回 R1
  inboxGate.open()
  assert.equal(await first, 'opened')
  assert.deepEqual(h.selects, [{ taskId: 'T2', roomId: 'R2', openRoom: true }], '迟到的 actionInbox 不得把选中项改回 R1')
  assert.equal(navigationState.get().focusRequestId, undefined, '迟到的 actionInbox 不得写入旧请求的焦点')
  assert.equal(navigationState.get().returnStack.length, 0)
  navigationState.reset()
})

test('接线（F020-CODE-008）：open 打开任务里的会话（选中带 openRoom）时，Main 切到会话 tab 并收起「＋ 新会话」草稿与新建任务页', () => {
  const main = readFileSync(new URL('../src/client/workbench.tsx', import.meta.url), 'utf8')
  const effect = /useEffect\(\(\) => \{ if \(state\.selection\?\.openRoom === true\) \{ ([^}]*) \} \}, \[state\.selection\]\)/u.exec(main)
  assert.ok(effect !== null, '按选中项（每次 open 都是新对象）触发，不只在换任务时')
  for (const call of ["setTab('room')", 'setRoomDraft(false)', 'setNewTask(false)']) assert.ok(effect[1]?.includes(call), `openRoom 分支要 ${call}`)
  // 收起之后主区就是该 Room：正显示（F020-CODE-001 的判定随之报出它）。
  assert.deepEqual(tasksViewingOf(ROOM_TAB, { taskId: 'T1', roomId: 'R1', focusDispatchId: 'D1', openRoom: true }), { taskId: 'T1', roomId: 'R1' })
})

test('接线：客户端装配登记 orkestWorkbench；会话面发布选中会话、消费跨面选中并把定位派工交给会话 store', () => {
  const read = (rel: string) => readFileSync(new URL(`../src/client/${rel}`, import.meta.url), 'utf8')
  const index = read('index.ts')
  assert.match(index, /reflect\.provide\('orkestWorkbench', /u)
  assert.match(index, /createWorkbenchService\(/u)
  assert.match(index, /threadsViewing, tasksViewing/u, '任务面读 Main 发布的正显示 Room（F020-CODE-001）')
  assert.match(read('workbench.tsx'), /usePublishTasksViewing\(\{ tab, roomDraft, newTask \}, selected\)/u, 'Main 按 tab / 草稿 / 新建页发布')
  assert.match(read('views/search-host.ts'), /threadsPending/u, '搜索与 open 共用同一个跨面选中通道')
  const surface = read('views/threads/threads-surface.tsx')
  assert.match(surface, /threadsViewing\.set\(/u)
  assert.match(surface, /focusDispatchId=/u)
  assert.match(read('views/threads/orkest-room-pane.tsx'), /store\.select\(\{ roomId: row\.roomId, [^\n]*focusDispatchId/u)
})
