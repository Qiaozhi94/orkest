/**
 * BUG-20261121002 —— 会话面左栏的一行，抽成 `memo` 组件：dsh 会话目录连发快照、工作台根部重渲染时，
 * 显示内容没变的行不重画（比较口径见 `surface-model.ts` 的 `sameThreadRowInput`）。动作句柄经稳定的 ref 传入，
 * 行里点击时现取最新的闭包，所以它们不进比较、也不会因每次渲染新建而让 memo 失效。
 * @module @qiaozhi/orkest-core-ui/client/views/threads/thread-row
 */
import { memo } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'

import { ThreadRowMenu, ThreadRowRename } from './thread-row-menu.tsx'
import { WorkbenchIcon } from '../workbench-icon.tsx'
import { agoText } from '../../copy.ts'
import { T } from '../styles.ts'
import { rowControlsOf, sameThreadRowInput } from './surface-model.ts'
import type { ThreadRowInput } from './surface-model.ts'
import { RAIL_HOVER_ATTR, RAIL_ROW_ATTR } from '../rail/rail-hover.ts'
import { THREAD_ARCHIVE_RESTORE } from '../rail/thread-rail-model.ts'
import type { ThreadRailRow } from '../rail/thread-rail-model.ts'

/** 行上的动作（由会话面每次渲染写进 ref；行在事件里现取）。 */
export interface ThreadRowActions {
  readonly select: (key: string) => void
  readonly pin: (row: ThreadRailRow) => void
  readonly archive: (row: ThreadRailRow) => void
  readonly startRename: (key: string) => void
  readonly endRename: () => void
  readonly saveRename: (key: string, next: string) => Promise<string | undefined>
  readonly restore: (row: ThreadRailRow) => void
}

export interface ThreadRowProps extends ThreadRowInput {
  readonly actions: { readonly current: ThreadRowActions }
}

function ThreadRowView({ row: r, current, renaming, error, sort, nativePin, actions }: ThreadRowProps) {
  const controls = rowControlsOf(r, { nativePin })
  const native = r.kind === 'native'
  const rowAttr = native ? { 'data-native-row': r.key, 'data-thread-row': r.key } : { 'data-room-row': r.key, 'data-thread-row': r.key, 'data-room-ended': r.ended === true ? 'true' : undefined }
  const tail = native
    ? `${r.running === true ? ' · 运行中' : ''}${r.archived ? ' · 已归档' : ''}${sort === 'created' && r.createdAt === undefined ? ' · 创建时间未知' : ''}`
    : `${r.stateLabel === undefined ? '' : ` · ${r.stateLabel}`}${r.archiveReason === undefined ? '' : ` · ${r.archiveReason === 'both' ? '会话与任务都已归档' : r.archiveReason === 'task' ? '随任务归档' : '会话已归档'}`}`
  return (
    <div {...{ [RAIL_ROW_ATTR]: '' }} className="task-list-row">
      {!native && renaming
        ? <ThreadRowRename rowKey={r.key} title={r.title} onDone={() => { actions.current.endRename() }}
            onSave={next => actions.current.saveRename(r.key, next)} />
        : (
      <button type="button" {...rowAttr} aria-current={current ? 'true' : undefined} onClick={() => { actions.current.select(r.key) }}
        className={`plain entry room-entry${current ? ' selected' : ''}`}>
        <span className={`room-status${r.running ? ' blue running' : r.ended ? ' green' : ''}`}>
          <WorkbenchIcon name={r.archived ? 'archive' : r.running ? 'spinner' : r.ended ? 'done' : 'chat'} />
        </span>
        <span className="entry-copy">
          <strong>{r.title}</strong>
          <small title={`${r.subtitle}${tail}`}>{native ? r.subtitle : `${r.projectTitle ?? '未归属'} · ${agoText(r.lastActivityAt)}`}{tail}</small>
        </span>
      </button>
        )}
      <ThreadRowMenu rowKey={r.key} native={native} pinned={r.pinned} controls={controls}
        onPin={() => { actions.current.pin(r) }}
        onArchive={() => { actions.current.archive(r) }}
        {...(native || r.archiveReason !== undefined ? {} : { onRename: () => { actions.current.startRename(r.key) } })} />
      {controls.restore !== undefined && <Button size="sm" variant="ghost" data-room-restore={r.key} {...{ [RAIL_HOVER_ATTR]: '' }} onClick={() => { actions.current.restore(r) }}>{THREAD_ARCHIVE_RESTORE[controls.restore]}</Button>}
      {error !== undefined && <span role="alert" data-room-row-error={r.key} style={{ flexBasis: '100%', color: T.error, fontSize: 12, padding: '2px 12px' }}>{error}</span>}
    </div>
  )
}

/** 会话面左栏的一行（memo：显示内容与本行界面状态都没变时跳过重画）。 */
export const ThreadRow = memo(ThreadRowView, (a, b) => a.actions === b.actions && sameThreadRowInput(a, b))
