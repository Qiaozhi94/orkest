import { useTaskKeyDisplay } from '../settings/task-key-display.ts'
import { useShortcutHint } from './use-shortcut.ts'
/**
 * F038 T011（`FR-001` / `FR-002` / `FR-004` / `UX-001` / `UX-002`）—— 任务面左栏（`RailPane` 三段）：
 * 动作行（新建任务 / 搜索）→ 视图行（≡ 排序、⊟ 归档；归档视图换成「归档任务 · N ← 返回」）→ 分节列表（置顶 / 任务）。
 * 置顶是唯一标记、无「收藏」；排序（更新时间 / 创建时间）按面记在本机；行菜单给置顶与归档 / 恢复。
 * 加载 / 空 / 错误三态沿用既有文案与标记。
 * @module @qiaozhi/orkest-core-ui/client/views/task-list
 */
import { ShortcutHint } from './shortcut-hint.tsx'
import { useState } from 'react'
import type { ReactNode } from 'react'
import { Button, IconArchiveOutlineRegular, IconChecklistOutlineRegular, IconChevronsUpDownOutlineRegular, IconPlusOutlineRegular, IconSearchOutlineRegular, IconUnarchiveOutlineRegular, Menu, StateDot } from '@deepseek-ai/dsh-client-ui-primitives'
import type { TaskListRow } from '@qiaozhi/orkest-core-service/types'

import { agoText, TASK_STATUS_COPY, TASK_STATUS_DOT } from '../copy.ts'
import type { WorkbenchState, WorkbenchStore } from '../data/store.ts'
import type { CoreApi } from '../data/api.ts'
import { isRejection } from '../data/api.ts'
import { WindDownDialog } from './task/wind-down-dialog.tsx'
import { ApprovalBatchAllBar } from './approval-batch.tsx'
import { RailPane } from './rail/rail-pane.tsx'
import { RAIL_HOVER_ATTR, RAIL_ROW_ATTR } from './rail/rail-hover.ts'
import { readRailSort, writeRailSort } from './rail/rail-view-state.ts'
import type { RailSort } from './rail/rail-view-state.ts'
import { taskRailModel } from './rail/task-rail-model.ts'
import { muted, stateBox, T } from './styles.ts'
import { RenameInput, RowMenu } from './task-row-menu.tsx'
import { randomId } from '../random-id.ts'

/** 行首信号：需要介入 = 黄点（基线 `.signal.yellow`），失败类状态仍按状态着色（红点）。 */
function signalOf(row: TaskListRow): 'attention' | 'status' {
  return row.needsAttention && row.status !== 'failed' ? 'attention' : 'status'
}

