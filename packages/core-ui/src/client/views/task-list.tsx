import { useTaskKeyDisplay } from '../settings/task-key-display.ts'
import { useShortcutHint } from './use-shortcut.ts'
/**
 * F038 T011（`FR-001` / `FR-002` / `FR-004` / `UX-001` / `UX-002`）—— 任务面左栏（`RailPane` 三段）：
 * 动作行、项目筛选和排序、置顶 / 最近 / 已关闭。按项目分组仍由原模型提供。
 * 置顶是唯一标记、无「收藏」；排序（更新时间 / 创建时间）按面记在本机；行菜单给置顶与归档 / 恢复。
 * 加载 / 空 / 错误三态沿用既有文案与标记。
 * @module @qiaozhi/orkest-core-ui/client/views/task-list
 */
import { ShortcutHint } from './shortcut-hint.tsx'
import { useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { WorkbenchIcon } from './workbench-icon.tsx'
import { Button, Menu } from '@deepseek-ai/dsh-client-ui-primitives'
import type { RoomListRow, TaskListRow } from '@qiaozhi/orkest-core-service/types'

import { agoText, TASK_STATUS_COPY } from '../copy.ts'
import { taskAttention } from './open-task.ts'
import type { WorkbenchState, WorkbenchStore } from '../data/store.ts'
import type { CoreApi, ProjectsApi } from '../data/api.ts'
import { isRejection } from '../data/api.ts'
import { matchesProjectScope, navigationState } from '../navigation-state.ts'
import { pendingCountsOf } from './out-of-scope-model.ts'
import { OutOfScopePending } from './out-of-scope-pending.tsx'
import type { useTaskInbox } from './out-of-scope-pending.tsx'
import type { PendingRequestItem } from './out-of-scope-pending.tsx'
import { ProjectScopeBar } from './project-scope-bar.tsx'
import { WindDownDialog } from './task/wind-down-dialog.tsx'
import { ApprovalBatchAllBar } from './approval-batch.tsx'
import { RailPane } from './rail/rail-pane.tsx'
import { RAIL_HOVER_ATTR, RAIL_ROW_ATTR } from './rail/rail-hover.ts'
import { readRailSort, writeRailSort } from './rail/rail-view-state.ts'
import type { TaskSort } from './rail/task-rail-model.ts'
import { taskListingModel } from './rail/task-rail-model.ts'
import { muted, stateBox, T } from './styles.ts'
import { RenameInput, RowMenu } from './task-row-menu.tsx'
import { randomId } from '../random-id.ts'

const statusIcons = {
  not_dispatched: ['clock', ''], running: ['spinner', 'blue running'], completed: ['done', 'green'],
  failed: ['alert', 'red'], unknown: ['alert', 'amber'], waiting_input: ['spinner', 'blue running'], waiting_approval: ['spinner', 'blue running'],
} as const

export function TaskStatus({ row }: { row: TaskListRow }) {
  const closed = row.lifecycle !== 'open'
  const [icon, tone] = closed ? ['archive', ''] as const : statusIcons[row.status]
  const label = closed ? (row.lifecycle === 'closed' ? '已关闭' : '已归档') : TASK_STATUS_COPY[row.status]
  return <span className={`room-status ${tone}`} data-signal={row.needsAttention && row.status !== 'failed' ? 'attention' : 'status'}
    data-task-archived={row.lifecycle === 'archived' ? '' : undefined} role="img" aria-label={label} title={label}><WorkbenchIcon name={icon} /></span>
}

function PendingStatus({ row, count }: { row: TaskListRow; count: number }) {
  if (!row.needsAttention || row.lifecycle !== 'open' || (row.status !== 'waiting_input' && row.status !== 'waiting_approval')) return null
  const label = count > 0 ? `${count} 项待处理` : TASK_STATUS_COPY[row.status]
  const icon = row.status === 'waiting_input' ? 'chat' : 'shield'
  return <span className="room-status amber" role="img" aria-label={label} title={label}>
    <WorkbenchIcon name={icon} />{count > 1 && count}
  </span>
}

function Row({ row, count, active, store, onArchive, onOpenRow, error, showKey }: { count: number; showKey: boolean; row: TaskListRow; active: boolean; store: WorkbenchStore; onArchive: () => void; onOpenRow?: (row: TaskListRow) => void; error?: string }) {
  const [renaming, setRenaming] = useState(false)
  const open = (): void => {
    if (row.roomId === undefined) return
    if (onOpenRow !== undefined) { onOpenRow(row); return }
    store.select({ taskId: row.taskId, roomId: row.roomId, ...taskAttention(row) })
  }
  if (renaming) return <div style={{ display: 'flex', background: active ? T.activeBg : 'transparent' }}><RenameInput row={row} store={store} onDone={() => { setRenaming(false) }} /></div>
  return (
    <div {...{ [RAIL_ROW_ATTR]: '' }} className="task-list-row">
      <button
        type="button" data-task-row={row.taskId} data-pinned={row.pinned ? 'true' : 'false'} data-status={row.status} data-attention={row.needsAttention ? 'true' : 'false'} aria-current={active ? 'true' : undefined}
        onClick={open} className={`plain entry room-entry${active ? ' selected' : ''}`}
      >
        <TaskStatus row={row} />
        <span className="entry-copy">
          <strong>{row.title}</strong>
          <small>{showKey && row.key !== undefined ? <span data-task-key="">{row.key}</span> : TASK_STATUS_COPY[row.status]} · {agoText(row.lastActivityAt)}</small>
        </span>
        <PendingStatus row={row} count={count} />
      </button>
      {row.lifecycle === 'archived' && <Button size="sm" variant="ghost" data-task-restore={row.taskId} {...{ [RAIL_HOVER_ATTR]: '' }} aria-label="取消归档" onClick={onArchive}>取消归档</Button>}
      <RowMenu row={row} store={store} onRename={() => { setRenaming(true) }} onArchive={onArchive} />
      {error !== undefined && <span role="alert" data-task-row-error={row.taskId} style={{ color: T.error, fontSize: 12, padding: '2px 12px' }}>{error}</span>}
    </div>
  )
}

export function TaskList({ state, store, api, projects, rooms, inbox, archived: controlledArchived, onArchivedChange, onSearch, onNewTask, onOpenRow, onOpenOutOfScope, hideActive, narrow, onDismiss }: {
  state: WorkbenchState; store: WorkbenchStore; api?: CoreApi; projects?: ProjectsApi; rooms?: readonly RoomListRow[]
  inbox: ReturnType<typeof useTaskInbox>; archived?: boolean; onArchivedChange?: (next: boolean) => void; onSearch?: () => void; onNewTask?: () => void; onOpenRow?: (row: TaskListRow) => void; onOpenOutOfScope?: (item: PendingRequestItem) => void; hideActive?: boolean; narrow?: boolean; onDismiss?: () => void
}) {
  const showKey = useTaskKeyDisplay()
  const nav = useSyncExternalStore(navigationState.subscribe, navigationState.get)
  const newHint = useShortcutHint('new'), searchHint = useShortcutHint('search')
  const [sort, setSort] = useState<TaskSort>(() => readRailSort('task'))
  const [localArchived, setLocalArchived] = useState(false)
  const archived = controlledArchived ?? localArchived
  const setArchived = (next: boolean): void => {
    if (onArchivedChange !== undefined) onArchivedChange(next)
    else setLocalArchived(next)
  }
  const [sortOpen, setSortOpen] = useState(false)
  const [archiving, setArchiving] = useState<TaskListRow | undefined>()
  const [archiveError, setArchiveError] = useState<{ readonly id: string; readonly message: string } | undefined>()
  const list = state.taskList
  const rawAll = list.status === 'ready' ? list.value : []
  const all = rawAll.filter(r => matchesProjectScope(r.projectId, nav.scope))
  const counts = pendingCountsOf(inbox.streamStatus === 'live' ? inbox.entries : [], all)
  const [byProject, setByProject] = useState(false)
  const model = taskListingModel(all, { sort, archived, byProject })
  const chooseSort = (next: TaskSort): void => { setSort(next); writeRailSort('task', next) }
  const archiveOrRestore = (row: TaskListRow): void => {
    setArchiveError(undefined)
    if (row.lifecycle !== 'archived') { setArchiving(row); return }
    api?.restoreTask(row.taskId, randomId()).then(r => { if (isRejection(r)) setArchiveError({ id: row.taskId, message: r.message }) }, (e: unknown) => { setArchiveError({ id: row.taskId, message: e instanceof Error ? e.message : String(e) }) })
  }
  const toggleArchive = (): void => { setArchived(!archived) }

  const actions = (
    <>
      <button type="button" className="dsh-btn dsh-btn--ghost dsh-btn--icon-sm" title={searchHint.title} aria-label="搜索" aria-keyshortcuts={searchHint['aria-keyshortcuts']} data-rail-search="" onClick={() => { onSearch?.() }}><WorkbenchIcon name="search" />{narrow === true ? null : <ShortcutHint hint={searchHint} />}</button>
      <button type="button" className="dsh-btn dsh-btn--ghost dsh-btn--icon-sm" title={newHint.title} aria-keyshortcuts={newHint['aria-keyshortcuts']} data-task-new="" aria-label="新建任务" onClick={() => { onNewTask?.() }}><WorkbenchIcon name="plus" />{narrow === true ? null : <ShortcutHint hint={newHint} />}</button>
      {onDismiss && <button type="button" className="dsh-btn dsh-btn--ghost dsh-btn--icon-sm" aria-label="关闭列表" title="关闭列表" onClick={onDismiss}><WorkbenchIcon name="close" /></button>}
    </>
  )
  const viewRow: ReactNode = (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 4, flex: 'none' }}>
        <Menu
          open={sortOpen} align="end" portal onClose={() => { setSortOpen(false) }} onSelect={id => { if (id === 'group') setByProject(!byProject); else chooseSort(id as TaskSort); setSortOpen(false) }}
          items={[{ id: 'updated', label: `最近活动${sort === 'updated' ? ' ✓' : ''}` }, { id: 'name', label: `按名称${sort === 'name' ? ' ✓' : ''}` },
            { id: 'created', label: `创建时间${sort === 'created' ? ' ✓' : ''}` },
            { id: 'group', label: `按项目分组${byProject ? ' ✓' : ''}` }]}
          anchor={<button type="button" className="dsh-btn dsh-btn--ghost dsh-btn--icon-sm" aria-label="排序" title="排序" aria-pressed={sort === 'name'} data-rail-sort="" aria-expanded={sortOpen} onClick={() => { setSortOpen(!sortOpen) }}><WorkbenchIcon name="filter" /></button>}
        />
        <button type="button" className="dsh-btn dsh-btn--ghost dsh-btn--icon-sm" aria-label={archived ? '返回任务列表' : '归档'} aria-pressed={archived}
          title={model.archiveHeader ?? '归档'} data-rail-archive="" data-rail-archive-back={archived ? '' : undefined} onClick={toggleArchive}><WorkbenchIcon name="archive" /></button>
      </div>
    )
  const renderRow = (row: TaskListRow): ReactNode => <Row key={row.taskId} count={counts.get(row.taskId) ?? 0} showKey={showKey} row={row} active={hideActive !== true && state.selection?.taskId === row.taskId} store={store} {...(onOpenRow === undefined ? {} : { onOpenRow })} onArchive={() => { archiveOrRestore(row) }} {...(archiveError?.id === row.taskId ? { error: archiveError.message } : {})} />

  const stateNode: ReactNode = list.status === 'loading'
    ? (
      <div data-list-state="loading" aria-busy="true" style={{ ...stateBox, gap: 10 }}>
        {[80, 55, 70, 45].map(w => <span key={w} style={{ display: 'block', height: 12, width: `${w}%`, borderRadius: 4, background: T.skeleton }} />)}
        <span style={muted}>正在读取任务…</span>
      </div>
    )
    : list.status === 'error'
      ? (
        <div data-list-state="error" role="alert" style={stateBox}>
          <strong style={{ color: T.label }}>⚠ 读不到任务</strong>
          <span>任务推送中断，可以手动重试</span>
          <span style={muted}>{list.message}</span>
          <Button size="sm" variant="outline" onClick={() => { store.retryTaskList() }}>重试</Button>
        </div>
      )
      : null
  const empty = list.status === 'ready' && !all.some(row => (row.lifecycle === 'archived') === archived)
  const sections = list.status !== 'ready'
    ? [{ key: 'state', title: '', rows: stateNode }]
    : empty
      ? [{ key: 'empty', title: '', rows: <div className="empty" data-issue-first={archived ? undefined : ''} data-rail-empty="">
          没有匹配结果<button type="button" className="dsh-btn dsh-btn--outline dsh-btn--sm" onClick={() => { navigationState.setScope('all') }}>清除筛选</button>
        </div> }]
      : model.sections.map(s => ({ key: s.key, title: archived ? '已归档' : s.title, rows: s.rows.map(renderRow), empty: s.empty }))

  return (
    <>
      {nav.returnFallbackNotice !== undefined && (
        <div role="status" data-return-fallback-notice="" style={{ margin: '4px 10px', padding: '6px 8px', borderRadius: 6, border: `1px solid ${T.border2}`, background: T.warnBg, color: T.warnLabel, fontSize: 12, display: 'flex', justifyContent: 'space-between', gap: 6 }}>
          <span>{nav.returnFallbackNotice}</span>
          <button type="button" onClick={() => { navigationState.setReturnFallbackNotice(undefined) }} style={{ border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer', font: 'inherit' }}>×</button>
        </div>
      )}
      {onOpenOutOfScope !== undefined && <OutOfScopePending key={nav.scope} {...inbox} tasks={rawAll} {...(rooms === undefined ? {} : { rooms })} onOpenItem={onOpenOutOfScope} />}
      <RailPane face="task" archived={archived} actions={actions} scope={<ProjectScopeBar projects={projects} listing />} viewRow={viewRow} sections={sections} />
      {/* BUG-20261004005：推送断开、自动重连中——保留上一次的列表，只加一行说明。 */}
      {list.status === 'ready' && state.reconnecting.taskList && (
        <div data-list-state="reconnecting" role="status" style={{ ...muted, padding: '6px 12px' }}>正在重新连接…</div>
      )}
      {api !== undefined && archiving !== undefined && (
        <WindDownDialog open api={api} scope={{ taskId: archiving.taskId }} action="archive" label={archiving.title} onClose={() => { setArchiving(undefined) }} onDone={() => undefined} />
      )}
      {/* F018-CODE-005 / F056-CODE-001：跨任务批量回复（严格限定在当前项目范围的可见任务内） */}
      {api !== undefined && <ApprovalBatchAllBar rows={all} scopeKey={nav.scope} api={api} store={store} />}
    </>
  )
}
