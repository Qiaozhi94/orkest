/**
 * F038 T013（`FR-001` / `FR-003` / `NFR-003` / `UX-001`）—— 会话面左栏用共享骨架 `RailPane`：
 * 动作行（新会话 / 搜索）→ 视图行（分段开关「独立 | 任务」＋ ≡ 排序 ＋ ⊟ 归档）→ 分节列表（置顶 / 会话）。
 * 「独立」平铺 Orkest 独立会话与 dsh 原生会话（混排、同样式，经 `nativeOpenable` 判定，清单未知不列）；「任务」只列属于任务的会话。
 * 去掉原「dsh」分类；不提供 dsh 原生会话的新建（BUG-20261025001，取代 F038 T020 的 ▾ 入口）。右侧沿用原会话 / 原生会话两种主区。
 * @module @qiaozhi/orkest-core-ui/client/views/threads/threads-surface
 */
import { ThreadRow } from './thread-row.tsx'
import type { ThreadRowActions } from './thread-row.tsx'
import { coalesceNotify, SESSION_LIST_COALESCE_MS } from './coalesce-notify.ts'
import { ShortcutHint } from '../shortcut-hint.tsx'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { ComponentType, ReactNode } from 'react'
import { Button, IconArchiveOutlineRegular, IconChevronsUpDownOutlineRegular, IconPlusOutlineRegular, IconSearchOutlineRegular, IconUnarchiveOutlineRegular, Menu } from '@deepseek-ai/dsh-client-ui-primitives'

import type { CoreApi, ProjectsApi } from '../../data/api.ts'
import { isRejection } from '../../data/api.ts'
import { createWorkbenchStore } from '../../data/store.ts'
import type { ActionRunner } from '../task/action-model.ts'
import { OrkestRoomPane, ConvertToTaskDialog } from './orkest-room-pane.tsx'
import { NewEntryPane } from '../new-entry/new-entry-pane.tsx'
import type { RoomListState } from './room-list.ts'
import { ROOM_LIST_COPY, roomCountsOf } from './threads-model.ts'
import { muted, stateBox, T } from '../styles.ts'
import { NATIVE_COPY, nativeOpenable, nativeRowsOf } from './native-model.ts'
import { useProfileDir } from './profile-dir.ts'
import { gateMemberByProfileDir } from './member-gate.ts'
import type { NativeSessionList, NativeWorkspaceSnapshot } from './native-model.ts'
import type { NativeServices, NativeSessionRef } from './native-services.ts'
import { useMemberIds } from './member-ids.ts'
import { useNativeCreatedAt } from './use-native-created-at.ts'
import { readRemembered, writeRemembered } from './remembered.ts'
import type { Remembered, ThreadsCategory } from './remembered.ts'
import { useShortcut, useShortcutHint } from '../use-shortcut.ts'
import { mainViewOf, nativeNoticeOf, restorePlanOf } from './surface-model.ts'
import { NativePane } from './native-pane.tsx'
import { MIN_WIDTHS } from '../pane-widths.ts'
import { useThreadsPaneWidth } from './threads-pane-width.tsx'
import { RailPane } from '../rail/rail-pane.tsx'
import { THREAD_RAIL_CATEGORIES, threadRailModel } from '../rail/thread-rail-model.ts'
import type { ThreadRailRow } from '../rail/thread-rail-model.ts'
import { readRailSort, writeRailSort } from '../rail/rail-view-state.ts'
import type { RailSort } from '../rail/rail-view-state.ts'
import type { ArchiveKeeper } from '../../archive-keeper.ts'
import type { OnOpenTask } from '../open-task.ts'
import { threadsViewing } from '../../threads-nav.ts'
import type { ThreadsTarget } from '../../threads-nav.ts'
import { randomId } from '../../random-id.ts'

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

/**
 * 成员会话清单：挂载时读一次，dsh 会话目录变化时再读（新派工会出现新的成员会话）。读失败 → unknown。
 * F011-CODE-002：每次请求记下当时目录里的会话 id（`covered`），清单只对它们有效；请求按世代编号，晚到的旧响应丢弃。
 */
export interface ThreadsSurfaceProps {
  readonly api: CoreApi
  /** 会话列表状态：工作台根部订阅一次，与全局搜索共用（不在这里另开推送流，CODE-027）。 */
  readonly roomList: RoomListState
  readonly native: NativeServices
  readonly SessionProvider: ComponentType<{ session: NativeSessionRef; children: ReactNode }> | undefined
  /** 渲染 `orkest.threads.native` 座位（缺席 = 宿主没有该座位，右侧给兜底）。 */
  readonly renderNative: (() => ReactNode) | undefined
  /** 推荐卡的动作执行器（协调命名空间可选，缺席时推荐卡只读）。 */
  readonly runner?: ActionRunner
  /** 主区被清空时选回工作台（F011-CODE-012，`archive-keeper.ts`）。 */
  readonly archiveKeeper?: ArchiveKeeper
  /** F038（FR-006）：打开工作台根部的全局搜索弹层。 */
  readonly onSearch?: () => void
  /** F038（FR-006）/ F020（IR-002）：搜索结果或 `orkestWorkbench.open` 要选中的会话（跨面选中，可带定位派工；消费后回调清除）。 */
  readonly pendingSelect?: ThreadsTarget
  readonly onPendingConsumed?: () => void
  /** 打开某任务的会话（切到任务面并在工作台 store 上选中；会话头「随任务」用，CODE-032）。 */
  readonly onOpenTask: OnOpenTask
  /** F053：新建独立会话页的项目选择（项目服务不在 = 按读取失败处理，照样能建无项目会话）。 */
  readonly projects?: ProjectsApi | undefined
}

