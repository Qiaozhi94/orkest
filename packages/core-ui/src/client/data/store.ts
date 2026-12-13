/**
 * 工作面的客户端状态：任务列表与当前 Room 由 Core 的两路 stream 推送驱动，界面经
 * `useSyncExternalStore` 订阅。不持有任何 canonical 真相——一切以推送来的投影为准，
 * 唯一的本地补充是**乐观的 `pending_start` 行**（产品层首响，NFR-001）：`send` 受理后立刻显示，
 * 推送追上后以推送为准。
 *
 * 在飞执行的实时事件（文本增量、工具事件、审批请求）只在内存里累积，用于过程呈现与审批卡；
 * 终态执行的完整回答按需从 `executionAnswer` 读（正文不进 Core storage）。
 * @module @qiaozhi/orkest-core-ui/client/data/store
 */
import type { ExecutionAnswer, ExecutionStreamItem, RoomView } from '@qiaozhi/orkest-core-service/types'

import type { CoreApi } from './api.ts'
import { createTaskSync } from './task-sync.ts'
import type { ExecutionLive, Loadable, StoreOptions, WorkbenchState, WorkbenchStore } from './store-types.ts'
import { randomId } from '../random-id.ts'

export type { ExecutionLive, Loadable, Selection, StoreOptions, WorkbenchState, WorkbenchStore } from './store-types.ts'

const TERMINAL = new Set(['completed', 'failed', 'stopped', 'interrupted'])

/** 实时事件流断开后重订阅的退避上限。 */
const LIVE_RETRY_MAX_MS = 30_000

/** 任务列表 / Room 推送断开后重订阅的退避上限。 */
const STREAM_RETRY_MAX_MS = 30_000

/**
 * 轮次结束事件：服务端 `executionEvents` 产出它之后才结束流（core-service `wiring.ts` 的 `isTurnEnd`，此处只能镜像、不能 value-import）。
 * 流在它之前结束（传输失败、页面休眠后连接被回收）不代表执行结束。
 */
