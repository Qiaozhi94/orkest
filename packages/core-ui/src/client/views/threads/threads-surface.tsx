/**
 * F038 T013（`FR-001` / `FR-003` / `NFR-003` / `UX-001`）—— 会话面左栏用共享骨架 `RailPane`：
 * 动作行（新会话 / 搜索）→ 视图行（分段开关「独立 | 任务」＋ ≡ 排序 ＋ ⊟ 归档）→ 分节列表（置顶 / 会话）。
 * 「独立」平铺 Orkest 独立会话与 dsh 原生会话（混排、同样式，经 `nativeOpenable` 判定，清单未知不列）；「任务」只列属于任务的会话。
 * 去掉原「dsh」分类；不提供 dsh 原生会话的新建（BUG-20261025001，取代 F038 T020 的 ▾ 入口）。右侧沿用原会话 / 原生会话两种主区。
 * @module @qiaozhi/orkest-core-ui/client/views/threads/threads-surface
 */
import { ThreadRow, type ThreadRowActions } from './thread-row.tsx'
import { coalesceNotify, SESSION_LIST_COALESCE_MS } from './coalesce-notify.ts'
import { ShortcutHint } from '../shortcut-hint.tsx'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentType, type ReactNode } from 'react'
import { ListingStyle } from '../task-titlebar.tsx'
import { WorkbenchIcon } from '../workbench-icon.tsx'
import { Button, Menu } from '@deepseek-ai/dsh-client-ui-primitives'
import { isRejection, type CoreApi, type ProjectsApi } from '../../data/api.ts'
import { createWorkbenchStore } from '../../data/store.ts'
import type { ActionRunner } from '../task/action-model.ts'
import { OrkestRoomPane, ConvertToTaskDialog } from './orkest-room-pane.tsx'
import { NewEntryPane } from '../new-entry/new-entry-pane.tsx'
import type { RoomListState } from './room-list.ts'
import { ROOM_LIST_COPY, roomCountsOf } from './threads-model.ts'
import { muted, stateBox, T } from '../styles.ts'
import { NATIVE_COPY, nativeOpenable, nativeRowsOf, type NativeSessionList, type NativeWorkspaceSnapshot } from './native-model.ts'
import { useProfileDir } from './profile-dir.ts'
import { gateMemberByProfileDir } from './member-gate.ts'
import type { NativeServices, NativeSessionRef } from './native-services.ts'
import { useMemberIds } from './member-ids.ts'
import { useNativeCreatedAt } from './use-native-created-at.ts'
import { readRemembered, writeRemembered, type Remembered, type ThreadsCategory } from './remembered.ts'
import { useShortcut, useShortcutHint } from '../use-shortcut.ts'
import { mainViewOf, nativeNoticeOf, restorePlanOf } from './surface-model.ts'
import { NativePane } from './native-pane.tsx'
import { MIN_WIDTHS } from '../pane-widths.ts'
import { useEscapeClose, useThreadsPaneWidth } from './threads-pane-width.tsx'
import { RailPane } from '../rail/rail-pane.tsx'
import { threadSections } from './thread-sections.tsx'
import { threadRailModel, type ThreadRailRow } from '../rail/thread-rail-model.ts'
import { readRailSort, writeRailSort, type RailSort } from '../rail/rail-view-state.ts'
import type { ArchiveKeeper } from '../../archive-keeper.ts'
import type { OnOpenTask } from '../open-task.ts'
import { threadsViewing, type ThreadsTarget } from '../../threads-nav.ts'
import { randomId } from '../../random-id.ts'
import { hasPendingPrimaryNav, matchesProjectScope, navigationState } from '../../navigation-state.ts'
import { surfaceState } from '../../surface-state.ts'
import { resolveThreadSelectedRoom } from '../out-of-scope-model.ts'
import { ProjectScopeBar } from '../project-scope-bar.tsx'

export type { ThreadsCategory } from './remembered.ts'

