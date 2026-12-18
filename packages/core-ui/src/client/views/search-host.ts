/**
 * F038（`FR-006`）—— 工作台根部的全局搜索数据与开关（两面共用）：独立搜索命令 / 各面左栏「搜索」打开；
 * 数据取自任务投影、会话投影与原生会话（经成员清单判定）。从 `workbench.tsx` 抽出（SOP 文件行数上限）。
 * @module @qiaozhi/orkest-core-ui/client/views/search-host
 */
import { useEffect, useState, useSyncExternalStore } from 'react'

import type { CoreApi } from '../data/api.ts'
import type { WorkbenchState, WorkbenchStore } from '../data/store.ts'
import { surfaceState } from '../surface-state.ts'
import { matchesProjectScope, navigationState } from '../navigation-state.ts'
import { threadsPending } from '../threads-nav.ts'
import type { ThreadsTarget } from '../threads-nav.ts'

import { openTaskIn } from './open-task.ts'
import { useShortcut } from './use-shortcut.ts'
import type { ShortcutScope } from './shortcuts.ts'

import { pendingSelectOf, searchStatusOf } from './command-search-model.ts'
import type { SearchInput, SearchResult, SearchStatus, SourceState } from './command-search-model.ts'
import type { NativeServices } from './threads/native-services.ts'
import { useNativeSearchRows } from './threads/native-search.ts'
import type { RoomListState } from './threads/room-list.ts'

const noSubscribe = (): (() => void) => () => {}
const noSessionState = (): WorkbenchState => ({ taskList: { status: 'loading' } } as unknown as WorkbenchState)

export interface SearchHost {
  readonly open: boolean
  readonly setOpen: (next: boolean) => void
  readonly tasks: SearchInput['tasks']
  readonly rooms: SearchInput['rooms']
  readonly native: SearchInput['native']
  readonly scope: string
  readonly expandAll: boolean
  readonly setExpandAll: (next: boolean) => void
  readonly query: string
  readonly setQuery: (next: string) => void
  /** 数据源状态（读取中 / 读取失败）：弹层据此区分「没有命中」与「还没读到」（UX-002，F038-CODE-021）。 */
  readonly status: SearchStatus
  /** 读取失败后的重试（任务列表手动重试；会话列表自带退避重连）。 */
  readonly retry: () => void
  /** 要会话面选中的会话（跨面选中；搜索结果与 `orkestWorkbench.open` 共用 `threadsPending`，消费后经 `consumePending` 清除）。 */
  readonly pendingSelect?: ThreadsTarget
  readonly consumePending: () => void
  readonly onOpen: (result: SearchResult, activeQuery?: string) => void
}

