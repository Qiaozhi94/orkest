/**
 * BUG-20261017013：会话列表的行操作与任务列表同一形态——行尾 `•••` 菜单（dsh `Menu`），不再在行上常显 📌 与「归档」按钮。
 * 菜单项保留原数据锚点（`data-room-pin` / `data-native-pin` / `data-room-archive` / `data-native-archive`）。
 * 归档视图里的「恢复」仍是行上按钮（与任务列表归档视图的「取消归档」一致），不在本菜单。
 * @module @qiaozhi/orkest-core-ui/client/views/threads/thread-row-menu
 */
import { useState } from 'react'
import type { FormEvent } from 'react'
import { Button, Menu } from '@deepseek-ai/dsh-client-ui-primitives'
import type { MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives'

import { T } from '../styles.ts'
import type { RowControls } from './surface-model.ts'

export function ThreadRowMenu({ rowKey, native, pinned, controls, onPin, onArchive, onRename }: {
  rowKey: string; native: boolean; pinned: boolean; controls: RowControls
  onPin: () => void; onArchive: () => void
  /** Orkest 会话的就地改名（与任务列表行菜单的「重命名」一致）；缺省不给这一项。 */
  onRename?: () => void
}) {
  const [open, setOpen] = useState(false)
  const items: MenuEntry[] = []
  if (controls.pin !== 'none') {
    items.push({ id: 'pin', disabled: controls.pin === 'unavailable', label: <span {...{ [native ? 'data-native-pin' : 'data-room-pin']: rowKey }}>{pinned ? '取消置顶' : '置顶'}</span> })
  }
  if (onRename !== undefined) items.push({ id: 'rename', label: <span data-room-rename-item={rowKey}>重命名</span> })
  if (controls.archive) items.push({ id: 'archive', label: <span {...{ [native ? 'data-native-archive' : 'data-room-archive']: rowKey }}>归档</span> })
  if (items.length === 0) return null
  return (
    <span data-thread-menu={rowKey} style={{ alignSelf: 'center' }}>
      <Menu open={open} align="end" portal items={items} onClose={() => { setOpen(false) }}
        onSelect={id => { setOpen(false); if (id === 'pin') onPin(); else if (id === 'archive') onArchive(); else if (id === 'rename') onRename?.() }}
        anchor={<Button size="sm" variant="ghost" aria-label="会话操作" aria-expanded={open} data-thread-menu-toggle={rowKey} onClick={() => { setOpen(!open) }}>•••</Button>} />
    </span>
  )
}

/** 会话行就地改名：回车保存、Esc 取消；空标题不提交（同任务列表的 `RenameInput`）。 */
export function ThreadRowRename({ rowKey, title, onSave, onDone }: { rowKey: string; title: string; onSave: (next: string) => Promise<string | undefined>; onDone: () => void }) {
  const [value, setValue] = useState(title)
  const [error, setError] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const submit = (e: FormEvent): void => {
    e.preventDefault()
    const next = value.trim()
    if (next === '' || next === title) { onDone(); return }
    setBusy(true)
    onSave(next).then(err => { setBusy(false); if (err === undefined) onDone(); else setError(err) }, (x: unknown) => { setBusy(false); setError(x instanceof Error ? x.message : String(x)) })
  }
  return (
    <form data-room-rename-row={rowKey} onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '6px 12px', flex: '1 1 0' }}>
      <input aria-label="会话名称" value={value} autoFocus disabled={busy} onChange={e => { setValue(e.target.value) }} onKeyDown={e => { if (e.key === 'Escape') onDone() }}
        style={{ font: 'inherit', padding: 4, borderRadius: 6, border: `1px solid ${T.border2}`, background: T.bg, color: T.label }} />
      {error !== undefined && <span role="alert" style={{ color: T.error, fontSize: 12 }}>重命名失败：{error}</span>}
    </form>
  )
}
