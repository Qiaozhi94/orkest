/**
 * F056 T017 / T018（`FR-001`, `FR-002`, `IR-002`, `DR-002`）—— 跨页项目范围、临时访问上下文与来源返回栈。
 *
 * - 项目范围存 `sessionStorage`（同窗刷新保留；普通重启/新窗口默认 `'all'`）。
 * - 切同级一级工作面清空上一工作面的详情返回路径，并在任务/会话面展示新建页不自动选中首条。
 * - 从范围外待答或通知打开跨范围对象建立临时访问上下文（不改全局范围），返回时还原原范围、草稿与滚动位置。
 * @module @qiaozhi/orkest-core-ui/client/navigation-state
 */
import type { TaskViewFocus } from '@qiaozhi/orkest-contracts/client'
import type { Surface } from './surface-state.ts'

export type ProjectScope = 'all' | 'unowned' | string

export type TaskTabId = 'overview' | 'room' | 'acceptance' | 'resources'

export interface ReturnEntry {
  readonly sourceProjectId?: string
  readonly surface: Surface
  readonly scope: ProjectScope
  readonly taskId?: string
  readonly roomId?: string
  readonly tab?: TaskTabId
  readonly archived?: boolean
  readonly searchQuery?: string
  readonly searchExpandAll?: boolean
  readonly wasNewEntry?: boolean
  readonly scrollTop?: number
  /** F056-CODE-025：从资源页历史版本/差异跳转源派工后返回时恢复原插件页签与展开定位焦点。 */
  readonly pluginFocus?: { readonly tab: string; readonly focus: TaskViewFocus }
}

export interface TaskContextSnapshot {
  readonly newTask: boolean
  readonly tab: TaskTabId
  readonly taskId?: string
  readonly roomId?: string
  readonly archived?: boolean
  readonly scrollTop?: number
}

export interface ReopenSearchRequest {
  readonly query: string
  readonly expandAll: boolean
  readonly nonce: number
}

export interface TempVisit {
  readonly projectId?: string
  readonly projectTitle: string
  readonly targetRoomId: string
  readonly targetRequestId?: string
}

export interface FocusRequestTarget {
  readonly roomId: string
  readonly kind?: 'approval' | 'input'
  readonly executionId?: string
  readonly requestId: string
}

export interface FocusRequestNotice {
  readonly roomId: string
  readonly kind: 'settled' | 'legacy_dispatch'
  readonly text: string
}

export interface NavigationSnapshot {
  readonly scope: ProjectScope
  readonly scopeInvalidNotice?: string
  readonly returnStack: readonly ReturnEntry[]
  readonly tempVisit?: TempVisit
  /** 最近一次主导航一级点击序号（用于任务/会话面识别显式切回一级新建页）。 */
  readonly primaryNavTick: number
  /** 已消费的最近一次主导航序号（跨组件卸载/重挂载持久，防 F056-CODE-019 二次进入漏消费）。 */
  readonly consumedPrimaryNavTick: number
  readonly primaryNavSurface?: Surface
  /** 当前需要聚焦的审批/提问请求 ID（向后兼容只读别名，以 `focusRequest` 为准）。 */
  readonly focusRequestId?: string
  /** F056-CODE-013：完整请求级定位目标（按 roomId + kind + executionId + requestId 精确匹配）。 */
  readonly focusRequest?: FocusRequestTarget
  /** F056-CODE-013：请求已处理或旧派工通知定位限制提示。 */
  readonly focusNotice?: FocusRequestNotice
  /** F056-CODE-020：任务面当前实时上下文（供 Notify 等跨面打开时准确压栈，不再用 tasksViewing 误判非会话页签为新建页）。 */
  readonly taskContext?: TaskContextSnapshot
  /** F056-CODE-020：返回来源对象已被移除时的回退说明。 */
  readonly returnFallbackNotice?: string
  /** F056-CODE-020：从搜索打开详情后点击返回时恢复原搜索查询与范围扩展状态。 */
  readonly reopenSearch?: ReopenSearchRequest
  /** F056-CODE-020：跨工作面返回时暂存来源条目，目标工作面挂载后统一消费（恢复页签、归档态、选中项与真实滚动位置）。 */
  readonly pendingReturnRestore?: ReturnEntry
}

export const PROJECT_SCOPE_STORAGE_KEY = 'orkest.projectScope.v1'

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

function sessionStorageOf(): StorageLike | undefined {
  try { return globalThis.sessionStorage } catch { return undefined }
}

export function readStoredScope(storage: StorageLike | undefined = sessionStorageOf()): ProjectScope {
  try {
    const raw = storage?.getItem(PROJECT_SCOPE_STORAGE_KEY)
    return typeof raw === 'string' && raw.length > 0 ? raw : 'all'
  } catch {
    return 'all'
  }
}

