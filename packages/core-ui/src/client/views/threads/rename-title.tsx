/**
 * F011（FR-006 / FR-012）—— 会话头部的就地重命名：点「重命名」变输入框，回车或「保存」提交，Esc 或「取消」放弃；空标题不提交。
 * 会话面的 Orkest 会话（`renameRoom`）与 dsh 原生会话（`sessions.using → binding.session.rename`）共用。
 * @module @qiaozhi/orkest-core-ui/client/views/threads/rename-title
 */
import { useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'

import { T } from '../styles.ts'

export function RenameTitle({ title, onRename, attr }: { title: string; onRename: (next: string) => Promise<string | undefined>; attr: string }) {
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(title)
  const [error, setError] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const submit = (): void => {
    const next = text.trim()
    if (next === '' || next === title) { setEditing(false); return }
    setBusy(true)
    onRename(next).then(err => { if (err === undefined) { setEditing(false); setError(undefined) } else setError(err) }, (e: unknown) => { setError(e instanceof Error ? e.message : String(e)) })
      .finally(() => { setBusy(false) })
  }
  if (!editing && attr === 'room') return (
    <button type="button" className="plain" data-room-rename="" title="重命名" style={{ font: 'inherit', color: 'inherit', textAlign: 'left' }}
      onClick={() => { setText(title); setEditing(true) }}><span data-room-name="">{title}</span></button>
  )
  if (!editing) {
    return (
      <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
        <strong data-room-name="" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{title}</strong>
        <span style={{ flexShrink: 0, whiteSpace: 'nowrap' }}>
          <Button size="sm" variant="ghost" {...{ [`data-${attr}-rename`]: '' }} onClick={() => { setText(title); setEditing(true) }}>重命名</Button>
        </span>
      </span>
    )
  }
  return (
    <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
      <input aria-label="会话名称" {...{ [`data-${attr}-rename-input`]: '' }} value={text} autoFocus disabled={busy}
        onChange={e => { setText(e.target.value) }}
        onKeyDown={e => { if (e.key === 'Enter') submit(); if (e.key === 'Escape') setEditing(false) }}
        style={{ flex: '1 1 0', minWidth: 0, font: 'inherit', padding: '2px 6px', borderRadius: 6, border: `1px solid ${T.border2}`, background: T.bg, color: T.label }} />
      <Button size="sm" variant="primary" disabled={busy} onClick={submit}>保存</Button>
      <Button size="sm" disabled={busy} onClick={() => { setEditing(false) }}>取消</Button>
      {error !== undefined && <small role="alert" style={{ color: T.error }}>{error}</small>}
    </span>
  )
}
