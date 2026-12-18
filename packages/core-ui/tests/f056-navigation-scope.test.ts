/**
 * F056-CODE-012 / 013 / 014 / 019 / 020 / 026 回归测试：跨项目独立会话归属、临时访问、请求级聚焦、切范围隔离与主导航状态。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { createSurfaceState } from '../src/client/surface-state.ts'
import { createValueCell } from '../src/client/threads-nav.ts'
import type { ThreadsTarget, ThreadsViewing } from '../src/client/threads-nav.ts'
import { createNavigationStore, hasPendingPrimaryNav, matchesFocusRequest, navigationState, shouldExitDetailOnScopeChange } from '../src/client/navigation-state.ts'
import { navigationOf } from '../src/client/views/task/plugin-view-model.ts'
import { DEFAULT_LAYOUT_PREF, resolveLayout, selectLayoutMode } from '../src/client/views/layout-mode.ts'
import { searchAll } from '../src/client/views/command-search-model.ts'
import { createWorkbenchService } from '../src/client/workbench-service.ts'
import type { WorkbenchServiceDeps } from '../src/client/workbench-service.ts'
import { abortableStream, inboxRequestRowsOf, outOfScopeRequestsOf, pendingCountsOf, resolveThreadSelectedRoom, startActionInboxWatch } from '../src/client/views/out-of-scope-model.ts'

test('F056：任务角标逐项统计当前可答请求，重复推送和独立会话不重复计数', () => {
  const a = { executionId: 'ex1', requestId: 'r1' }
  const b = { executionId: 'ex1', requestId: 'r2' }
  const counts = pendingCountsOf([
    { taskId: 'a', roomId: 'room1', approvals: [a, b, a] },
    { roomId: 'room1', approvals: [a], inputs: [a, { ...b, answerable: false }] },
    { taskId: 'b', roomId: 'room2', inputs: [b] },
    { roomId: 'solo', approvals: [b] },
  ] as never, [{ taskId: 'a', roomId: 'room1' }] as never)
  assert.deepEqual([...counts], [['a', 3], ['b', 1]])
})

test('F056：概览展开同一派工的审批和可作答提问，保留各自的请求身份', () => {
  const common = { executionId: 'ex1', dispatchId: 'd1' }
  const entry = { roomId: 'room1', taskId: 'a', ref: { kind: 'dispatch', id: 'd1' }, at: '2026-12-17T00:00:00Z' }
  const rows = inboxRequestRowsOf([
    { ...entry, summary: '待审批', approvals: [{ ...common, requestId: 'r1' }, { ...common, requestId: 'r2' }] },
    { ...entry, summary: '待审批', approvals: [{ ...common, requestId: 'r1', subject: { tool: 'Bash', command: 'ls' } }] },
    { ...entry, summary: '待提问', inputs: [{ ...common, requestId: 'r1' }, { ...common, requestId: 'r2', answerable: false }] },
  ] as never)
  assert.deepEqual(rows.map(({ request, text, question }) => [request.kind, request.requestId, text, question]), [
    ['approval', 'r1', 'ls', false],
    ['approval', 'r2', '待审批（第 2 项）', false],
    ['input', 'r1', '待提问', true],
  ])
  assert.ok(rows.every(row => row.dispatchId === 'd1' && row.roomId === 'room1'))
})

test('F056-CODE-012：直属项目 A 的独立会话在范围 A 下不计为范围外待答，在未归属/项目 B 范围下计入；临时访问能解析范围外独立会话', async () => {
  const entries = [
    {
      roomId: 'rm_solo_A',
      approvals: [
        { executionId: 'ex_1', requestId: 'req_1' },
        { executionId: 'ex_1', requestId: 'req_2' },
      ],
      inputs: [],
    },
    {
      roomId: 'rm_solo_unowned',
      approvals: [{ executionId: 'ex_2', requestId: 'req_3' }],
      inputs: [],
    },
  ] as never
  const rooms = [
    { roomId: 'rm_solo_A', title: 'A 的独立会话', projectId: 'prj_A', projectTitle: '项目 A' },
    { roomId: 'rm_solo_unowned', title: '无项目独立会话' },
  ] as never

  // 选项目 A：A 的独立会话属于 A（不计为范围外），仅无项目独立会话计 1 条
  const inA = outOfScopeRequestsOf(entries, [], 'prj_A', rooms)
  assert.equal(inA.length, 1)
  assert.equal(inA[0]?.roomId, 'rm_solo_unowned')

  // 选未归属：A 的独立会话属于范围外（计 2 条）
  const inUnowned = outOfScopeRequestsOf(entries, [], 'unowned', rooms)
  assert.equal(inUnowned.length, 2)
  assert.equal(inUnowned[0]?.projectId, 'prj_A')
  assert.equal(inUnowned[0]?.projectTitle, '项目 A')

  // 选项目 B：三条均在范围外
  const inB = outOfScopeRequestsOf(entries, [], 'prj_B', rooms)
  assert.equal(inB.length, 3)

  // resolveThreadSelectedRoom：非临时访问时被范围过滤掉，建立临时访问后从 rawRooms 正常解析，不再空页
  assert.equal(resolveThreadSelectedRoom(rooms, [], 'rm_solo_A', 'solo', undefined), undefined)
  assert.equal(resolveThreadSelectedRoom(rooms, [], 'rm_solo_A', 'solo', 'rm_solo_A')?.roomId, 'rm_solo_A')

  // workbench-service.open 对范围外独立会话建立临时访问上下文并压入返回栈
  navigationState.reset()
  navigationState.setScope('unowned')
  const surface = createSurfaceState('tasks')
  const pending = createValueCell<ThreadsTarget | undefined>(undefined)
  const panel = createValueCell<{ activePanelId: string | null }>({ activePanelId: 'orkest-workbench' })
  const service = createWorkbenchService({
    panelInfo: { getSnapshot: panel.get, subscribe: panel.subscribe },
    selectPanel: key => { panel.set({ activePanelId: key }) },
    surface,
    connection: {
      get: () => ({
        api: {
          roomView: async () => ({
            room: { room_id: 'rm_solo_A', project_id: 'prj_A', state: 'active' },
            workspace: { kind: 'project', projectId: 'prj_A', projectTitle: '项目 A', path: '/tmp/a' },
            dispatches: [],
            coordinatorCalls: [],
          }),
          actionInbox: async () => [{ approvals: [{ executionId: 'ex_1', requestId: 'req_1' }] }],
        },
        store: { select: () => undefined, getState: () => ({ taskList: { status: 'ready', value: [] } }) },
      }),
    } as unknown as WorkbenchServiceDeps['connection'],
    threadsPending: pending,
    threadsViewing: createValueCell<ThreadsViewing | undefined>(undefined),
    tasksViewing: createValueCell<ThreadsViewing | undefined>(undefined),
  })
  assert.equal(await service.open({ roomId: 'rm_solo_A', requestId: 'req_1' }), 'opened')
  assert.equal(surface.get(), 'threads')
  assert.equal(pending.get()?.roomId, 'rm_solo_A')
  assert.equal(navigationState.get().tempVisit?.targetRoomId, 'rm_solo_A')
  assert.equal(navigationState.get().tempVisit?.projectId, 'prj_A')
  assert.equal(navigationState.get().returnStack.length, 1)
  navigationState.reset()
})

test('F056-CODE-013：同号请求按 (roomId, kind, executionId, requestId) 精确聚焦，不误选中另一成员或另一类型；已处理与旧派工通知给明确提示', async () => {
  const focusA = { roomId: 'rm_1', kind: 'approval' as const, executionId: 'ex_A', requestId: 'fake-1' }
  assert.equal(matchesFocusRequest(focusA, { roomId: 'rm_1', kind: 'approval', executionId: 'ex_A', requestId: 'fake-1' }), true)
  assert.equal(matchesFocusRequest(focusA, { roomId: 'rm_1', kind: 'approval', executionId: 'ex_B', requestId: 'fake-1' }), false, '另一成员同号请求不得被聚焦')
  assert.equal(matchesFocusRequest(focusA, { roomId: 'rm_1', kind: 'input', executionId: 'ex_A', requestId: 'fake-1' }), false, '跨类型同号请求不得被聚焦')
  assert.equal(matchesFocusRequest(focusA, { roomId: 'rm_2', kind: 'approval', executionId: 'ex_A', requestId: 'fake-1' }), false, '跨 Room 同号请求不得被聚焦')

  navigationState.reset()
  const surface = createSurfaceState('tasks')
  const panel = createValueCell<{ activePanelId: string | null }>({ activePanelId: 'orkest-workbench' })
  const inboxRows = [
    { roomId: 'rm_1', approvals: [{ executionId: 'ex_B', requestId: 'fake-1' }], inputs: [{ executionId: 'ex_A', requestId: 'fake-1' }] },
  ]
  const service = createWorkbenchService({
    panelInfo: { getSnapshot: panel.get, subscribe: panel.subscribe },
    selectPanel: key => { panel.set({ activePanelId: key }) },
    surface,
    connection: {
      get: () => ({
        api: {
          roomView: async () => ({
            room: { room_id: 'rm_1', task_id: 'tsk_1', state: 'active' },
            dispatches: [{ dispatch_id: 'dsp_1' }],
            coordinatorCalls: [],
          }),
          actionInbox: async () => inboxRows,
        },
        store: { select: () => undefined, getState: () => ({ taskList: { status: 'ready', value: [] } }) },
      }),
    } as unknown as WorkbenchServiceDeps['connection'],
    threadsPending: createValueCell<ThreadsTarget | undefined>(undefined),
    threadsViewing: createValueCell<ThreadsViewing | undefined>(undefined),
    tasksViewing: createValueCell<ThreadsViewing | undefined>(undefined),
  })

  await service.open({ roomId: 'rm_1', requestId: 'fake-1', executionId: 'ex_A', requestKind: 'approval' })
  assert.equal(navigationState.get().focusRequest, undefined)
  assert.equal(navigationState.get().focusNotice?.kind, 'settled')

  await service.open({ roomId: 'rm_1', requestId: 'fake-1', executionId: 'ex_A', requestKind: 'input' })
  assert.deepEqual(navigationState.get().focusRequest, { roomId: 'rm_1', kind: 'input', executionId: 'ex_A', requestId: 'fake-1' })
  assert.equal(navigationState.get().focusNotice, undefined)

  await service.open({ roomId: 'rm_1', ref: { kind: 'dispatch', id: 'dsp_1' } })
  assert.equal(navigationState.get().focusRequest, undefined)
  assert.equal(navigationState.get().focusNotice?.kind, 'legacy_dispatch')
  navigationState.reset()
})

test('F056-CODE-014：切换项目范围后非临时访问的异项目详情必须退出，显式临时访问允许继续查看，手动切范围清除旧临时访问', () => {
  // B 的任务在切到项目 A 范围且无临时访问 → 必须退出详情
  assert.equal(shouldExitDetailOnScopeChange({
    scope: 'prj_A',
    selectedRoomId: 'rm_B',
    selectedProjectId: 'prj_B',
    tempVisitRoomId: undefined,
  }), true)

  // 同属项目 A → 保持打开
  assert.equal(shouldExitDetailOnScopeChange({
    scope: 'prj_A',
    selectedRoomId: 'rm_A',
    selectedProjectId: 'prj_A',
    tempVisitRoomId: undefined,
  }), false)

  // 通过通知/范围外待答主动建立临时访问 rm_B → 允许在范围 A 下临时查看 rm_B
  assert.equal(shouldExitDetailOnScopeChange({
    scope: 'prj_A',
    selectedRoomId: 'rm_B',
    selectedProjectId: 'prj_B',
    tempVisitRoomId: 'rm_B',
  }), false)

  // 手动切换范围清除先前的 tempVisit
  const nav = createNavigationStore({ getItem: () => null, setItem: () => undefined, removeItem: () => undefined })
  nav.setScope('prj_A')
  nav.pushReturn({ surface: 'tasks', scope: 'prj_A' }, { projectId: 'prj_B', projectTitle: 'B', targetRoomId: 'rm_B' })
  assert.equal(nav.get().tempVisit?.targetRoomId, 'rm_B')
  nav.setScope('prj_C')
  assert.equal(nav.get().tempVisit, undefined)
})

test('F056-CODE-019：主导航点击意图跨组件重挂载持久消费；专注模式下返回新建页不隐藏列表/抽屉入口', () => {
  const nav = createNavigationStore({ getItem: () => null, setItem: () => undefined, removeItem: () => undefined })
  // 初始刷新无未消费主导航点击（保留原有刷新记住选中行为）
  assert.equal(hasPendingPrimaryNav(nav.get(), 'threads'), false)
  assert.equal(hasPendingPrimaryNav(nav.get(), 'tasks'), false)

  // 点击竖栏「会话」→ 即使 ThreadsSurface 卸载后才挂载，仍看到未消费意图且仅消费一次
  nav.switchPrimarySurface('threads')
  assert.equal(hasPendingPrimaryNav(nav.get(), 'threads'), true)
  assert.equal(nav.consumePrimaryNav('tasks'), false, '不匹配的工作面不得误消费')
  assert.equal(nav.consumePrimaryNav('threads'), true)
  assert.equal(hasPendingPrimaryNav(nav.get(), 'threads'), false)
  assert.equal(nav.consumePrimaryNav('threads'), false)

  // 再切回「任务」→ Main 二次挂载同样消费并落回新建任务页
  nav.switchPrimarySurface('tasks')
  assert.equal(hasPendingPrimaryNav(nav.get(), 'tasks'), true)
  assert.equal(nav.consumePrimaryNav('tasks'), true)

  // 专注模式下：在详情内隐藏列表；返回新建页（inDetail = false）恢复列表（宽屏）或列表抽屉（窄屏）
  const focused = selectLayoutMode(DEFAULT_LAYOUT_PREF, 'focus')
  assert.equal(resolveLayout(focused, 1280, true, true).showListInline, false)
  assert.equal(resolveLayout(focused, 1280, true, false).showListInline, true)
  assert.equal(resolveLayout(focused, 500, true, false).listAsDrawer, true)
})

test('F056-CODE-020：返回栈保留页签/归档/滚动位置/搜索查询，从验证页经通知跳转不误判为新建；搜索结果保留项目身份', async () => {
  // 1. 搜索结果携带 projectId 与 projectTitle，同名任务可区分所属项目
  const hits = searchAll({
    tasks: [
      { taskId: 't_a', title: '同名任务', goal: 'g', lifecycle: 'open', lastActivityAt: '2026-12-16T00:00:00Z', projectId: 'prj_A', projectTitle: '项目 A' },
      { taskId: 't_b', title: '同名任务', goal: 'g', lifecycle: 'open', lastActivityAt: '2026-12-16T00:01:00Z', projectId: 'prj_B', projectTitle: '项目 B' },
    ],
    rooms: [],
    native: [],
    query: '同名任务',
  })
  assert.equal(hits.length, 2)
  assert.deepEqual(hits.map(h => h.projectId), ['prj_B', 'prj_A'])
  assert.deepEqual(hits.map(h => h.projectTitle), ['项目 B', '项目 A'])

  // 2. 在任务 A 的「验证」页签时（tasksViewing=undefined，因为不在会话页签），经通知进入 B 必须记录 tab='acceptance' 且 wasNewEntry=false
  navigationState.reset()
  navigationState.setScope('prj_A')
  navigationState.setTaskContext({ newTask: false, tab: 'acceptance', taskId: 'tsk_A', roomId: 'rm_A', archived: true, scrollTop: 180 })
  const surface = createSurfaceState('tasks')
  const panel = createValueCell<{ activePanelId: string | null }>({ activePanelId: 'orkest-workbench' })
  const service = createWorkbenchService({
    panelInfo: { getSnapshot: panel.get, subscribe: panel.subscribe },
    selectPanel: key => { panel.set({ activePanelId: key }) },
    surface,
    connection: {
      get: () => ({
        api: {
          roomView: async () => ({
            room: { room_id: 'rm_B', task_id: 'tsk_B', state: 'active' },
            dispatches: [],
            coordinatorCalls: [],
          }),
          actionInbox: async () => [{ roomId: 'rm_B', approvals: [{ executionId: 'ex_1', requestId: 'req_B' }] }],
        },
        store: {
          select: () => undefined,
          getState: () => ({
            taskList: { status: 'ready', value: [{ taskId: 'tsk_B', projectId: 'prj_B', projectTitle: '项目 B' }] },
            selection: { taskId: 'tsk_A', roomId: 'rm_A' },
          }),
        },
      }),
    } as unknown as WorkbenchServiceDeps['connection'],
    threadsPending: createValueCell<ThreadsTarget | undefined>(undefined),
    threadsViewing: createValueCell<ThreadsViewing | undefined>(undefined),
    tasksViewing: createValueCell<ThreadsViewing | undefined>(undefined),
  })
  await service.open({ roomId: 'rm_B', requestId: 'req_B' })
  const backEntry = navigationState.popReturn()
  assert.equal(backEntry?.wasNewEntry, false, '在验证页签时经通知进入 B，返回栈绝不能误判为新建页')
  assert.equal(backEntry?.tab, 'acceptance')
  assert.equal(backEntry?.archived, true)
  assert.equal(backEntry?.scrollTop, 180)
  assert.equal(backEntry?.taskId, 'tsk_A')

  // Round 2 复核：rail-pane.tsx 必须实际渲染 data-rail-body 滚动节点；跨面返回（threads → tasks）必须暂存并消费页签、归档、查询与滚动位置
  const railSrc = readFileSync(new URL('../src/client/views/rail/rail-pane.tsx', import.meta.url), 'utf8')
  assert.match(railSrc, /data-rail-body=""/u, 'RailPane 真实滚动容器必须带 data-rail-body 属性，与返回栈读写选择器一致')

  const nav = createNavigationStore()
  nav.pushReturn({
    surface: 'tasks',
    scope: 'prj_A',
    taskId: 'tsk_A',
    roomId: 'rm_A',
    tab: 'acceptance',
    archived: true,
    scrollTop: 420,
    searchQuery: '跨项目',
    searchExpandAll: true,
  })
  const popped = nav.popReturn()
  assert.ok(popped !== undefined)
  nav.requestReopenSearch(popped.searchQuery!, popped.searchExpandAll === true)
  nav.setPendingReturnRestore(popped)
  assert.equal(nav.get().reopenSearch?.query, '跨项目')
  assert.equal(nav.get().reopenSearch?.expandAll, true)
  // 目标面为 threads 时不误消费，目标面为 tasks 时一次性消费完整来源状态
  assert.equal(nav.consumePendingReturnRestore('threads'), undefined)
  const restored = nav.consumePendingReturnRestore('tasks')
  assert.equal(restored?.tab, 'acceptance')
  assert.equal(restored?.archived, true)
  assert.equal(restored?.scrollTop, 420)
  assert.equal(restored?.taskId, 'tsk_A')
  assert.equal(nav.consumePendingReturnRestore('tasks'), undefined, 'pendingReturnRestore 消费后清空')

  // F056-CODE-025：从资源页历史版本 v1 跳转源派工时，navigationOf 携带 returnFocus，返回栈恢复 resources 页签与 v1 outputRefId 展开焦点
  const navPlan = navigationOf({ kind: 'room', dispatchId: 'dsp_v1', executionId: 'ex_v1', returnFocus: { kind: 'output', outputRefId: 'out_v1' } })
  assert.ok(navPlan !== undefined && 'trajectory' in navPlan)
  assert.deepEqual(navPlan.trajectory.returnFocus, { kind: 'output', outputRefId: 'out_v1' })
  nav.pushReturn({
    surface: 'tasks',
    scope: 'prj_A',
    taskId: 'tsk_A',
    roomId: 'rm_A',
    tab: 'resources',
    pluginFocus: { tab: 'resources', focus: { kind: 'output', outputRefId: 'out_v1' } },
  })
  const backRes = nav.popReturn()
  assert.equal(backRes?.tab, 'resources')
  assert.deepEqual(backRes?.pluginFocus, { tab: 'resources', focus: { kind: 'output', outputRefId: 'out_v1' } })
  navigationState.reset()
})

test('F056-CODE-026：待答流断开后标 stale 并自动退避重连恢复，中止时立即取消底层迭代器（零泄漏）', async () => {
  // 1. abortableStream 在 signal abort 时立即调用底层迭代器的 return()
  let returned = 0
  const neverEnding: AsyncIterable<number> = {
    [Symbol.asyncIterator]() {
      return {
        next: () => new Promise<IteratorResult<number>>(() => {}),
        return: async () => { returned += 1; return { value: undefined as never, done: true } },
      }
    },
  }
  const ac = new AbortController()
  const wrapped = abortableStream(neverEnding, ac.signal)
  const iter = wrapped[Symbol.asyncIterator]()
  const pendingNext = iter.next()
  ac.abort()
  const res = await pendingNext
  assert.equal(res.done, true)
  assert.equal(returned, 1, 'abort 必须立刻关闭底层迭代器')

  // 2. startActionInboxWatch 在流断连后标 stale、重连后收到新请求并恢复 live，dispose 立刻取消订阅
  let watchCalls = 0
  let activeSubs = 0
  const statuses: string[] = []
  const snapshots: number[] = []
  let resolveSecondData!: () => void
  const secondDataSeen = new Promise<void>(r => { resolveSecondData = r })

  const api = {
    actionInbox: async () => (watchCalls === 0 ? [{ roomId: 'rm_1', approvals: [{ executionId: 'e1', requestId: 'r1' }] }] : [{ roomId: 'rm_1', approvals: [{ executionId: 'e1', requestId: 'r1' }, { executionId: 'e1', requestId: 'r2' }] }]) as never,
    watchActionInbox: () => {
      const idx = ++watchCalls
      activeSubs += 1
      return {
        [Symbol.asyncIterator]() {
          let yielded = false
          return {
            async next() {
              if (idx === 1) {
                if (!yielded) { yielded = true; throw new Error('stream_dropped') }
                return { value: undefined as never, done: true }
              }
              if (!yielded) {
                yielded = true
                return { value: [{ roomId: 'rm_1', approvals: [{ executionId: 'e1', requestId: 'r1' }, { executionId: 'e1', requestId: 'r2' }] }] as never, done: false }
              }
              return new Promise(() => {})
            },
            async return() { activeSubs -= 1; return { value: undefined as never, done: true } },
          }
        },
      }
    },
  }
  const dispose = startActionInboxWatch(api as never, {
    onData: entries => {
      const count = entries.reduce((acc, e) => acc + (e.approvals?.length ?? 0), 0)
      snapshots.push(count)
      if (count === 2) resolveSecondData()
    },
    onStatus: s => { statuses.push(s) },
  }, { initialDelayMs: 15, maxDelayMs: 50 })

  await secondDataSeen
  assert.ok(statuses.includes('stale'), '流断开后必须发出 stale 状态提示')
  assert.equal(statuses[statuses.length - 1], 'live', '重连成功后必须恢复 live')
  assert.ok(snapshots.includes(2), '重连后必须收到断连期间新增的请求')
  dispose()
  await new Promise(r => setTimeout(r, 20))
  assert.equal(activeSubs, 0, 'dispose 后活跃底层订阅数必须归零')
})
