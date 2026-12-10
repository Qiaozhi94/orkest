/**
 * F014 T027（spec FR-016；基线 VS-60）：会话提示行——「会话较长 · N%」+「换新会话」确认卡 / 正在写交接摘要… / 下次派工将换新会话 · 撤销。提示不阻止派工，系统从不自动换会话。
 * Room 成员卡与运行时进程行共用。
 * @module @qiaozhi/orkest-core-ui/client/views/session-note
 */
import { useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'

import { isRejection } from '../data/api.ts'
import type { CoreApi } from '../data/api.ts'
import { ROTATE_BUSY_TITLE, ROTATE_CONFIRM, ROTATION_CANCELLED_TEXT, ROTATION_PENDING_TEXT, SUMMARY_WRITING_TEXT } from './session-note-model.ts'
import type { SessionNote } from './session-note-model.ts'
import { greyed, muted, T } from './styles.ts'
import { randomId } from '../random-id.ts'

export function SessionNoteRow({ note, api, roomId, participantId }: { note: SessionNote; api: CoreApi; roomId: string; participantId: string }) {
  const [confirming, setConfirming] = useState(false)
  const [message, setMessage] = useState<string | undefined>()
  const [running, setRunning] = useState(false)
  const run = (work: Promise<unknown>, done?: string): void => {
    setRunning(true)
    setMessage(undefined)
    work.then(
      r => { setMessage(isRejection(r) ? r.message : done); setConfirming(false) },
      (e: unknown) => { setMessage(e instanceof Error ? e.message : String(e)) },
    ).finally(() => { setRunning(false) })
  }
  return (
    <div data-session-note={note.kind} style={{ ...muted, display: 'flex', flexDirection: 'column', gap: 4 }}>
      {note.kind === 'writing' && <span>{SUMMARY_WRITING_TEXT}</span>}
      {note.kind === 'pending' && (
        <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
          {ROTATION_PENDING_TEXT} ·
          <button type="button" data-session-cancel="" disabled={running} onClick={() => { run(api.cancelSessionRotation({ roomId, participantId }), ROTATION_CANCELLED_TEXT) }} style={{ background: 'none', border: 'none', padding: 0, color: T.brand, cursor: 'pointer' }}>撤销</button>
        </span>
      )}
      {note.kind === 'long' && (
        <span style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}>
          <span title={note.title} style={{ color: T.warnLabel }}>{note.text}</span>
          <Button size="sm" variant="outline" data-session-rotate="" aria-disabled={note.busy} title={note.busy ? ROTATE_BUSY_TITLE : undefined} style={note.busy ? greyed : undefined}
            onClick={() => { if (note.busy) setMessage(ROTATE_BUSY_TITLE); else setConfirming(true) }}>换新会话</Button>
        </span>
      )}
      {confirming && (
        <div data-session-confirm="" style={{ border: `1px solid ${T.border}`, borderRadius: 8, padding: '8px 12px', background: T.layer1, color: T.label, display: 'flex', flexDirection: 'column', gap: 4 }}>
          <strong>{ROTATE_CONFIRM.title}</strong>
          <span>{ROTATE_CONFIRM.body}</span>
          <span style={muted}>{ROTATE_CONFIRM.safety}</span>
          <span style={{ display: 'flex', gap: 8, marginTop: 4 }}>
            <Button size="sm" data-session-confirm-ok="" disabled={running} onClick={() => { run(api.rotateMemberSession({ roomId, participantId, idempotencyKey: randomId() })) }}>{ROTATE_CONFIRM.ok}</Button>
            <Button size="sm" variant="outline" onClick={() => { setConfirming(false) }}>{ROTATE_CONFIRM.cancel}</Button>
          </span>
        </div>
      )}
      {message !== undefined && <span role="status" data-session-message="">{message}</span>}
    </div>
  )
}