function isTurnEnd(item: ExecutionStreamItem): boolean {
  return item.kind === 'turn_completed' || item.kind === 'error' || (item.kind === 'status' && (item.state === 'stopped' || item.state === 'exited'))
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

export function createWorkbenchStore(api: CoreApi, options: StoreOptions = {}): WorkbenchStore {
  const newId = options.newId ?? randomId
  const retryMs = options.answerRetryMs ?? 500
  const retryLimit = options.answerRetryLimit ?? 10
  const liveRetryMs = options.liveRetryMs ?? 1000
  const streamRetryMs = options.streamRetryMs ?? 1000
  const streamGiveUpMs = options.streamGiveUpMs ?? 120_000
  let state: WorkbenchState = { taskList: { status: 'loading' }, optimistic: [], executors: [], combos: [], executorsLoaded: false, live: {}, answers: {}, reconnecting: { taskList: false, room: false } }
  const listeners = new Set<() => void>()
  let disposed = false
  let taskListRun = 0
  let roomRun = 0
  const liveSubscribed = new Set<string>()
  const answerRequested = new Set<string>()
  const closers = new Set<() => void>()
  let refreshing: Promise<void> | undefined
  let trailing: Promise<void> | undefined
  /** 排队的补刷里是否有要探测的请求（有一个要探测，补刷就探测）。 */
  let trailingProbes = false

  const set = (patch: Partial<WorkbenchState>): void => {
    state = { ...state, ...patch }
    for (const l of listeners) l()
  }
  const taskSync = createTaskSync({ getTask: id => api.getTask(id), state: () => state, set, disposed: () => disposed, retryMs: options.taskRefreshRetryMs ?? 500 })

  /** 消费一路 stream；`run` 过期（被新订阅取代）或已卸载时退出并关闭迭代器。 */
  async function consume<T>(iterable: AsyncIterable<T>, alive: () => boolean, onItem: (item: T) => void): Promise<void> {
    const it = iterable[Symbol.asyncIterator]()
    const close = (): void => { void it.return?.() }
    closers.add(close)
    try {
      for (;;) {
        const next = await it.next()
        if (next.done === true || !alive()) return
        onItem(next.value)
      }
    } finally {
      closers.delete(close)
      if (!alive()) close()
    }
  }

  /**
   * 推送流的自动重连（BUG-20261004005）：dsh 浏览器端所有 Remote 流共用一条 WebSocket，断开时一起失败，物理连接由 dsh 自行重连。
   * 失败或意外结束 → 保留上一次的内容、标「重连中」，退避重订阅；收到第一条推送即恢复。从第一次失败算起超过
   * `streamGiveUpMs` 仍连不上才交给 `onGiveUp`（错误态 + 「重试」）。`alive` 失效（被新订阅取代 / 卸载）即停。
   */
  function watchResilient<T>(open: () => AsyncIterable<T>, alive: () => boolean, on: {
    readonly item: (value: T) => void
    readonly reconnecting: (value: boolean) => void
    readonly giveUp: (message: string) => void
  }): void {
    let failingSince: number | undefined
    let attempt = 0
    const run = (): void => {
      let recovered = false
      consume(open(), alive, value => {
        if (!recovered) { recovered = true; failingSince = undefined; attempt = 0; on.reconnecting(false) }
        on.item(value)
      })
        .then((): unknown => new Error('推送意外结束'), (error: unknown) => error)
        .then(error => {
          if (!alive()) return
          const now = Date.now()
          failingSince ??= now
          if (now - failingSince >= streamGiveUpMs) { on.reconnecting(false); on.giveUp(messageOf(error)); return }
          on.reconnecting(true)
          const delay = Math.min(streamRetryMs * 2 ** attempt, STREAM_RETRY_MAX_MS)
          attempt += 1
          setTimeout(() => { if (alive()) run() }, delay)
        })
    }
    run()
  }

  function watchTaskList(): void {
    const run = ++taskListRun
    const alive = (): boolean => !disposed && run === taskListRun
    set({ taskList: { status: 'loading' }, reconnecting: { ...state.reconnecting, taskList: false } })
    watchResilient(() => api.watchTaskList(), alive, {
      item: rows => { set({ taskList: { status: 'ready', value: rows } }) },
      reconnecting: value => { if (state.reconnecting.taskList !== value) set({ reconnecting: { ...state.reconnecting, taskList: value } }) },
      giveUp: message => { set({ taskList: { status: 'error', message } }) },
    })
  }

  function onRoomView(view: RoomView): void {
    taskSync.noteRoom(view)
    const known = new Set(view.dispatches.map(d => d.dispatch_id))
    set({ room: { status: 'ready', value: view }, optimistic: state.optimistic.filter(d => !known.has(d.dispatch_id)) })
    for (const exec of view.executions) {
      if (TERMINAL.has(exec.observed_state)) {
        requestAnswer(exec.execution_id)
        subscribeLive(exec.execution_id, 0, true)
      }
      else if (exec.observed_state !== 'unknown') subscribeLive(exec.execution_id)
    }
  }

  function watchRoom(roomId: string): void {
    const run = ++roomRun
    const alive = (): boolean => !disposed && run === roomRun
    set({ room: { status: 'loading' }, optimistic: [], reconnecting: { ...state.reconnecting, room: false } })
    watchResilient(() => api.watchRoom(roomId), alive, {
      item: onRoomView,
      reconnecting: value => { if (state.reconnecting.room !== value) set({ reconnecting: { ...state.reconnecting, room: value } }) },
      giveUp: message => { set({ room: { status: 'error', message } }) },
    })
  }

  /**
   * 订阅在飞执行的实时事件或终态执行的历史工具过程。历史回放正常结束、或实时流收到轮次结束事件 → `ended`；
   * 实时流提前断开 → 放开订阅、退避后按最新投影重订阅，
   * 不置 `ended`——否则还在等应答的审批卡会被判成「已失效」且同一页面永不恢复（BUG-20261004004）。
   * 重订阅时服务端从本轮开头有界回放，首条到达即整体替换旧条目，不重复；本页的应答记录保留。
   */
  function subscribeLive(executionId: string, attempt = 0, history = false): void {
    if (liveSubscribed.has(executionId)) return
    liveSubscribed.add(executionId)
    const patch = (fn: (prev: ExecutionLive) => ExecutionLive): void => {
      const prev = state.live[executionId] ?? { items: [], answered: {}, ended: false }
      set({ live: { ...state.live, [executionId]: fn(prev) } })
    }
    patch(prev => prev)
    let replace = (state.live[executionId]?.items.length ?? 0) > 0
    let last: ExecutionStreamItem | undefined
    consume(api.executionEvents(executionId), () => !disposed, item => {
      const fresh = replace
      replace = false
      last = item
      patch(prev => ({ ...prev, items: fresh ? [item] : [...prev.items, item] }))
    })
      .then(() => true, () => false)
      .then(completed => {
        if (disposed) return
        if ((history && completed) || (last !== undefined && isTurnEnd(last))) {
          patch(prev => ({ ...prev, ended: true }))
          return
        }
        liveSubscribed.delete(executionId)
        if (history && attempt >= 2) return
        // 本次订阅收到过事件说明连接曾经正常，退避从头算；一条没收到就继续翻倍。
        const next = history || last === undefined ? attempt + 1 : 1
        setTimeout(() => {
          if (disposed || liveSubscribed.has(executionId)) return
          const room = state.room
          const exec = room?.status === 'ready' ? room.value.executions.find(e => e.execution_id === executionId) : undefined
          if (exec === undefined || exec.observed_state === 'unknown') return
          const terminal = TERMINAL.has(exec.observed_state)
          subscribeLive(executionId, terminal && !history ? 0 : next, terminal)
        }, Math.min(liveRetryMs * 2 ** (next - 1), LIVE_RETRY_MAX_MS))
      })
  }

  function requestAnswer(executionId: string, attempt = 0): void {
    if (answerRequested.has(executionId)) return
    answerRequested.add(executionId)
    const put = (value: Loadable<ExecutionAnswer>): void => { set({ answers: { ...state.answers, [executionId]: value } }) }
    put({ status: 'loading' })
    api.executionAnswer(executionId)
      .then(answer => {
        if (disposed) return
        // 轮次结束的写入可能先于日志落盘：还在进行中就稍后再读，有上限（CODE-006）——到限转可重试的错误态。
        if (answer.kind === 'in_progress') {
          if (attempt >= retryLimit) { put({ status: 'error', message: '回答尚未落盘：执行已结束，但日志里这一轮还没收尾' }); return }
          answerRequested.delete(executionId)
          setTimeout(() => { if (!disposed) requestAnswer(executionId, attempt + 1) }, retryMs)
        }
        put({ status: 'ready', value: answer })
      })
      .catch((error: unknown) => { if (!disposed) put({ status: 'error', message: messageOf(error) }) })
  }

  async function refreshOnce(probe: boolean): Promise<void> {
    try {
      const reuse = probe ? undefined : { reuseLast: true }
      const [executors, combos] = await Promise.all([api.executors(reuse), api.combos(reuse)])
      if (!disposed) set({ executors, combos, executorsLoaded: true })
    } catch (error) {
      // 执行器信息读不出不影响时间线（置灰按「未加载」处理），但不静默：留一行可查的警告。
      console.warn('[orkest] 读取执行器状态 / 可 @ 组合失败', error)
    }
  }

  return {
    getState: () => state,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
    start() { watchTaskList(); void this.refreshExecutors() },
    retryTaskList: watchTaskList,
    select(selection) {
      const sameRoom = state.selection?.roomId === selection.roomId
      const sameTask = state.selection?.taskId === selection.taskId
      set({ selection, ...(sameRoom ? {} : { draftRequest: undefined }) })
      // F011：独立会话没有任务——清掉上一个任务的记录（递增 taskRun 让在途读取作废），不读任务。
      if (!sameTask) { taskSync.reset(); if (selection.taskId === undefined) taskSync.clear(); else taskSync.load(selection.taskId) }
      if (!sameRoom) { watchRoom(selection.roomId); void this.refreshExecutors() }
    },
    retryRoom() { if (state.selection !== undefined) watchRoom(state.selection.roomId) },
    refreshExecutors(options) {
      const probe = options?.afterProbe !== true
      // BUG-20261115004：在途时又要求刷新（打开 @ 选择器后紧接着选中成员）——不并进在途那次，结束后**再补刷一次**：
      // 在途那次的 executors() 可能读的是旧结论，而同批的 combos() 刚探测出新结论；并掉就一直显示旧状态（如执行器已离线仍显示额度）。
      // 补刷只排一次，连续请求不会无限补刷；排队的请求里有一个要探测，补刷就探测（BUG-20261121001）。
      if (refreshing !== undefined) {
        trailingProbes ||= probe
        trailing ??= refreshing.then(() => {
          trailing = undefined
          const again = trailingProbes
          trailingProbes = false
          return this.refreshExecutors(again ? undefined : { afterProbe: true })
        })
        return trailing
      }
      refreshing = refreshOnce(probe).finally(() => { refreshing = undefined })
      return refreshing
    },
    async createTask(goal) {
      const { task, room } = await api.createTask(goal, newId())
      this.select({ taskId: task.task_id, roomId: room.room_id })
    },
    setFlags(taskId, flags) {
      return api.setFlags(taskId, flags)
    },
    setTitle(taskId, title) {
      return api.setTitle(taskId, title)
    },
    async startTask(input, options) {
      const result = await api.startTask(input)
      if (result.ok && (options?.openIf?.() ?? true)) this.select({ taskId: result.task.task_id, roomId: result.room.room_id, openRoom: true })
      return result
    },
    startOptions() {
      return api.startOptions()
    },
    async refreshModelEfforts(executorId, model) {
      const result = await api.refreshModelEfforts(executorId, model)
      if (result.status === 'done') await refreshOnce(true)
      return result
    },
    async send(input, beforeRender) {
      const result = await api.send(input)
      if (result.ok && result.dispatches.length > 0) {
        beforeRender?.(result.dispatches.map(d => d.dispatch_id))
        set({ optimistic: [...state.optimistic, ...result.dispatches] })
      }
      return result
    },
    previewContext(input) {
      return api.previewContext(input)
    },
    reloadTask: () => taskSync.refresh(),
    taskUpdated(task) { taskSync.updated(task) },
    requestDraft(dispatchId) {
      set({ draftRequest: { dispatchId, nonce: (state.draftRequest?.nonce ?? 0) + 1 } })
    },
    retryAnswer(executionId) {
      answerRequested.delete(executionId)
      requestAnswer(executionId)
    },
    markAnswered(executionId, requestId, decision, note) {
      const prev = state.live[executionId] ?? { items: [], answered: {}, ended: false }
      const answerNotes = note === undefined ? prev.answerNotes : { ...prev.answerNotes, [requestId]: note }
      set({ live: { ...state.live, [executionId]: { ...prev, answered: { ...prev.answered, [requestId]: decision }, ...(answerNotes === undefined ? {} : { answerNotes }) } } })
    },
    dispose() {
      disposed = true
      taskSync.reset()
      for (const close of Array.from(closers)) close()
      listeners.clear()
    },
  }
}