function Row({ row, active, store, onArchive, error, showKey }: { showKey: boolean; row: TaskListRow; active: boolean; store: WorkbenchStore; onArchive: () => void; error?: string }) {
  const [renaming, setRenaming] = useState(false)
  const open = (): void => {
    if (row.roomId === undefined) return
    store.select({ taskId: row.taskId, roomId: row.roomId, ...(row.needsAttention && row.attentionDispatchId !== undefined ? { focusDispatchId: row.attentionDispatchId } : {}) })
  }
  if (renaming) return <div style={{ display: 'flex', background: active ? T.hover : 'transparent' }}><RenameInput row={row} store={store} onDone={() => { setRenaming(false) }} /></div>
  return (
    <div {...{ [RAIL_ROW_ATTR]: '' }} style={{ display: 'flex', alignItems: 'stretch', background: active ? T.hover : 'transparent' }}>
      <button
        type="button" data-task-row={row.taskId} data-pinned={row.pinned ? 'true' : 'false'} data-status={row.status} data-attention={row.needsAttention ? 'true' : 'false'} aria-current={active ? 'true' : undefined}
        onClick={open}
        style={{
          display: 'grid', gridTemplateColumns: '14px 1fr', gap: '2px 8px', alignItems: 'center', width: '100%', textAlign: 'left', padding: '8px 12px',
          flex: '1 1 0', minWidth: 0, border: 'none', background: 'transparent', color: T.label, font: 'inherit', cursor: 'pointer',
        }}
      >
        <span data-signal={signalOf(row)} style={{ display: 'inline-flex' }}><StateDot state={signalOf(row) === 'attention' ? 'warning' : TASK_STATUS_DOT[row.status] ?? 'idle'} /></span>
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {showKey && row.key !== undefined && <span data-task-key="" style={{ color: T.secondary, marginRight: 6 }}>{row.key}</span>}
          {row.title}
          {row.lifecycle === 'archived' && <small data-task-archived="" style={{ ...muted, marginLeft: 6 }}>已归档</small>}
        </span>
        <span />
        {/* BUG-20261017013：副标题不在词中间断行（如「2 分钟 / 前」），放不下整体省略；置顶由「置顶」分节表达，不再用 📌。 */}
        <span style={{ ...muted, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{TASK_STATUS_COPY[row.status] ?? row.status} · {agoText(row.lastActivityAt)}</span>
      </button>
      {row.lifecycle === 'archived' && <Button size="sm" variant="ghost" data-task-restore={row.taskId} {...{ [RAIL_HOVER_ATTR]: '' }} aria-label="取消归档" onClick={onArchive}>取消归档</Button>}
      <RowMenu row={row} store={store} onRename={() => { setRenaming(true) }} onArchive={onArchive} />
      {error !== undefined && <span role="alert" data-task-row-error={row.taskId} style={{ color: T.error, fontSize: 12, padding: '2px 12px' }}>{error}</span>}
    </div>
  )
}

export function TaskList({ state, store, api, onSearch, onNewTask, narrow }: { state: WorkbenchState; store: WorkbenchStore; api?: CoreApi; onSearch?: () => void; onNewTask?: () => void; narrow?: boolean }) {
  const showKey = useTaskKeyDisplay()
  const newHint = useShortcutHint('new'), searchHint = useShortcutHint('search')
  // F038：排序（更新时间 / 创建时间）按面记在本机；归档视图开关在本机不持久化。「新建任务」落到居中新建页（NewEntryPane，主区），不再有弹窗。
  const [sort, setSort] = useState<RailSort>(() => readRailSort('task'))
  const [archived, setArchived] = useState(false)
  const [sortOpen, setSortOpen] = useState(false)
  const [archiving, setArchiving] = useState<TaskListRow | undefined>()
  const [archiveError, setArchiveError] = useState<{ readonly id: string; readonly message: string } | undefined>()
  const list = state.taskList
  const all = list.status === 'ready' ? list.value : []
  const model = taskRailModel(all, { sort, archived })
  const chooseSort = (next: RailSort): void => { setSort(next); writeRailSort('task', next) }
  const archiveOrRestore = (row: TaskListRow): void => {
    setArchiveError(undefined)
    if (row.lifecycle !== 'archived') { setArchiving(row); return }
    api?.restoreTask(row.taskId, randomId()).then(r => { if (isRejection(r)) setArchiveError({ id: row.taskId, message: r.message }) }, (e: unknown) => { setArchiveError({ id: row.taskId, message: e instanceof Error ? e.message : String(e) }) })
  }
  const toggleArchive = (): void => { setArchived(a => !a) }

  const actions = (
    <>
      <Button title={newHint.title} aria-keyshortcuts={newHint['aria-keyshortcuts']} data-task-new="" aria-label="新建任务" variant="ghost" onClick={() => { onNewTask?.() }}><IconPlusOutlineRegular size={14} /> 新建任务 {narrow === true ? null : <ShortcutHint hint={newHint} />}</Button>
      <Button title={searchHint.title} aria-keyshortcuts={searchHint['aria-keyshortcuts']} data-rail-search="" variant="ghost" onClick={() => { onSearch?.() }}><IconSearchOutlineRegular size={14} /> 搜索 {narrow === true ? null : <ShortcutHint hint={searchHint} />}</Button>
    </>
  )
  const viewRow: ReactNode = archived
    ? (
      <div data-rail-archive-header="" style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%' }}>
        <Button size="sm" variant="ghost" data-rail-archive-back="" onClick={toggleArchive}>← 返回</Button>
        <span>{model.archiveHeader}</span>
      </div>
    )
    : (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 4, width: '100%' }}>
        <Menu
          open={sortOpen} align="end" portal onClose={() => { setSortOpen(false) }} onSelect={id => { chooseSort(id as RailSort); setSortOpen(false) }}
          items={[{ id: 'updated', label: `更新时间${sort === 'updated' ? ' ✓' : ''}` }, { id: 'created', label: `创建时间${sort === 'created' ? ' ✓' : ''}` }]}
          anchor={<Button size="sm" variant="ghost" aria-label="排序与筛选" data-rail-sort="" aria-expanded={sortOpen} onClick={() => { setSortOpen(!sortOpen) }}><IconChevronsUpDownOutlineRegular size={16} /></Button>}
        />
        <Button size="sm" variant="ghost" aria-label="归档" aria-pressed={archived} data-rail-archive="" onClick={toggleArchive}>{archived ? <IconUnarchiveOutlineRegular size={16} /> : <IconArchiveOutlineRegular size={16} />}</Button>
      </div>
    )
  const renderRow = (row: TaskListRow): ReactNode => <Row key={row.taskId} showKey={showKey} row={row} active={state.selection?.taskId === row.taskId} store={store} onArchive={() => { archiveOrRestore(row) }} {...(archiveError?.id === row.taskId ? { error: archiveError.message } : {})} />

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
  // BUG-20261031001：新建入口只在动作行（F038 常驻），空态不另放同功能按钮；在分节区居中、淡色图标 + 一行淡色字。
  const firstUse: ReactNode = (
    <div data-issue-first="" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, color: T.caption }}>
      <IconChecklistOutlineRegular size={28} />
      <span style={{ color: T.tertiary, fontSize: 13 }}>还没有任务</span>
    </div>
  )
  const firstUseShown = list.status === 'ready' && !archived && all.length === 0
  const sections = list.status !== 'ready'
    ? [{ key: 'state', title: '', rows: stateNode }]
    : firstUseShown
      ? []
      : model.sections.map(s => ({ key: s.key, title: s.title, rows: s.rows.map(renderRow), empty: s.empty }))

  return (
    <>
      <RailPane face="task" actions={actions} viewRow={viewRow} sections={sections} {...(firstUseShown ? { placeholder: firstUse } : {})} />
      {/* BUG-20261004005：推送断开、自动重连中——保留上一次的列表，只加一行说明。 */}
      {list.status === 'ready' && state.reconnecting.taskList && (
        <div data-list-state="reconnecting" role="status" style={{ ...muted, padding: '6px 12px' }}>正在重新连接…</div>
      )}
      {api !== undefined && archiving !== undefined && (
        <WindDownDialog open api={api} scope={{ taskId: archiving.taskId }} action="archive" label={archiving.title} onClose={() => { setArchiving(undefined) }} onDone={() => undefined} />
      )}
      {/* F018-CODE-005：跨任务批量回复（≥ 2 个任务在等审批时出现） */}
      {api !== undefined && <ApprovalBatchAllBar rows={all} api={api} store={store} />}
    </>
  )
}
