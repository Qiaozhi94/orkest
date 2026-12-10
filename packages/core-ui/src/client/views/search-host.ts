/**
 * F038（`FR-006`）—— 工作台根部的全局搜索数据与开关（两面共用）：独立搜索命令 / 各面左栏「搜索」打开；
 * 数据取自任务投影、会话投影与原生会话（经成员清单判定）。从 `workbench.tsx` 抽出（SOP 文件行数上限）。
 * @module @qiaozhi/orkest-core-ui/client/views/search-host
 */
import { useState, useSyncExternalStore } from 'react'

import type { CoreApi } from '../data/api.ts'
import type { WorkbenchState, WorkbenchStore } from '../data/store.ts'
import { surfaceState } from '../surface-state.ts'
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
  /** 数据源状态（读取中 / 读取失败）：弹层据此区分「没有命中」与「还没读到」（UX-002，F038-CODE-021）。 */
  readonly status: SearchStatus
  /** 读取失败后的重试（任务列表手动重试；会话列表自带退避重连）。 */
  readonly retry: () => void
  /** 要会话面选中的会话（跨面选中；搜索结果与 `orkestWorkbench.open` 共用 `threadsPending`，消费后经 `consumePending` 清除）。 */
  readonly pendingSelect?: ThreadsTarget
  readonly consumePending: () => void
  readonly onOpen: (result: SearchResult) => void
}

/** @param roomList - 会话列表状态（工作台根部订阅一次，与会话面共用；不在这里另开推送流）。 */
export function useSearchHost(session: { readonly api: CoreApi; readonly store: WorkbenchStore } | undefined, native: NativeServices, roomList: RoomListState, shortcutScope?: ShortcutScope): SearchHost {
  const [open, setOpen] = useState(false)
  const state = useSyncExternalStore(session?.store.subscribe ?? noSubscribe, session?.store.getState ?? noSessionState)
  useShortcut('search', () => { setOpen(true) }, shortcutScope)
  const pendingSelect = useSyncExternalStore(threadsPending.subscribe, threadsPending.get)
  const nativeRows = useNativeSearchRows(native, session?.api)
  const tasks: SearchInput['tasks'] = state.taskList.status === 'ready' ? state.taskList.value.map(t => ({ taskId: t.taskId, title: t.title, goal: t.goal, lifecycle: t.lifecycle, lastActivityAt: t.lastActivityAt, ...(t.key === undefined ? {} : { key: t.key }) })) : []
  const rooms: SearchInput['rooms'] = roomList.status === 'ready' ? roomList.rows.map(r => ({ roomId: r.roomId, title: r.title, ...(r.taskId === undefined ? {} : { taskId: r.taskId }), ...(r.taskTitle === undefined ? {} : { taskTitle: r.taskTitle }), lastActivityAt: r.lastActivityAt, ...(r.archivedAt === undefined ? {} : { archivedAt: r.archivedAt }), ...(r.taskLifecycle === undefined ? {} : { taskLifecycle: r.taskLifecycle }) })) : []
  const onOpen = (r: SearchResult): void => {
    if (r.kind === 'task') {
      const row = state.taskList.status === 'ready' ? state.taskList.value.find(t => t.taskId === r.id) : undefined
      if (row !== undefined && row.roomId !== undefined && session !== undefined) openTaskIn({ surface: surfaceState, store: session.store }, { taskId: row.taskId, roomId: row.roomId })
      return
    }
    threadsPending.set(pendingSelectOf(r)); surfaceState.set('threads')
  }
  const sourceOf = (s: { readonly status: string; readonly message?: string }): SourceState => (s.status === 'error' ? { status: 'error', message: s.message ?? '未知原因' } : s.status === 'ready' ? { status: 'ready' } : { status: 'loading' })
  const status = session === undefined ? ({ kind: 'loading', text: '正在连接 Orkest Core 服务…' } satisfies SearchStatus) : searchStatusOf({ tasks: sourceOf(state.taskList), rooms: sourceOf(roomList) })
  const retry = (): void => { session?.store.retryTaskList() }
  return { open, setOpen, tasks, rooms, native: nativeRows, status, retry, ...(pendingSelect === undefined ? {} : { pendingSelect }), consumePending: () => { threadsPending.set(undefined) }, onOpen }
}