const storageOf = (): Storage | undefined => { try { return globalThis.localStorage } catch { return undefined } }
const noSubscribe = (): (() => void) => () => {}
const emptyList = (): NativeSessionList | undefined => undefined
const emptyWorkspaces = (): NativeWorkspaceSnapshot | undefined => undefined

/** 把上游快照源包成已绑定的 `{ subscribe, get }`；缺席时给空源。 */
export function sourceOf<T>(snapshot: { getSnapshot(): T; subscribe(listener: () => void): () => void } | undefined, empty: () => T | undefined): { readonly subscribe: (l: () => void) => () => void; readonly get: () => T | undefined } {
  if (snapshot === undefined) return { subscribe: noSubscribe, get: empty }
  return { subscribe: listener => snapshot.subscribe(listener), get: () => snapshot.getSnapshot() }
}

export interface ThreadsSurfaceProps {
  readonly api: CoreApi
  readonly roomList: RoomListState
  readonly native: NativeServices
  readonly SessionProvider: ComponentType<{ session: NativeSessionRef; children: ReactNode }> | undefined
  readonly renderNative: (() => ReactNode) | undefined
  readonly runner?: ActionRunner
  readonly archiveKeeper?: ArchiveKeeper
  readonly onSearch?: () => void
  readonly pendingSelect?: ThreadsTarget
  readonly onPendingConsumed?: () => void
  readonly onOpenTask: OnOpenTask
  readonly projects?: ProjectsApi | undefined
}

