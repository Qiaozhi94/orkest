/**
 * F020 T005（`IR-002`、`FR-004`、`AC-004`）—— 浏览器端客户端服务 `orkestWorkbench`：给不挂 `task.view` 的插件（通知）
 * 一个只读值 `current`（是否显示 Orkest 工作面、正在看的任务 / Room）与一个导航动作 `open(target)`。
 *
 * - `current`：`active` 取 `layout.panelInfo.activePanelId === 'orkest-workbench'`；不在工作面时不带选中项（选中项只表示「正显示」）。
 *   任务面取 `Main` 发布的 `tasksViewing`（会话 tab、没开「＋ 新会话」草稿、不在新建任务页时才是选中的 Room；**不看** `Selection`——
 *   tab / 草稿 / 新建页都不改它，停在概览 / 验收 / 资源也会被当成「正在看」而吞掉通知，F020-CODE-001），会话面取会话面发布的
 *   `threadsViewing`（会话面有自己的局部 store）。
 * - `open`：先读一次 Room 视图核对目标——Room 不存在、引用的派工 / 协调调用不在该 Room、读不出，一律 `not_found` 且**不做任何导航**
 *   （FR-004「绝不打开到别处」）。核对通过才选中 `orkest-workbench` 面板：任务里的会话（归属以 Room 记录为准）切到任务面、
 *   在工作台 store 上选中并定位派工、进会话 tab；独立会话交给会话面选中（`threadsPending`）。协调调用不聚焦派工：它的提醒行排在
 *   时间线末尾，时间线落到底部即定位。任务已关闭 / 归档、会话已结束或正在关闭（与输入框只读条同一判定 `composerLockOf`）照样打开，
 *   返回 `readonly`，原因由界面上的只读条说明。连点两条通知时以**最后发起**的为准（世代，F020-CODE-007）：先发起的读完时
 *   已有更新的 `open` 就不导航，返回值照实（目标在就按它的状态报 `opened` / `readonly`，不冒充 `not_found`）。
 * @module @qiaozhi/orkest-core-ui/client/workbench-service
 */
import type { OrkestWorkbench, OrkestWorkbenchCurrent, OrkestWorkbenchOpenResult, OrkestWorkbenchTarget } from '@qiaozhi/orkest-contracts/client'
import type { RoomView } from '@qiaozhi/orkest-core-service/types'

import type { Selection } from './data/store-types.ts'
import { matchesProjectScope, navigationState } from './navigation-state.ts'
import type { FocusRequestNotice, FocusRequestTarget } from './navigation-state.ts'
import { ORKEST_PANEL_KEY } from './panel-key.ts'
import type { SurfaceState } from './surface-state.ts'
import type { ThreadsTarget, ThreadsViewing, ValueCell } from './threads-nav.ts'
import { taskAttention } from './views/open-task.ts'
import { composerLockOf } from './views/task/lifecycle-model.ts'

/** 只用到的 Core 连接面：读 Room 视图、在工作台 store 上选中。 */
interface SessionLike {
  readonly api: {
    roomView(roomId: string): Promise<RoomView>
    actionInbox?: () => Promise<readonly {
      readonly roomId?: string
      readonly approvals?: readonly { readonly executionId?: string; readonly requestId: string }[]
      readonly inputs?: readonly { readonly executionId?: string; readonly requestId: string }[]
    }[]>
  }
  readonly store: { select(selection: Selection): void; getState?: () => { readonly taskList: { readonly status: string; readonly value?: readonly { readonly taskId: string; readonly projectId?: string; readonly projectTitle?: string; readonly roomId?: string; readonly needsAttention?: boolean; readonly attentionDispatchId?: string }[] }; readonly selection?: Selection } }
}

export interface WorkbenchServiceDeps {
  readonly panelInfo: { getSnapshot(): { readonly activePanelId: string | null }; subscribe(listener: () => void): () => void }
  /** 选中 `main` 面板（经 Orkest 的选面入口：顺带取消归档回选，F011-CODE-012）。 */
  readonly selectPanel: (key: string) => void
  readonly surface: SurfaceState
  readonly connection: { get(): SessionLike | undefined }
  readonly threadsPending: Pick<ValueCell<ThreadsTarget | undefined>, 'set'>
  readonly threadsViewing: Pick<ValueCell<ThreadsViewing | undefined>, 'get' | 'subscribe'>
  /** 任务面正显示的 Room（`Main` 发布，`tasks-viewing.ts`）。 */
  readonly tasksViewing: Pick<ValueCell<ThreadsViewing | undefined>, 'get' | 'subscribe'>
}

export interface WorkbenchService extends OrkestWorkbench {
  /** 撤下全部对来源的订阅（插件卸载时）。 */
  dispose(): void
}

