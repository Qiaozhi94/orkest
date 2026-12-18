/**
 * F011 T027 / T028（`UX-004`；基线 `VS-07` 任务头 `•••` 菜单与生命周期标记）——任务头菜单：改目标（切到概览就地编辑）、
 * 关闭任务… / 重新打开、归档… / 恢复（回到…）。关闭、归档走先停再关确认框；重新打开 / 恢复直接调用（每次一个新幂等键）。
 * 正在关闭时菜单置灰、任务头写「正在关闭…」。不提供删除。
 * @module @qiaozhi/orkest-core-ui/client/views/task/task-menu
 */
import { useState } from 'react'
import { WorkbenchIcon } from '../workbench-icon.tsx'
import { Menu } from '@deepseek-ai/dsh-client-ui-primitives'
import type { RoomView } from '@qiaozhi/orkest-core-service/types'

import type { CoreApi } from '../../data/api.ts'
import { isRejection } from '../../data/api.ts'
import { T } from '../styles.ts'
import { taskMenuOf } from './lifecycle-model.ts'
import type { TaskMenuId } from './lifecycle-model.ts'
import { WindDownDialog } from './wind-down-dialog.tsx'
import { randomId } from '../../random-id.ts'

const newKey = (): string => randomId()

export function TaskMenu({ taskId, label, view, api, onEditGoal, onVerdict }: {
  taskId: string; label: string; view: RoomView
  api: Pick<CoreApi, 'previewWindDown' | 'closeTask' | 'archiveTask' | 'endRoom' | 'reopenTask' | 'restoreTask'>
  onEditGoal: () => void
  onVerdict?: (() => void) | undefined
}) {
  const [open, setOpen] = useState(false)
  const [dialog, setDialog] = useState<'close' | 'archive' | undefined>()
  const [error, setError] = useState<string | undefined>()
  const lifecycle = view.taskLifecycle
  if (lifecycle === undefined) return null
  const closing = view.closing !== undefined
  const select = (id: string): void => {
    setOpen(false)
    setError(undefined)
    if (id === 'verdict') { onVerdict?.(); return }
    const action = id as TaskMenuId
    if (action === 'goal') { onEditGoal(); return }
    if (action === 'close' || action === 'archive') { setDialog(action); return }
    const call = action === 'reopen' ? api.reopenTask(taskId, newKey()) : api.restoreTask(taskId, newKey())
    call.then(r => { if (isRejection(r)) setError(r.message) }, (e: unknown) => { setError(e instanceof Error ? e.message : String(e)) })
  }
  return (
    <span data-task-menu="" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
      {closing && <b data-task-lifecycle-badge="closing" style={{ fontSize: 11, color: T.warnLabel }}>正在关闭…</b>}
      <Menu open={open} align="end" portal onClose={() => { setOpen(false) }} onSelect={select}
        items={[
          ...(onVerdict && lifecycle.lifecycle === 'open' ? [{ id: 'verdict', disabled: closing, label: <span data-task-menu-item="verdict">记录人工结论</span> }] : []),
          ...taskMenuOf(lifecycle, closing).map(e => ({ id: e.id, disabled: e.disabled, label: <span data-task-menu-item={e.id}>{e.label}</span> })),
        ]}
        anchor={<button type="button" className="dsh-btn dsh-btn--ghost dsh-btn--icon-sm" title="更多操作" aria-label="任务操作" aria-expanded={open} data-task-menu-toggle="" onClick={() => { setOpen(!open) }}><WorkbenchIcon name="more" /></button>} />
      {error !== undefined && <span role="alert" style={{ color: T.error, fontSize: 12 }}>{error}</span>}
      {dialog !== undefined && (
        <WindDownDialog open api={api} scope={{ taskId }} action={dialog} label={label} onClose={() => { setDialog(undefined) }} onDone={() => undefined} />
      )}
    </span>
  )
}
