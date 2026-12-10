/**
 * F033 T027（`FR-009`、`UX-002`）—— 任务行菜单：dsh `Menu`，六项按基线顺序；重命名就地改标题（`orkestTasks.setTitle`）。
 * 置灰项写明归属、点击零请求（`Menu` 对 disabled 行不回调 onSelect）。
 * @module @qiaozhi/orkest-core-ui/client/views/task-row-menu
 */
import { useState } from 'react'
import { Button, Menu } from '@deepseek-ai/dsh-client-ui-primitives'
import type { MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives'
import type { TaskListRow } from '@qiaozhi/orkest-core-service/types'

import { isRejection } from '../data/api.ts'
import type { WorkbenchStore } from '../data/store.ts'
import { T } from './styles.ts'
import { rowMenuOf, type RowMenuAction } from './task/row-menu-model.ts'
import { pinnedToggleOf } from './rail/task-rail-model.ts'

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e))

function entriesOf(row: TaskListRow): MenuEntry[] {
  const out: MenuEntry[] = []
  for (const e of rowMenuOf(row)) {
    if (e.separatorBefore === true) out.push({ type: 'separator', id: `sep-${e.id}` })
    out.push({
      id: e.id,
      disabled: e.disabledReason !== undefined,
      ...(e.danger === true ? { danger: true } : {}),
      label: (
        <span data-row-menu-item={e.id} data-disabled={e.disabledReason !== undefined ? 'true' : undefined} title={e.disabledReason}>
          {e.label}
          {e.disabledReason !== undefined && <small style={{ display: 'block', color: T.tertiary }}>{e.disabledReason}</small>}
        </span>
      ),
    })
  }
  return out
}

export function RowMenu({ row, store, onRename, onArchive }: { row: TaskListRow; store: WorkbenchStore; onRename: () => void; onArchive?: () => void }) {
  const [open, setOpen] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const select = (id: string): void => {
    const action = id as RowMenuAction
    setOpen(false)
    if (action === 'rename') { onRename(); return }
    if (action === 'archive') { onArchive?.(); return }
    if (action !== 'pinned') return
    store.setFlags(row.taskId, pinnedToggleOf(row).flags).then(out => {
      setError(isRejection(out) ? out.message : undefined)
    }, (e: unknown) => { setError(errorText(e)) })
  }
  return (
    <span data-row-menu={row.taskId} style={{ position: 'relative', alignSelf: 'center' }}>
      <Menu
        open={open} align="end" portal items={entriesOf(row)} onSelect={select} onClose={() => { setOpen(false) }}
        anchor={<Button size="sm" variant="ghost" aria-label="任务操作" aria-expanded={open} onClick={() => { setOpen(!open) }}>•••</Button>}
      />
      {error !== undefined && <span role="alert" style={{ color: T.error, fontSize: 12 }}>{error}</span>}
    </span>
  )
}

/** 就地重命名：回车保存、Esc 取消；清空保存 = 回退到目标首行。 */
export function RenameInput({ row, store, onDone }: { row: TaskListRow; store: WorkbenchStore; onDone: () => void }) {
  const [value, setValue] = useState(row.title)
  const [error, setError] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const save = (): void => {
    setBusy(true)
    store.setTitle(row.taskId, value).then(out => {
      setBusy(false)
      if (isRejection(out)) setError(out.message)
      else onDone()
    }, (e: unknown) => { setBusy(false); setError(errorText(e)) })
  }
  return (
    <form data-rename={row.taskId} style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '6px 12px', flex: '1 1 0' }} onSubmit={e => { e.preventDefault(); save() }}>
      <input
        aria-label="任务标题" value={value} autoFocus disabled={busy} placeholder="留空 = 用目标首行"
        style={{ font: 'inherit', padding: 4, borderRadius: 6, border: `1px solid ${T.border2}`, background: T.bg, color: T.label }}
        onChange={e => { setValue(e.target.value) }}
        onKeyDown={e => { if (e.key === 'Escape') onDone() }}
      />
      {error !== undefined && <span role="alert" style={{ color: T.error, fontSize: 12 }}>重命名失败：{error}</span>}
    </form>
  )
}