const INACTIVE: OrkestWorkbenchCurrent = Object.freeze({ active: false })

const sameCurrent = (a: OrkestWorkbenchCurrent, b: OrkestWorkbenchCurrent): boolean =>
  a.active === b.active && a.taskId === b.taskId && a.roomId === b.roomId

/** 在 Room 视图里核对目标；找到返回要聚焦的派工（协调调用与不带引用时为 undefined），找不到返回 false。 */
function locate(view: RoomView, target: OrkestWorkbenchTarget): { readonly focusDispatchId?: string } | false {
  if (view.room === null || view.room.room_id !== target.roomId) return false
  const ref = target.ref
  if (ref === undefined) return {}
  if (ref.kind === 'dispatch') return view.dispatches.some(d => d.dispatch_id === ref.id) ? { focusDispatchId: ref.id } : false
  return view.coordinatorCalls.some(c => c.id === ref.id) ? {} : false
}

/**
 * @param deps - 面板信息、选面入口、工作面状态、Core 连接与会话面通道。
 * @returns 可登记为 `orkestWorkbench` 的服务。
 */
export function createWorkbenchService(deps: WorkbenchServiceDeps): WorkbenchService {
  const compute = (): OrkestWorkbenchCurrent => {
    if (deps.panelInfo.getSnapshot().activePanelId !== ORKEST_PANEL_KEY) return INACTIVE
    // F014 / F012：运行时与项目面不显示任何 Room（「正在看」按 FR-002 只认实际显示的 Room）。
    const surface = deps.surface.get()
    const at = surface === 'runtime' || surface === 'projects' ? undefined : surface === 'threads' ? deps.threadsViewing.get() : deps.tasksViewing.get()
    return { active: true, ...(at?.taskId === undefined ? {} : { taskId: at.taskId }), ...(at === undefined ? {} : { roomId: at.roomId }) }
  }
  let snapshot = compute()
  const refresh = (): boolean => {
    const next = compute()
    if (sameCurrent(snapshot, next)) return false
    snapshot = next
    return true
  }
  const listeners = new Set<() => void>()
  // 有订阅方时才挂到各来源上；没有订阅方时 getSnapshot 现算。
  let detach: (() => void) | undefined
  const attach = (): (() => void) => {
    const onChange = (): void => { if (refresh()) for (const l of listeners) l() }
    const offs = [
      deps.panelInfo.subscribe(onChange),
      deps.surface.subscribe(onChange),
      deps.threadsViewing.subscribe(onChange),
      deps.tasksViewing.subscribe(onChange),
    ]
    return () => { for (const off of offs) off() }
  }
  const current = {
    getSnapshot: (): OrkestWorkbenchCurrent => { if (detach === undefined) refresh(); return snapshot },
    subscribe(listener: () => void): () => void {
      if (detach === undefined) { refresh(); detach = attach() }
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0) { detach?.(); detach = undefined }
      }
    },
  }

  let generation = 0
  async function open(target: OrkestWorkbenchTarget): Promise<OrkestWorkbenchOpenResult> {
    const mine = ++generation
    const session = deps.connection.get()
    if (session === undefined) return 'not_found'
    let view: RoomView
    try {
      view = await session.api.roomView(target.roomId)
    } catch (error) {
      console.warn('[orkest] 打开目标时读取会话失败，未导航', error)
      return 'not_found'
    }
    let found = locate(view, target)
    if (found === false || view.room === null) return 'not_found'
    const result: OrkestWorkbenchOpenResult = composerLockOf(view) === undefined ? 'opened' : 'readonly'
    // 读取期间用户又点了别的（更新的 open 已发起）：落点归它，这次不导航。
    if (mine !== generation) return result
    // 读取期间连接可能已换（重连）：用最新的 store；连接已撤销则不导航。
    const live = deps.connection.get()
    if (live === undefined) return 'not_found'
    const roomId = view.room.room_id
    const taskId = view.room.task_id
    // F056 T017 / T031 / F056-CODE-013 / F056-CODE-017：请求级定位核对——按 roomId + kind + executionId + requestId 精确匹配；
    // await 后复核世代与当前连接；已处理或旧派工通知清零焦点并给出明确提示，绝不错选其他待答请求。
    let resolvedFocusTarget: FocusRequestTarget | undefined
    let resolvedFocusNotice: FocusRequestNotice | undefined
    if (target.requestId !== undefined) {
      let stillPending = false
      const inboxFn = live.api.actionInbox ?? session.api.actionInbox
      if (typeof inboxFn === 'function') {
        try {
          const inbox = await inboxFn()
          const matchItem = (item: { readonly executionId?: string; readonly requestId: string }): boolean =>
            item.requestId === target.requestId
            && (target.executionId === undefined || item.executionId === undefined || item.executionId === target.executionId)
          stillPending = inbox.some(e => {
            if (e.roomId !== undefined && e.roomId !== roomId) return false
            const checkApprovals = target.requestKind === undefined || target.requestKind === 'approval'
            const checkInputs = target.requestKind === undefined || target.requestKind === 'input'
            return (checkApprovals && (e.approvals ?? []).some(matchItem))
              || (checkInputs && (e.inputs ?? []).some(matchItem))
          })
        } catch { stillPending = false }
      }
      if (mine !== generation) return result
      if (deps.connection.get() === undefined) return 'not_found'
      if (stillPending) {
        resolvedFocusTarget = {
          roomId,
          requestId: target.requestId,
          ...(target.executionId === undefined ? {} : { executionId: target.executionId }),
          ...(target.requestKind === undefined ? {} : { kind: target.requestKind }),
        }
      } else {
        resolvedFocusNotice = { roomId, kind: 'settled', text: '该请求已处理或已失效，未自动选中其他待答请求。' }
      }
    } else if (target.ref?.kind === 'dispatch') {
      resolvedFocusNotice = { roomId, kind: 'legacy_dispatch', text: '旧版派工通知未包含请求标识，仅定位到对应派工，不会自动选中待答请求。' }
    }
    const liveAfter = deps.connection.get()
    if (liveAfter === undefined || mine !== generation) return mine !== generation ? result : 'not_found'
    if (target.focusTaskAttention && target.ref === undefined && target.requestId === undefined && taskId !== undefined) {
      const list = liveAfter.store.getState?.().taskList
      const row = list?.status === 'ready' && list.value?.find(r => r.taskId === taskId && r.roomId === roomId)
      if (!row) return 'not_found'
      const { focusDispatchId } = taskAttention(row)
      if (focusDispatchId && view.dispatches.some(d => d.dispatch_id === focusDispatchId)) found = { focusDispatchId }
    }
    navigationState.setFocusTarget(resolvedFocusTarget, resolvedFocusNotice)
    // 跨项目范围打开目标（任务内会话与直属项目的独立会话均建立临时访问上下文并压入返回栈，不替换原全局项目范围）。
    const nav = navigationState.get()
    if (nav.scope !== 'all') {
      const storeState = liveAfter.store.getState?.()
      const taskRow = taskId !== undefined && storeState?.taskList.status === 'ready' ? storeState.taskList.value?.find(t => t.taskId === taskId) : undefined
      const targetProjectId = taskRow !== undefined ? taskRow.projectId : view.room.project_id
      const targetProjectTitle = taskRow?.projectTitle
        ?? (targetProjectId === undefined ? '未归属' : '其他项目')
      const resolvedOwner = taskId === undefined || taskRow !== undefined || view.room.project_id !== undefined
      if (resolvedOwner && !matchesProjectScope(targetProjectId, nav.scope)) {
        const curSurface = deps.surface.get()
        const curViewing = curSurface === 'threads' ? deps.threadsViewing.get() : deps.tasksViewing.get()
        const taskCtx = curSurface === 'tasks' ? nav.taskContext : undefined
        const wasNewEntry = taskCtx !== undefined ? taskCtx.newTask : curViewing === undefined
        const returnTaskId = taskCtx?.taskId ?? curViewing?.taskId ?? storeState?.selection?.taskId
        const returnRoomId = taskCtx?.roomId ?? curViewing?.roomId ?? storeState?.selection?.roomId
        navigationState.pushReturn(
          {
            surface: curSurface,
            scope: nav.scope,
            wasNewEntry,
            ...(returnTaskId === undefined ? {} : { taskId: returnTaskId }),
            ...(returnRoomId === undefined ? {} : { roomId: returnRoomId }),
            ...(taskCtx?.tab === undefined ? {} : { tab: taskCtx.tab }),
            ...(taskCtx?.archived === undefined ? {} : { archived: taskCtx.archived }),
            ...(taskCtx?.scrollTop === undefined ? {} : { scrollTop: taskCtx.scrollTop }),
          },
          {
            ...(targetProjectId === undefined ? {} : { projectId: targetProjectId }),
            projectTitle: targetProjectTitle,
            targetRoomId: roomId,
            ...(target.requestId === undefined ? {} : { targetRequestId: target.requestId }),
          },
        )
      }
    }
    deps.selectPanel(ORKEST_PANEL_KEY)
    if (taskId === undefined) {
      deps.threadsPending.set({ roomId, ...found })
      deps.surface.set('threads')
    } else {
      deps.surface.set('tasks')
      liveAfter.store.select({ taskId, roomId, ...found, openRoom: true })
    }
    return result
  }

  return {
    current,
    open,
    dispose() { listeners.clear(); detach?.(); detach = undefined },
  }
}