/** @param roomList - 会话列表状态（工作台根部订阅一次，与会话面共用；不在这里另开推送流）。 */
export function useSearchHost(session: { readonly api: CoreApi; readonly store: WorkbenchStore } | undefined, native: NativeServices, roomList: RoomListState, shortcutScope?: ShortcutScope): SearchHost {
  const [open, setOpenState] = useState(false)
  const [expandAll, setExpandAll] = useState(false)
  const [query, setQuery] = useState('')
  const nav = useSyncExternalStore(navigationState.subscribe, navigationState.get)
  const state = useSyncExternalStore(session?.store.subscribe ?? noSubscribe, session?.store.getState ?? noSessionState)
  const setOpen = (next: boolean): void => {
    if (next) { setExpandAll(false); setQuery('') }
    setOpenState(next)
  }
  useShortcut('search', () => { setOpen(true) }, shortcutScope)
  // F056-CODE-020：从搜索打开详情后点击返回时，恢复原查询与范围扩展状态。
  useEffect(() => {
    const req = nav.reopenSearch
    if (req === undefined) return
    setQuery(req.query)
    setExpandAll(req.expandAll)
    setOpenState(true)
    navigationState.clearReopenSearch()
  }, [nav.reopenSearch])
  const pendingSelect = useSyncExternalStore(threadsPending.subscribe, threadsPending.get)
  const nativeRows = useNativeSearchRows(native, session?.api)
  const effectiveScope = expandAll ? 'all' : nav.scope
  const tasks: SearchInput['tasks'] = state.taskList.status === 'ready'
    ? state.taskList.value
      .filter(t => matchesProjectScope(t.projectId, effectiveScope))
      .map(t => ({
        taskId: t.taskId, title: t.title, goal: t.goal, lifecycle: t.lifecycle, lastActivityAt: t.lastActivityAt,
        ...(t.key === undefined ? {} : { key: t.key }),
        ...(t.projectId === undefined ? {} : { projectId: t.projectId }),
        ...(t.projectTitle === undefined ? {} : { projectTitle: t.projectTitle }),
      }))
    : []
  const rooms: SearchInput['rooms'] = roomList.status === 'ready'
    ? roomList.rows
      .filter(r => matchesProjectScope(r.projectId, effectiveScope))
      .map(r => ({
        roomId: r.roomId, title: r.title,
        ...(r.taskId === undefined ? {} : { taskId: r.taskId }),
        ...(r.taskTitle === undefined ? {} : { taskTitle: r.taskTitle }),
        lastActivityAt: r.lastActivityAt,
        ...(r.archivedAt === undefined ? {} : { archivedAt: r.archivedAt }),
        ...(r.taskLifecycle === undefined ? {} : { taskLifecycle: r.taskLifecycle }),
        ...(r.projectId === undefined ? {} : { projectId: r.projectId }),
        ...(r.projectTitle === undefined ? {} : { projectTitle: r.projectTitle }),
      }))
    : []
  const scopedNative = effectiveScope === 'all' ? nativeRows : []
  const onOpen = (r: SearchResult, activeQuery?: string): void => {
    const curSurface = surfaceState.get()
    const taskCtx = curSurface === 'tasks' ? nav.taskContext : undefined
    const liveRailScrollTop = curSurface === 'tasks'
      ? (globalThis.document?.querySelector<HTMLElement>('[data-task-pane] [data-rail-body]')?.scrollTop ?? taskCtx?.scrollTop)
      : undefined
    const q = activeQuery ?? query
    const outOfScope = nav.scope !== 'all' && !matchesProjectScope(r.projectId, nav.scope)
    const baseEntry = {
      surface: curSurface,
      scope: nav.scope,
      searchQuery: q,
      searchExpandAll: expandAll,
      ...(taskCtx === undefined ? {} : {
        wasNewEntry: taskCtx.newTask,
        tab: taskCtx.tab,
        ...(taskCtx.archived === undefined ? {} : { archived: taskCtx.archived }),
        ...(taskCtx.taskId === undefined ? {} : { taskId: taskCtx.taskId }),
        ...(taskCtx.roomId === undefined ? {} : { roomId: taskCtx.roomId }),
        ...(liveRailScrollTop === undefined ? {} : { scrollTop: liveRailScrollTop }),
      }),
    }
    if (r.kind === 'task') {
      const row = state.taskList.status === 'ready' ? state.taskList.value.find(t => t.taskId === r.id) : undefined
      if (row !== undefined && row.roomId !== undefined && session !== undefined) {
        navigationState.pushReturn(
          baseEntry,
          outOfScope ? { ...(row.projectId === undefined ? {} : { projectId: row.projectId }), projectTitle: row.projectTitle ?? '其他项目', targetRoomId: row.roomId } : undefined,
        )
        openTaskIn({ surface: surfaceState, store: session.store }, { taskId: row.taskId, roomId: row.roomId })
      }
      return
    }
    navigationState.pushReturn(
      baseEntry,
      outOfScope ? { ...(r.projectId === undefined ? {} : { projectId: r.projectId }), projectTitle: r.projectTitle ?? '其他项目', targetRoomId: r.id } : undefined,
    )
    threadsPending.set(pendingSelectOf(r)); surfaceState.set('threads')
  }
  const sourceOf = (s: { readonly status: string; readonly message?: string }): SourceState => (s.status === 'error' ? { status: 'error', message: s.message ?? '未知原因' } : s.status === 'ready' ? { status: 'ready' } : { status: 'loading' })
  const status = session === undefined ? ({ kind: 'loading', text: '正在连接 Orkest Core 服务…' } satisfies SearchStatus) : searchStatusOf({ tasks: sourceOf(state.taskList), rooms: sourceOf(roomList) })
  const retry = (): void => { session?.store.retryTaskList() }
  return { open, setOpen, tasks, rooms, native: scopedNative, scope: nav.scope, expandAll, setExpandAll, query, setQuery, status, retry, ...(pendingSelect === undefined ? {} : { pendingSelect }), consumePending: () => { threadsPending.set(undefined) }, onOpen }
}