export function ThreadsSurface({ api, roomList, native, SessionProvider, renderNative, runner, archiveKeeper, onSearch, pendingSelect, onPendingConsumed, onOpenTask, projects }: ThreadsSurfaceProps) {
  const store = useMemo(() => createWorkbenchStore(api), [api])
  useEffect(() => { void store.refreshExecutors(); return () => { store.dispose() } }, [store])
  const nav = useSyncExternalStore(navigationState.subscribe, navigationState.get)
  const [converting, setConverting] = useState(false)
  const [remembered, setRemembered] = useState<Remembered>(() => readRemembered(storageOf()))
  const [draft, setDraft] = useState(() => pendingSelect === undefined && (hasPendingPrimaryNav(navigationState.get(), 'threads') || remembered.selected[remembered.category] === undefined))
  const update = (next: Remembered): void => { setRemembered(next); writeRemembered(storageOf(), next) }
  // F056-CODE-019：点击竖栏「会话」一级导航（含卸载后二次进入）一律落到新建独立会话页，不自动恢复旧会话详情。
  useEffect(() => {
    if (!navigationState.consumePrimaryNav('threads')) return
    setDraft(true)
    if (remembered.category !== 'solo') setRemembered(prev => { const next: Remembered = { ...prev, category: 'solo' }; writeRemembered(storageOf(), next); return next })
  }, [nav.primaryNavTick, nav.primaryNavSurface]) // eslint-disable-line react-hooks/exhaustive-deps -- 只响应新主导航点击
  // F020（IR-002）：跨面选中带来的定位派工，只对那个会话有效（用户在左栏另选会话即作废）。
  const [focus, setFocus] = useState<{ readonly roomId: string; readonly dispatchId: string } | undefined>()
  // F038（FR-006）：消费搜索结果带来的跨面选中——切到对应档位并选中该会话（消费后回调清除）。
  useEffect(() => {
    if (pendingSelect === undefined) return
    const cat: ThreadsCategory = pendingSelect.taskId === undefined ? 'solo' : 'task'
    setDraft(false)
    setFocus(pendingSelect.focusDispatchId === undefined ? undefined : { roomId: pendingSelect.roomId, dispatchId: pendingSelect.focusDispatchId })
    setRemembered(prev => { const next: Remembered = { ...prev, category: cat, selected: { ...prev.selected, [cat]: pendingSelect.roomId } }; writeRemembered(storageOf(), next); return next })
    onPendingConsumed?.()
  }, [pendingSelect, onPendingConsumed])
  // F038（UX-004 / CODE-011）：会话面的独立新建命令——打开新会话页（落「独立」档，同「＋ 新会话」）。
  const startDraft = (): void => { setDraft(true); if (remembered.category !== 'solo') update({ ...remembered, category: 'solo' }) }
  useShortcut('new', startDraft)
  const newHint = useShortcutHint('new'), searchHint = useShortcutHint('search')
  const [sort, setSort] = useState<RailSort>(() => readRailSort('thread'))
  const [sortOpen, setSortOpen] = useState(false)
  const [focusRoom, setFocusRoom] = useState<string>()
  const [drawerOpen, setDrawerOpen] = useState(false)
  const pane = useThreadsPaneWidth()
  useEscapeClose(drawerOpen, () => { setDrawerOpen(false) })
  const [notice, setNotice] = useState<string | undefined>()
  const [archiveActive, setArchiveActive] = useState<string | undefined>()
  const [rowError, setRowError] = useState<{ readonly key: string; readonly message: string } | undefined>()
  const [renaming, setRenaming] = useState<string | undefined>()
  const { sessions, workspaces, uiWorkspace } = native
  // BUG-20261121002：dsh 会话目录会在一两秒内连发数百次快照——通知按窗口合并（读取仍现读最新快照），免得每次都整表重渲染。
  const listSource = useMemo(() => { const src = sourceOf(sessions?.list, emptyList); return { get: src.get, subscribe: coalesceNotify(src.subscribe, SESSION_LIST_COALESCE_MS) } }, [sessions])
  const spaceSource = useMemo(() => sourceOf(workspaces?.list, emptyWorkspaces), [workspaces])
  const list = useSyncExternalStore(listSource.subscribe, listSource.get)
  const spaces = useSyncExternalStore(spaceSource.subscribe, spaceSource.get)
  const subscribeList = listSource.subscribe
  const currentIds = useMemo(() => () => listSource.get()?.ids ?? [], [listSource])
  const rawMember = useMemberIds(api, subscribeList, currentIds)
  const profileDirState = useProfileDir(api)
  // F046-CODE-008：profileDir 读回之前按成员清单未知处理，专用工作区的会话不闪现
  const member = gateMemberByProfileDir(rawMember, profileDirState)
  const profileDir = profileDirState ?? undefined
  // F038（IR-004）：原生会话创建时间——经只读投影取（只对通过成员判定的原生 id、只请求缺失的，见 native-created-at.ts）。
  const nativeCreatedAt = useNativeCreatedAt(api, list, member)
  const category = remembered.category
  const selectedKey = remembered.selected[category]
  const rawRooms = roomList.status === 'ready' ? roomList.rows : []
  const allRooms = useMemo(() => rawRooms.filter(r => matchesProjectScope(r.projectId, nav.scope)), [rawRooms, nav.scope])
  const archivedView = remembered.archived
  const scopedList = nav.scope === 'all' ? list : undefined
  // BUG-20261121002：工作台根部重渲染（与本面无关的推送）时不重算左栏模型。
  const models = useMemo(() => {
    const build = (kind: ThreadsCategory) => {
      const selectedId = remembered.selected[kind]
      return threadRailModel({ rooms: allRooms, list: scopedList, workspaces: spaces, member, category: kind, nativeCreatedAt,
        ...(profileDir === undefined ? {} : { profileDir }), view: { sort, archived: archivedView, ...(selectedId === undefined ? {} : { selectedId }) } })
    }
    return { solo: build('solo'), task: build('task') }
  }, [allRooms, scopedList, spaces, member, nativeCreatedAt, profileDir, sort, archivedView, remembered.selected])
  const model = models[category]
  // 选中的原生会话要过成员判定（AC-003）：不可打开就当没选。
  const openNative = nav.scope === 'all' && category === 'solo' && selectedKey !== undefined && list?.byId[selectedKey] !== undefined && nativeOpenable(selectedKey, member, list.byId[selectedKey]?.origin) ? selectedKey : undefined
  const selectedRoom = draft ? undefined : resolveThreadSelectedRoom(rawRooms, allRooms, selectedKey, category, nav.tempVisit?.targetRoomId)
  useEffect(() => {
    // 转任务时分类和列表快照可能先后到达。仅在已确认选中会话被项目范围排除时回到草稿。
    if (!draft && selectedRoom === undefined && selectedKey !== undefined
      && rawRooms.some(r => r.roomId === selectedKey && !matchesProjectScope(r.projectId, nav.scope))) setDraft(true)
  }, [draft, nav.scope, rawRooms, selectedKey, selectedRoom])
  const onThreadBack = (): void => {
    const prev = navigationState.popReturn()
    if (prev === undefined) { startDraft(); return }
    if (prev.searchQuery !== undefined) navigationState.requestReopenSearch(prev.searchQuery, prev.searchExpandAll === true)
    if (prev.surface !== 'threads') {
      navigationState.setPendingReturnRestore(prev)
      surfaceState.set(prev.surface)
      return
    }
    if (prev.wasNewEntry === true || prev.roomId === undefined) { startDraft(); return }
    setDraft(false)
    update({ ...remembered, selected: { ...remembered.selected, [category]: prev.roomId } })
  }
  const view = mainViewOf({ draft, openNative, selectedRoom })
  // F020（IR-002）：右侧正打开的 Orkest 会话发布给 `orkestWorkbench.current`（原生会话 / 新会话页 / 未选不算；离开会话面即清空）。
  const viewing = view === 'room' ? selectedRoom : undefined
  const focused = focusRoom !== undefined && focusRoom === viewing?.roomId
  useEffect(() => { if (!focused) setFocusRoom(undefined) }, [focused])
  useEffect(() => { threadsViewing.set(viewing === undefined ? undefined : { roomId: viewing.roomId, ...(viewing.taskId === undefined ? {} : { taskId: viewing.taskId }) }) }, [viewing?.roomId, viewing?.taskId])
  useEffect(() => () => { threadsViewing.set(undefined) }, [])
  const nativeNotice = nav.scope === 'all' ? nativeNoticeOf({ category, sessionsPresent: sessions !== undefined, member }) : undefined
  const nativeCount = nav.scope === 'all' ? nativeRowsOf(list, spaces, member, { archived: false, ...(profileDir === undefined ? {} : { profileDir }) }).length : 0
  const roomCounts = roomCountsOf(allRooms)
  const counts: Record<ThreadsCategory, number | undefined> = {
    solo: roomList.status === 'ready' ? roomCounts.solo + (member.state === 'ready' ? nativeCount : 0) : undefined,
    task: roomList.status === 'ready' ? roomCounts.task : undefined,
  }

  const select = (key: string): void => {
    const kind = allRooms.some(r => r.roomId === key && r.taskId !== undefined) ? 'task' : 'solo'
    setDraft(false)
    setDrawerOpen(false)
    setFocus(undefined)
    update({ ...remembered, category: kind, selected: { ...remembered.selected, [kind]: key } })
  }
  const toggleArchive = (): void => { update({ ...remembered, archived: !remembered.archived }) }
  const chooseSort = (next: RailSort): void => { setSort(next); writeRailSort('thread', next) }

  /** 正常视图的原生会话归档（`session-active` 时先问是否停止再归档）；恢复只在归档视图经 `restoreArchived`。 */
  const archiveNative = async (id: string, stopActivity = false): Promise<void> => {
    if (workspaces === undefined) return
    setNotice(undefined); setArchiveActive(undefined)
    const ticket = archiveKeeper?.begin()
    try {
      await workspaces.archiveSession(id, stopActivity ? { stopActivity: true } : undefined)
      if (ticket !== undefined) archiveKeeper?.schedule(ticket)
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      if (!stopActivity && message.includes('session-active')) { setArchiveActive(id); return }
      setNotice(`归档失败：${message}`)
    }
  }
  const onCreated = (roomId: string): void => { setDraft(false); update({ ...remembered, category: 'solo', selected: { ...remembered.selected, solo: roomId } }) }
  const onConverted = (): void => { setConverting(false); if (selectedRoom !== undefined) update({ ...remembered, category: 'task', selected: { ...remembered.selected, task: selectedRoom.roomId } }) }

  // F038（IR-001）：会话置顶——Orkest 会话走 `orkestRooms.setPinned`；原生会话走上游 `uiWorkspace.pinSession/unpinSession`。
  const pinRoom = async (roomId: string, pinned: boolean): Promise<void> => {
    setNotice(undefined)
    try { const out = await api.setPinned(roomId, pinned); if (isRejection(out)) setNotice(out.message) } catch (e) { setNotice(e instanceof Error ? e.message : String(e)) }
  }
  const pinNative = async (id: string, pinned: boolean): Promise<void> => {
    setNotice(undefined)
    const fn = pinned ? uiWorkspace?.pinSession : uiWorkspace?.unpinSession
    if (fn === undefined) { setNotice(NATIVE_COPY.servicesMissing); return }
    try { await fn.call(uiWorkspace, id) } catch (e) { setNotice(`${pinned ? '置顶' : '取消置顶'}失败：${e instanceof Error ? e.message : String(e)}`) }
  }
  // F038（FR-005）：已结束的独立会话可从行上归档（移出默认列表；恢复在归档视图）。
  const archiveRoom = async (roomId: string): Promise<void> => {
    setNotice(undefined)
    try { const out = await api.archiveRoom(roomId); if (isRejection(out)) setNotice(out.message) } catch (e) { setNotice(e instanceof Error ? e.message : String(e)) }
  }
  // F038（FR-005）：归档视图逐行恢复——计划由 `restorePlanOf` 定（自身归档 restoreRoom / 随任务归档确认后 restoreTask / 原生 unarchiveSession）；失败就地显示在该行。
  const restoreArchived = async (r: ThreadRailRow): Promise<void> => {
    setRowError(undefined)
    const plan = restorePlanOf(r, allRooms)
    const fail = (message: string): void => { setRowError({ key: r.key, message }) }
    try {
      if (plan.kind === 'error') { fail(plan.message); return }
      if (plan.kind === 'native') { await workspaces?.unarchiveSession(r.key); return }
      if (plan.kind === 'room') { const out = await api.restoreRoom(r.key); if (isRejection(out)) fail(out.message); return }
      if (!globalThis.confirm(plan.confirm)) return
      const out = await api.restoreTask(plan.taskId, randomId())
      if (isRejection(out)) fail(out.message)
    } catch (e) { fail(e instanceof Error ? e.message : String(e)) }
  }

  const actions = (
    <>
      <button type="button" className="dsh-btn dsh-btn--ghost dsh-btn--icon-sm" title={searchHint.title} aria-label="搜索" aria-keyshortcuts={searchHint['aria-keyshortcuts']} data-threads-search="" onClick={() => { onSearch?.() }}><WorkbenchIcon name="search" />{pane.left <= MIN_WIDTHS.left ? null : <ShortcutHint hint={searchHint} />}</button>
      {category === 'solo' && !draft && !remembered.archived && (<button type="button" className="dsh-btn dsh-btn--ghost dsh-btn--icon-sm" title={newHint.title} aria-keyshortcuts={newHint['aria-keyshortcuts']} data-threads-new="" aria-label="新建独立会话" onClick={startDraft}><WorkbenchIcon name="plus" />{pane.left <= MIN_WIDTHS.left ? null : <ShortcutHint hint={newHint} />}</button>)}
    </>
  )
  const viewRow: ReactNode = remembered.archived
    ? (
      <div data-threads-archive-header="" style={{ display: 'flex', alignItems: 'center', gap: 4, flex: 'none' }}>
        <Button size="sm" variant="ghost" data-threads-archive-back="" onClick={toggleArchive}>← 返回</Button>
        <span>{model.archiveHeader}</span>
      </div>
    )
    : (
      <div style={{ display: 'flex', alignItems: 'center', gap: 4, flex: 'none' }}>
        <span style={{ marginLeft: 'auto', display: 'inline-flex', gap: 2 }}>
          <Menu
            open={sortOpen} align="end" portal onClose={() => { setSortOpen(false) }} onSelect={id => { chooseSort(id as RailSort); setSortOpen(false) }}
            items={[{ id: 'updated', label: `更新时间${sort === 'updated' ? ' ✓' : ''}` }, { id: 'created', label: `创建时间${sort === 'created' ? ' ✓' : ''}` }]}
            anchor={<button type="button" className="dsh-btn dsh-btn--ghost dsh-btn--icon-sm" aria-label="排序与筛选" data-threads-sort="" aria-expanded={sortOpen} onClick={() => { setSortOpen(!sortOpen) }}><WorkbenchIcon name="filter" /></button>}
          />
          <button type="button" className="dsh-btn dsh-btn--ghost dsh-btn--icon-sm" aria-label="归档" aria-pressed={remembered.archived} data-threads-archived="" onClick={toggleArchive}><WorkbenchIcon name="archive" /></button>
        </span>
      </div>
    )

  // BUG-20261121002：行的动作每次渲染写进 ref，行组件（memo）在事件里现取——句柄不进 props 比较。
  const rowActions = useRef<ThreadRowActions | undefined>(undefined)
  rowActions.current = {
    select,
    pin: r => { void (r.kind === 'native' ? pinNative(r.key, !r.pinned) : pinRoom(r.key, !r.pinned)) },
    archive: r => { void (r.kind === 'native' ? archiveNative(r.key) : archiveRoom(r.key)) },
    startRename: key => { setRenaming(key) },
    endRename: () => { setRenaming(undefined) },
    saveRename: async (key, next) => { const out = await api.renameRoom(key, next); return isRejection(out) ? out.message : undefined },
    restore: r => { void restoreArchived(r) },
  }
  const actionsRef = rowActions as { readonly current: ThreadRowActions }
  const nativePin = uiWorkspace?.pinSession !== undefined
  const renderRow = (r: ThreadRailRow): ReactNode => (
    <ThreadRow key={r.key} row={r} actions={actionsRef} sort={sort} nativePin={nativePin}
      current={r.kind === 'native' ? !draft && r.key === openNative : r.key === selectedRoom?.roomId}
      renaming={renaming === r.key} error={rowError?.key === r.key ? rowError.message : undefined} />
  )

  const sections = roomList.status !== 'ready'
    ? [{
        key: 'state', title: '', rows: roomList.status === 'loading'
          ? <div data-threads-state="loading" aria-busy="true" style={stateBox}><span>{ROOM_LIST_COPY.loading}</span></div>
          : <div data-threads-state="error" role="alert" style={stateBox}><span>{ROOM_LIST_COPY.error}</span><span style={muted}>{roomList.message}</span></div>,
      }]
    : archivedView ? model.sections.map(s => ({ key: s.key, title: s.title, rows: s.rows.map(renderRow), empty: s.empty }))
      : threadSections(models, category, sort, counts, renderRow, id => { setDraft(remembered.selected[id] === undefined); setFocus(undefined); update({ ...remembered, category: id }) })

  const railBody = (
    <>
      <RailPane face="thread" actions={actions} scope={<ProjectScopeBar projects={projects} listing />} viewRow={viewRow} sections={sections} />
      {notice !== undefined && <div role="alert" data-threads-notice="" style={{ color: T.warnLabel, fontSize: 12, padding: '0 12px 6px' }}>{notice}</div>}
      {nativeNotice !== undefined && <div role="status" data-threads-state={`filter-${nativeNotice.kind}`} style={{ ...muted, fontSize: 12, padding: '0 12px 6px' }}>{nativeNotice.text}</div>}
      {archiveActive !== undefined && (
        <div role="alert" data-native-archive-active={archiveActive} style={{ display: 'flex', flexDirection: 'column', gap: 4, color: T.warnLabel, fontSize: 12, padding: '0 12px 6px' }}>
          <span>{NATIVE_COPY.archiveActive}</span>
          <span style={{ display: 'flex', gap: 6 }}>
            <Button size="sm" variant="primary" data-native-archive-stop="" onClick={() => { void archiveNative(archiveActive, true) }}>停止并归档</Button>
            <Button size="sm" onClick={() => { setArchiveActive(undefined) }}>取消</Button>
          </span>
        </div>
      )}
    </>
  )
  return (
    <div ref={pane.ref} data-threads-surface="" data-threads-single-column={pane.singleColumn ? 'true' : 'false'} data-threads-category={category} data-native-filter={member.state} style={{ position: 'relative', display: 'flex', flex: '1 1 0', minWidth: 0, minHeight: 0 }}>
      <ListingStyle />
      {!focused && !pane.singleColumn && (
        <>
          <aside data-threads-pane="" style={{ boxSizing: 'border-box', width: pane.left, flex: `0 0 ${String(pane.left)}px`, display: 'flex', flexDirection: 'column', minHeight: 0, borderRight: `1px solid ${T.border2}` }}>{railBody}</aside>
          {pane.splitter}
        </>
      )}
      {!focused && pane.singleColumn && drawerOpen && (
        <aside data-threads-pane="" data-threads-drawer="true" style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: Math.min(304, pane.total * 0.88), zIndex: 30, background: T.layer1, borderRight: `1px solid ${T.border2}`, display: 'flex', flexDirection: 'column', boxShadow: T.elevationProminent }}>{railBody}</aside>
      )}
      <main data-threads-main="" data-task-paper={viewing ? '' : undefined} data-layout-current={focused ? 'focus' : 'standard'} style={{ flex: '1 1 0', minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        {!focused && pane.singleColumn && (
          <div style={{ padding: '6px 12px', borderBottom: `1px solid ${T.border}`, display: 'flex', alignItems: 'center', gap: 8 }}>
            <Button size="sm" variant="ghost" data-threads-drawer-open="" onClick={() => { setDrawerOpen(o => !o) }}>会话列表</Button>
          </div>
        )}
        {view === 'draft'
          ? <NewEntryPane context={{ kind: 'room' }} store={store} api={api} projects={projects} onDone={sel => { onCreated(sel.roomId) }} />
          : view === 'native' && openNative !== undefined
          ? <NativePane key={openNative} sessionId={openNative} title={list?.byId[openNative]?.displayTitle ?? openNative} native={native} SessionProvider={SessionProvider} renderNative={renderNative} {...(archiveKeeper === undefined ? {} : { archiveKeeper })} />
          : view === 'room' && selectedRoom !== undefined
          ? (
            <>
              {nav.tempVisit !== undefined && nav.tempVisit.targetRoomId === selectedRoom.roomId && (
                <div data-temp-visit-banner="" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 12px', borderBottom: `1px solid ${T.border}`, background: T.warnBg, color: T.warnLabel, fontSize: 12 }}>
                  <button type="button" data-detail-back="" onClick={onThreadBack} style={{ border: `1px solid ${T.border2}`, borderRadius: 6, background: T.layer1, color: T.label, padding: '2px 8px', font: 'inherit', cursor: 'pointer' }}>← 返回</button>
                  <span>正在临时查看范围外会话（{nav.tempVisit.projectTitle}）</span>
                </div>
              )}
              <OrkestRoomPane focused={focused} onFocus={() => { setFocusRoom(focused ? undefined : selectedRoom.roomId) }} key={selectedRoom.roomId} row={selectedRoom} api={api} store={store} runner={runner} focusDispatchId={focus?.roomId === selectedRoom.roomId ? focus.dispatchId : undefined} onConvert={() => { setConverting(true) }} onOpenTask={onOpenTask} />
              <ConvertToTaskDialog open={converting} row={selectedRoom} api={api} onClose={() => { setConverting(false) }} onDone={onConverted} />
            </>
          )
          : <div style={stateBox}><span>{ROOM_LIST_COPY.pick}</span></div>}
      </main>
    </div>
  )
}