export function ThreadsSurface({ api, roomList, native, SessionProvider, renderNative, runner, archiveKeeper, onSearch, pendingSelect, onPendingConsumed, onOpenTask, projects }: ThreadsSurfaceProps) {
  const store = useMemo(() => createWorkbenchStore(api), [api])
  useEffect(() => { void store.refreshExecutors(); return () => { store.dispose() } }, [store])
  const [draft, setDraft] = useState(false)
  const [converting, setConverting] = useState(false)
  const [remembered, setRemembered] = useState<Remembered>(() => readRemembered(storageOf()))
  const update = (next: Remembered): void => { setRemembered(next); writeRemembered(storageOf(), next) }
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
  const pane = useThreadsPaneWidth()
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
  const allRooms = roomList.status === 'ready' ? roomList.rows : []
  const archivedView = remembered.archived
  // BUG-20261121002：工作台根部重渲染（与本面无关的推送）时不重算左栏模型。
  const model = useMemo(() => threadRailModel({ rooms: allRooms, list, workspaces: spaces, member, category, nativeCreatedAt, ...(profileDir === undefined ? {} : { profileDir }), view: { sort, archived: archivedView, ...(selectedKey === undefined ? {} : { selectedId: selectedKey }) } }),
    [allRooms, list, spaces, member, category, nativeCreatedAt, profileDir, sort, archivedView, selectedKey])
  // 选中的原生会话要过成员判定（AC-003）：不可打开就当没选。
  const openNative = category === 'solo' && selectedKey !== undefined && list?.byId[selectedKey] !== undefined && nativeOpenable(selectedKey, member, list.byId[selectedKey]?.origin) ? selectedKey : undefined
  const selectedRoom = draft ? undefined : allRooms.find(r => r.roomId === selectedKey && (category === 'solo' ? r.taskId === undefined : r.taskId !== undefined))
  const view = mainViewOf({ draft, openNative, selectedRoom })
  // F020（IR-002）：右侧正打开的 Orkest 会话发布给 `orkestWorkbench.current`（原生会话 / 新会话页 / 未选不算；离开会话面即清空）。
  const viewing = view === 'room' ? selectedRoom : undefined
  useEffect(() => { threadsViewing.set(viewing === undefined ? undefined : { roomId: viewing.roomId, ...(viewing.taskId === undefined ? {} : { taskId: viewing.taskId }) }) }, [viewing?.roomId, viewing?.taskId])
  useEffect(() => () => { threadsViewing.set(undefined) }, [])
  const nativeNotice = nativeNoticeOf({ category, sessionsPresent: sessions !== undefined, member })
  const nativeCount = nativeRowsOf(list, spaces, member, { archived: false, ...(profileDir === undefined ? {} : { profileDir }) }).length
  const roomCounts = roomCountsOf(allRooms)
  const counts: Record<ThreadsCategory, number | undefined> = {
    solo: roomList.status === 'ready' ? roomCounts.solo + (member.state === 'ready' ? nativeCount : 0) : undefined,
    task: roomList.status === 'ready' ? roomCounts.task : undefined,
  }

  const select = (key: string): void => { setDraft(false); setFocus(undefined); update({ ...remembered, selected: { ...remembered.selected, [category]: key } }) }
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
      {/* BUG-20261025001：只新建 Orkest 会话，不再有「dsh 原生会话」下拉（取代 F038 FR-007 / F011 FR-012 的新建入口）。 */}
      <Button title={newHint.title} aria-keyshortcuts={newHint['aria-keyshortcuts']} data-threads-new="" variant="ghost" onClick={startDraft}><IconPlusOutlineRegular size={14} /> 新会话 {pane.left <= MIN_WIDTHS.left ? null : <ShortcutHint hint={newHint} />}</Button>
      <Button title={searchHint.title} aria-keyshortcuts={searchHint['aria-keyshortcuts']} data-threads-search="" variant="ghost" onClick={() => { onSearch?.() }}><IconSearchOutlineRegular size={14} /> 搜索 {pane.left <= MIN_WIDTHS.left ? null : <ShortcutHint hint={searchHint} />}</Button>
    </>
  )
  const viewRow: ReactNode = remembered.archived
    ? (
      <div data-threads-archive-header="" style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%' }}>
        <Button size="sm" variant="ghost" data-threads-archive-back="" onClick={toggleArchive}>← 返回</Button>
        <span>{model.archiveHeader}</span>
      </div>
    )
    : (
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, width: '100%' }}>
        <div role="tablist" aria-label="会话分类" style={{ display: 'flex', gap: 4 }}>
          {THREAD_RAIL_CATEGORIES.map(c => (
            <button key={c.id} type="button" role="tab" aria-selected={category === c.id} data-threads-tab={c.id} onClick={() => { update({ ...remembered, category: c.id }) }}
              style={{ padding: '2px 8px', border: 'none', borderRadius: 10, background: category === c.id ? T.hover : 'transparent', color: category === c.id ? T.label : T.tertiary, font: 'inherit', cursor: 'pointer' }}>
              {c.label}{counts[c.id] === undefined ? null : <i data-threads-count={c.id} style={{ fontStyle: 'normal', marginLeft: 4, color: T.tertiary }}>{counts[c.id]}</i>}
            </button>
          ))}
        </div>
        <span style={{ marginLeft: 'auto', display: 'inline-flex', gap: 2 }}>
          <Menu
            open={sortOpen} align="end" portal onClose={() => { setSortOpen(false) }} onSelect={id => { chooseSort(id as RailSort); setSortOpen(false) }}
            items={[{ id: 'updated', label: `更新时间${sort === 'updated' ? ' ✓' : ''}` }, { id: 'created', label: `创建时间${sort === 'created' ? ' ✓' : ''}` }]}
            anchor={<Button size="sm" variant="ghost" aria-label="排序与筛选" data-threads-sort="" aria-expanded={sortOpen} onClick={() => { setSortOpen(!sortOpen) }}><IconChevronsUpDownOutlineRegular size={16} /></Button>}
          />
          <Button size="sm" variant="ghost" aria-label="归档" aria-pressed={remembered.archived} data-threads-archived="" onClick={toggleArchive}>{remembered.archived ? <IconUnarchiveOutlineRegular size={16} /> : <IconArchiveOutlineRegular size={16} />}</Button>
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
      current={r.kind === 'native' ? r.key === openNative : r.key === selectedRoom?.roomId}
      renaming={renaming === r.key} error={rowError?.key === r.key ? rowError.message : undefined} />
  )

  const sections = roomList.status !== 'ready'
    ? [{
        key: 'state', title: '', rows: roomList.status === 'loading'
          ? <div data-threads-state="loading" aria-busy="true" style={stateBox}><span>{ROOM_LIST_COPY.loading}</span></div>
          : <div data-threads-state="error" role="alert" style={stateBox}><span>{ROOM_LIST_COPY.error}</span><span style={muted}>{roomList.message}</span></div>,
      }]
    : model.sections.map(s => ({ key: s.key, title: s.title, rows: s.rows.length === 0 ? undefined : s.rows.map(renderRow), empty: s.empty }))

  return (
    <div ref={pane.ref} data-threads-surface="" data-threads-category={category} data-native-filter={member.state} style={{ display: 'flex', flex: '1 1 0', minWidth: 0, minHeight: 0 }}>
      <aside data-threads-pane="" style={{ boxSizing: 'border-box', width: pane.left, flex: `0 0 ${String(pane.left)}px`, display: 'flex', flexDirection: 'column', minHeight: 0, borderRight: `1px solid ${T.border}` }}>
        <RailPane face="thread" actions={actions} viewRow={viewRow} sections={sections} />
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
      </aside>
      {pane.splitter}
      <main data-threads-main="" style={{ flex: '1 1 0', minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        {view === 'draft'
          ? <NewEntryPane context={{ kind: 'room' }} store={store} api={api} projects={projects} onDone={sel => { onCreated(sel.roomId) }} />
          : view === 'native' && openNative !== undefined
          ? <NativePane key={openNative} sessionId={openNative} title={list?.byId[openNative]?.displayTitle ?? openNative} native={native} SessionProvider={SessionProvider} renderNative={renderNative} {...(archiveKeeper === undefined ? {} : { archiveKeeper })} />
          : view === 'room' && selectedRoom !== undefined
          ? (
            <>
              <OrkestRoomPane key={selectedRoom.roomId} row={selectedRoom} api={api} store={store} runner={runner} focusDispatchId={focus?.roomId === selectedRoom.roomId ? focus.dispatchId : undefined} onConvert={() => { setConverting(true) }} onOpenTask={onOpenTask} />
              <ConvertToTaskDialog open={converting} row={selectedRoom} api={api} onClose={() => { setConverting(false) }} onDone={onConverted} />
            </>
          )
          : <div style={stateBox}><span>{ROOM_LIST_COPY.pick}</span></div>}
      </main>
    </div>
  )
}