export function writeStoredScope(scope: ProjectScope, storage: StorageLike | undefined = sessionStorageOf()): void {
  try {
    if (storage === undefined) return
    if (scope === 'all') storage.removeItem(PROJECT_SCOPE_STORAGE_KEY)
    else storage.setItem(PROJECT_SCOPE_STORAGE_KEY, scope)
  } catch { /* 存储不可用仅限当前窗口 */ }
}

/** 判定某业务对象的有效项目归属是否匹配当前范围。 */
export function matchesProjectScope(projectId: string | undefined, scope: ProjectScope): boolean {
  if (scope === 'all') return true
  if (scope === 'unowned') return projectId === undefined
  return projectId === scope
}

/**
 * F056-CODE-014：切换全局范围后，若当前打开的详情不属于新范围且非显式临时访问，必须退出该详情（保留其草稿），
 * 禁止用户在新项目范围下继续向已离开列表的旧 Room 编辑或发送。
 */
export function shouldExitDetailOnScopeChange(input: {
  readonly scope: ProjectScope
  readonly selectedRoomId: string | undefined
  readonly selectedProjectId: string | undefined
  readonly tempVisitRoomId: string | undefined
}): boolean {
  if (input.selectedRoomId === undefined || input.scope === 'all') return false
  if (input.tempVisitRoomId !== undefined && input.tempVisitRoomId === input.selectedRoomId) return false
  return !matchesProjectScope(input.selectedProjectId, input.scope)
}

/** F056-CODE-013：精确匹配卡片是否为当前聚焦请求（同时校对 kind、executionId 与 requestId，杜绝跨成员/跨类型误聚焦）。 */
export function matchesFocusRequest(
  focus: FocusRequestTarget | undefined,
  candidate: { readonly roomId?: string; readonly kind: 'approval' | 'input'; readonly executionId: string; readonly requestId: string | undefined },
): boolean {
  if (focus === undefined || candidate.requestId === undefined) return false
  if (focus.requestId !== candidate.requestId) return false
  if (candidate.roomId !== undefined && focus.roomId.length > 0 && focus.roomId !== candidate.roomId) return false
  if (focus.kind !== undefined && focus.kind !== candidate.kind) return false
  if (focus.executionId !== undefined && focus.executionId !== candidate.executionId) return false
  return true
}

/** 是否存在尚未被目标一级工作面消费的主导航点击。 */
export function hasPendingPrimaryNav(nav: NavigationSnapshot, surface: Surface): boolean {
  return nav.primaryNavTick > nav.consumedPrimaryNavTick && nav.primaryNavSurface === surface
}

export interface NavigationStore {
  get(): NavigationSnapshot
  subscribe(listener: () => void): () => void
  setScope(next: ProjectScope): void
  dismissInvalidNotice(): void
  /** 当已知活跃项目列表更新时核对当前范围；已归档或消失则退回全部并提示。 */
  reconcileActiveProjects(activeIds: ReadonlySet<string>): void
  /** 点击竖栏一级工作面：清空详情返回栈与临时访问，并记录本次主导航。 */
  switchPrimarySurface(surface: Surface): void
  /** 目标一级工作面消费本次主导航意图（跨重挂载只消费一次）。 */
  consumePrimaryNav(surface: Surface): boolean
  /** 进入具体对象详情（如点击任务行或跨范围打开目标）时压栈。 */
  pushReturn(entry: ReturnEntry, tempVisit?: TempVisit): void
  /** 点返回按钮：弹出最近来源并恢复范围。 */
  popReturn(): ReturnEntry | undefined
  setFocusRequest(requestId: string | undefined): void
  setFocusTarget(target: FocusRequestTarget | undefined, notice?: FocusRequestNotice): void
  dismissFocusNotice(): void
  setTaskContext(ctx: TaskContextSnapshot | undefined): void
  setReturnFallbackNotice(notice: string | undefined): void
  requestReopenSearch(query: string, expandAll: boolean): void
  clearReopenSearch(): void
  setPendingReturnRestore(entry: ReturnEntry | undefined): void
  consumePendingReturnRestore(surface: Surface): ReturnEntry | undefined
  reset(): void
}

