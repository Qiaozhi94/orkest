/**
 * F056 T017 / T020 —— `Main` 的布局偏好与来源返回桥接 hook（保持 `workbench.tsx` 精简在 350 行以内）。
 * @module @qiaozhi/orkest-core-ui/client/views/use-workbench-layout
 */
import { type RefObject, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { TaskListRow } from '@qiaozhi/orkest-core-service/types'

import { taskAttention } from './open-task.ts'
import type { WorkbenchStore } from '../data/store.ts'
import { navigationState, shouldExitDetailOnScopeChange } from '../navigation-state.ts'
import type { ReturnEntry, TaskTabId } from '../navigation-state.ts'
import type { PluginFocus } from './task/plugin-view-model.ts'
import { projectFocus, surfaceState } from '../surface-state.ts'
import { threadsPending } from '../threads-nav.ts'
import type { PendingRequestItem } from './out-of-scope-pending.tsx'
import { afterWidthCross, exitFocusMode, NET_WIDTH_THREE_COL, readLayoutPref, resolveLayout, selectLayoutMode, togglePinLayout, writeLayoutPref } from './layout-mode.ts'
import type { LayoutMode, LayoutPref } from './layout-mode.ts'

import { DEFAULT_WIDTHS, parseStoredWidths, WIDTHS_STORAGE_KEY } from './pane-widths.ts'
import type { PaneWidths } from './pane-widths.ts'

const localStorageOf = (): Storage | undefined => { try { return globalThis.localStorage } catch { return undefined } }

export function readStoredWidths(): PaneWidths {
  try { return parseStoredWidths(globalThis.localStorage?.getItem(WIDTHS_STORAGE_KEY)) } catch { return DEFAULT_WIDTHS }
}

export function writeStoredWidths(widths: PaneWidths): void {
  try { globalThis.localStorage?.setItem(WIDTHS_STORAGE_KEY, JSON.stringify(widths)) } catch { /* ignore */ }
}

export function useWorkbenchLayout(options: {
  readonly store: WorkbenchStore
  readonly total: number
  readonly sideTask: boolean
  readonly sideEligible: boolean
  readonly newTask: boolean
  readonly tab: TaskTabId
  readonly archived: boolean
  readonly setArchived: (next: boolean) => void
  readonly selectedTaskId?: string | undefined
  readonly selectedRoomId?: string | undefined
  readonly selectedProjectId?: string | undefined
  readonly selectedResolved?: boolean
  readonly setNewTask: (next: boolean) => void
  readonly setTab: (next: TaskTabId) => void
  readonly setPluginFocus?: (next: PluginFocus | undefined) => void
}) {
  const { store, total, sideTask, sideEligible, newTask, tab, archived, setArchived, selectedTaskId, selectedRoomId, selectedProjectId, selectedResolved, setNewTask, setTab, setPluginFocus } = options
  const nav = useSyncExternalStore(navigationState.subscribe, navigationState.get)
  const [pref, setPref] = useState<LayoutPref>(() => readLayoutPref(localStorageOf()))
  const [listDrawerOpen, setListDrawerOpenState] = useState(false)
  const [sideDrawerOpen, setSideDrawerOpenState] = useState(false)
  const prevTotalRef = useRef(total)
  const setListDrawerOpen = (next: boolean | ((o: boolean) => boolean)): void => {
    setListDrawerOpenState(prev => {
      const val = typeof next === 'function' ? next(prev) : next
      if (val) setSideDrawerOpenState(false)
      return val
    })
  }
  const setSideDrawerOpen = (next: boolean | ((o: boolean) => boolean)): void => {
    setSideDrawerOpenState(prev => {
      const val = typeof next === 'function' ? next(prev) : next
      if (val) setListDrawerOpenState(false)
      return val
    })
  }

  useEffect(() => {
    const prevW = prevTotalRef.current
    prevTotalRef.current = total
    if (prevW > 0 && total > 0 && prevW !== total) {
      setPref(p => afterWidthCross(p, prevW, total))
    }
  }, [total])

  useEffect(() => {
    if (!listDrawerOpen && !sideDrawerOpen) return undefined
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      const targetSelector = sideDrawerOpen ? '[data-side-drawer-open]' : '[data-list-drawer-open]'
      setListDrawerOpenState(false)
      setSideDrawerOpenState(false)
      globalThis.document?.querySelector<HTMLElement>(targetSelector)?.focus()
    }
    globalThis.document?.addEventListener('keydown', onKey)
    return () => { globalThis.document?.removeEventListener('keydown', onKey) }
  }, [listDrawerOpen, sideDrawerOpen])

  const readRailScrollTop = (): number => {
    const el = globalThis.document?.querySelector<HTMLElement>('[data-task-pane] [data-rail-body]')
    return el?.scrollTop ?? 0
  }
  const restoreRailScrollTop = (scrollTop: number | undefined): void => {
    if (scrollTop === undefined) return
    const apply = (): void => {
      const el = globalThis.document?.querySelector<HTMLElement>('[data-task-pane] [data-rail-body]')
      if (el !== null) el.scrollTop = scrollTop
    }
    if (typeof globalThis.requestAnimationFrame === 'function') globalThis.requestAnimationFrame(apply)
    else apply()
  }

  useEffect(() => { writeLayoutPref(localStorageOf(), pref) }, [pref])
  useEffect(() => {
    navigationState.setTaskContext({
      newTask,
      tab,
      archived,
      ...(selectedTaskId === undefined ? {} : { taskId: selectedTaskId }),
      ...(selectedRoomId === undefined ? {} : { roomId: selectedRoomId }),
      scrollTop: readRailScrollTop(),
    })
  }, [archived, newTask, selectedRoomId, selectedTaskId, tab])

  // F056-CODE-014：切换全局范围后，当前任务不再属于新范围（且非临时访问）→ 退出该任务详情到新范围新建页（原 Room 草稿留在共享仓库）。
  useEffect(() => {
    if (newTask || selectedResolved !== true) return
    if (shouldExitDetailOnScopeChange({ scope: nav.scope, selectedRoomId, selectedProjectId, tempVisitRoomId: nav.tempVisit?.targetRoomId })) {
      setNewTask(true)
    }
  }, [nav.scope, nav.tempVisit?.targetRoomId, newTask, selectedProjectId, selectedResolved, selectedRoomId, setNewTask])

  // F056-CODE-019：跨组件重挂载消费主导航点击——二次进入任务面一律回到新建任务页、不自动恢复旧详情；窄窗展开列表抽屉。
  useEffect(() => {
    if (!navigationState.consumePrimaryNav('tasks')) return
    setNewTask(true)
    setListDrawerOpen(total > 0 && total < 680)
  }, [nav.primaryNavTick, nav.primaryNavSurface, setNewTask, total])

  const inDetail = !newTask && selectedRoomId !== undefined
  const layout = resolveLayout(pref, total, sideTask && sideEligible, inDetail)

  const onMode = (mode: LayoutMode): void => {
    setPref(p => selectLayoutMode(p, mode))
    if (mode === 'inspect' && total > 0 && total < NET_WIDTH_THREE_COL) setSideDrawerOpen(true)
    else if (mode !== 'inspect') setSideDrawerOpenState(false)
  }
  const onTogglePin = (): void => { setPref(p => togglePinLayout(p)) }
  const onExitFocus = (): void => { setPref(p => exitFocusMode(p)) }

  const onOpenRow = (row: TaskListRow): void => {
    if (row.roomId === undefined) return
    // v2.0 choose 仅切换当前列表的选择，保留已有的跨页来源，不叠加同级返回记录。
    navigationState.setReturnFallbackNotice(undefined)
    if (nav.tempVisit) navigationState.setScope(nav.scope)
    navigationState.setFocusTarget(undefined)
    setNewTask(false)
    setListDrawerOpen(false)
    store.select({ taskId: row.taskId, roomId: row.roomId, ...taskAttention(row) })
  }

  const onOpenOutOfScope = (item: PendingRequestItem): void => {
    const curSel = store.getState().selection
    navigationState.setReturnFallbackNotice(undefined)
    navigationState.pushReturn(
      {
        surface: 'tasks',
        scope: nav.scope,
        wasNewEntry: newTask || curSel === undefined,
        tab,
        archived,
        scrollTop: readRailScrollTop(),
        ...(curSel?.taskId === undefined ? {} : { taskId: curSel.taskId }),
        ...(curSel?.roomId === undefined ? {} : { roomId: curSel.roomId }),
      },
      {
        ...(item.projectId === undefined ? {} : { projectId: item.projectId }),
        projectTitle: item.projectTitle,
        targetRoomId: item.roomId,
        targetRequestId: item.requestId,
      },
    )
    navigationState.setFocusTarget({ roomId: item.roomId, kind: item.kind, executionId: item.executionId, requestId: item.requestId })
    setNewTask(false)
    setListDrawerOpen(false)
    if (item.taskId === undefined) {
      threadsPending.set({ roomId: item.roomId })
      surfaceState.set('threads')
      return
    }
    setTab('room')
    store.select({ taskId: item.taskId, roomId: item.roomId, openRoom: true })
  }

  const applyTaskReturn = (prev: ReturnEntry, reopenSearch: boolean): void => {
    if (prev.archived !== undefined) setArchived(prev.archived)
    if (reopenSearch && prev.searchQuery !== undefined) navigationState.requestReopenSearch(prev.searchQuery, prev.searchExpandAll === true)
    if (prev.wasNewEntry === true || prev.roomId === undefined) {
      setNewTask(true)
      if (layout.listAsDrawer) setListDrawerOpen(true)
      restoreRailScrollTop(prev.scrollTop)
      return
    }
    const listState = store.getState().taskList
    if (prev.taskId !== undefined && listState.status === 'ready' && !listState.value.some(t => t.taskId === prev.taskId)) {
      navigationState.setReturnFallbackNotice('原来源任务已移除，已退回任务列表。')
      setNewTask(true)
      if (layout.listAsDrawer) setListDrawerOpen(true)
      restoreRailScrollTop(prev.scrollTop)
      return
    }
    setNewTask(false)
    if (prev.tab !== undefined) setTab(prev.tab)
    if (prev.pluginFocus !== undefined) setPluginFocus?.(prev.pluginFocus)
    store.select({ ...(prev.taskId === undefined ? {} : { taskId: prev.taskId }), roomId: prev.roomId })
    restoreRailScrollTop(prev.scrollTop)
  }

  // F056-CODE-020：从会话面等跨面点击返回回到任务面时，统一消费暂存的来源状态（页签、归档视图、选中项与真实滚动位置）。
  useEffect(() => {
    const pending = navigationState.consumePendingReturnRestore('tasks')
    if (pending !== undefined) applyTaskReturn(pending, false)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 仅在跨面暂存条目到达或挂载时消费一次
  }, [nav.pendingReturnRestore])

  const onBack = (): void => {
    const prev = navigationState.popReturn()
    if (prev === undefined) { setNewTask(true); if (layout.listAsDrawer) setListDrawerOpen(true); return }
    if (prev.surface !== 'tasks') {
      if (prev.searchQuery !== undefined) navigationState.requestReopenSearch(prev.searchQuery, prev.searchExpandAll === true)
      if (prev.surface === 'projects' && prev.sourceProjectId !== undefined) projectFocus.set({ projectId: prev.sourceProjectId })
      else navigationState.setPendingReturnRestore(prev)
      surfaceState.set(prev.surface)
      return
    }
    applyTaskReturn(prev, true)
  }

  return {
    nav, pref, layout, listDrawerOpen, setListDrawerOpen, sideDrawerOpen, setSideDrawerOpen,
    onMode, onTogglePin, onExitFocus, onOpenRow, onOpenOutOfScope, onBack,
  }
}

/** 以宿主分配给工作台的实际宽度为准，随分栏拖动更新。 */
export function useWorkbenchWidth(root: RefObject<HTMLDivElement | null>): number {
  const [total, setTotal] = useState(0)
  useLayoutEffect(() => {
    const el = root.current
    if (el === null || typeof ResizeObserver === 'undefined') return
    setTotal(el.getBoundingClientRect().width)
    const ro = new ResizeObserver(entries => { const w = entries[0]?.contentRect.width; if (w !== undefined) setTotal(w) })
    ro.observe(el)
    return () => { ro.disconnect() }
  }, [root])
  return total
}