export function createNavigationStore(storage?: StorageLike): NavigationStore {
  const storeRef = storage ?? sessionStorageOf()
  let state: NavigationSnapshot = {
    scope: readStoredScope(storeRef),
    returnStack: [],
    primaryNavTick: 0,
    consumedPrimaryNavTick: 0,
  }
  const listeners = new Set<() => void>()
  const emit = (next: NavigationSnapshot): void => {
    state = next
    for (const l of listeners) l()
  }

  return {
    get: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    setScope(next) {
      if (state.scope === next && state.scopeInvalidNotice === undefined && state.tempVisit === undefined) return
      writeStoredScope(next, storeRef)
      const { scopeInvalidNotice: _old, tempVisit: _tv, ...rest } = state
      emit({ ...rest, scope: next })
    },
    dismissInvalidNotice() {
      if (state.scopeInvalidNotice === undefined) return
      const { scopeInvalidNotice: _old, ...rest } = state
      emit(rest)
    },
    reconcileActiveProjects(activeIds) {
      if (state.scope === 'all' || state.scope === 'unowned') return
      if (activeIds.has(state.scope)) return
      writeStoredScope('all', storeRef)
      emit({
        ...state,
        scope: 'all',
        scopeInvalidNotice: '当前选中的项目已归档或不存在，范围已切回「全部项目」，请核对新建目标后再发送。',
      })
    },
    switchPrimarySurface(surface) {
      const { tempVisit: _tv, focusRequestId: _fr, focusRequest: _ft, focusNotice: _fn, ...rest } = state
      emit({
        ...rest,
        returnStack: [],
        primaryNavTick: state.primaryNavTick + 1,
        primaryNavSurface: surface,
      })
    },
    consumePrimaryNav(surface) {
      if (!hasPendingPrimaryNav(state, surface)) return false
      emit({ ...state, consumedPrimaryNavTick: state.primaryNavTick })
      return true
    },
    pushReturn(entry, tempVisit) {
      emit({
        ...state,
        returnStack: [...state.returnStack, entry],
        ...(tempVisit === undefined ? {} : { tempVisit }),
      })
    },
    popReturn() {
      if (state.returnStack.length === 0) return undefined
      const top = state.returnStack[state.returnStack.length - 1]
      const { tempVisit: _tv, focusRequestId: _fr, focusRequest: _ft, focusNotice: _fn, ...rest } = state
      if (top !== undefined) writeStoredScope(top.scope, storeRef)
      emit({
        ...rest,
        scope: top?.scope ?? state.scope,
        returnStack: state.returnStack.slice(0, -1),
      })
      return top
    },
    setFocusRequest(requestId) {
      const target: FocusRequestTarget | undefined = requestId === undefined ? undefined : { roomId: '', requestId }
      const { focusRequestId: _old, focusRequest: _oldT, focusNotice: _oldN, ...rest } = state
      emit(target === undefined ? rest : { ...rest, focusRequestId: target.requestId, focusRequest: target })
    },
    setFocusTarget(target, notice) {
      const { focusRequestId: _old, focusRequest: _oldT, focusNotice: _oldN, ...rest } = state
      emit({
        ...rest,
        ...(target === undefined ? {} : { focusRequestId: target.requestId, focusRequest: target }),
        ...(notice === undefined ? {} : { focusNotice: notice }),
      })
    },
    dismissFocusNotice() {
      if (state.focusNotice === undefined) return
      const { focusNotice: _old, ...rest } = state
      emit(rest)
    },
    setTaskContext(ctx) {
      const cur = state.taskContext
      if (
        cur?.newTask === ctx?.newTask
        && cur?.tab === ctx?.tab
        && cur?.taskId === ctx?.taskId
        && cur?.roomId === ctx?.roomId
        && cur?.archived === ctx?.archived
        && cur?.scrollTop === ctx?.scrollTop
      ) return
      const { taskContext: _old, ...rest } = state
      emit(ctx === undefined ? rest : { ...rest, taskContext: ctx })
    },
    setReturnFallbackNotice(notice) {
      if (state.returnFallbackNotice === notice) return
      const { returnFallbackNotice: _old, ...rest } = state
      emit(notice === undefined ? rest : { ...rest, returnFallbackNotice: notice })
    },
    requestReopenSearch(query, expandAll) {
      const nextNonce = (state.reopenSearch?.nonce ?? 0) + 1
      emit({ ...state, reopenSearch: { query, expandAll, nonce: nextNonce } })
    },
    clearReopenSearch() {
      if (state.reopenSearch === undefined) return
      const { reopenSearch: _old, ...rest } = state
      emit(rest)
    },
    setPendingReturnRestore(entry) {
      const { pendingReturnRestore: _old, ...rest } = state
      emit(entry === undefined ? rest : { ...rest, pendingReturnRestore: entry })
    },
    consumePendingReturnRestore(surface) {
      const entry = state.pendingReturnRestore
      if (entry === undefined || entry.surface !== surface) return undefined
      const { pendingReturnRestore: _old, ...rest } = state
      emit(rest)
      return entry
    },
    reset() {
      writeStoredScope('all', storeRef)
      emit({ scope: 'all', returnStack: [], primaryNavTick: 0, consumedPrimaryNavTick: 0 })
    },
  }
}

export const navigationState = createNavigationStore()
