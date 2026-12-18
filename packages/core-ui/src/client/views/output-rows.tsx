/**
 * F015 T015 — Room 派工结果下方的产出行（spec FR-008 / UX-004；基线 §B18 `VS-36`）。
 * 任务会话按 v2.0 在正文后列出文件和版本，类型在标题与辅助名称中。未安装时禁用并显示原因。
 * 独立会话保留产出行和原有的打开说明。
 * @module @qiaozhi/orkest-core-ui/client/views/output-rows
 */
import { createContext, useContext, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PluginCapabilityState } from '@qiaozhi/orkest-contracts'
import type { TaskViewFocus } from '@qiaozhi/orkest-contracts/client'
import type { RoomView } from '@qiaozhi/orkest-core-service/types'

import { WorkbenchIcon } from './workbench-icon.tsx'
import { RoomProcess } from './task/room-style.tsx'
import { outputRowsOf } from './output-row-model.ts'
import { muted, T } from './styles.ts'

/** 工作面提供：Artifact 能力状态、不可用原因与「打开」（切资源 tab 并带 focus）。 */
export interface ArtifactAccess {
  readonly state: PluginCapabilityState
  readonly reason: string
  open(focus: TaskViewFocus): void
}

export const ArtifactAccessContext = createContext<ArtifactAccess>({ state: 'absent', reason: '当前未安装', open: () => {} })

export function OutputRows({ view, dispatchId }: { view: RoomView | undefined; dispatchId: string }) {
  const taskRoom = useContext(RoomProcess) !== undefined
  const access = useContext(ArtifactAccessContext)
  const [note, setNote] = useState<string | undefined>()
  if (view === undefined) return null
  const rows = outputRowsOf(view, dispatchId, access.state)
  if (rows.length === 0) return null
  if (taskRoom) return <div data-output-rows={dispatchId} className="line wrap asset-links">
    {rows.map(r => {
      const open = r.open
      const label = r.title + (r.rev === undefined ? '' : ` · v${r.rev}`)
      const reason = open.kind === 'unavailable' ? `${open.text} · Artifact ${access.reason}` : undefined
      return <span key={r.id} data-output-row={r.id} data-output-state={open.kind}>
        <button type="button" className="plain filelink" data-output-open="" disabled={open.kind === 'unavailable'}
          title={reason ?? `${r.title} · ${r.kind}`} aria-label={`打开 ${label} · ${r.kind}`}
          onClick={() => { if (open.kind === 'focus') access.open(open.focus) }}>
          <WorkbenchIcon name="file" size={14} />{label}
        </button>
        {reason && <small data-output-note="" role="note">{reason}</small>}
      </span>
    })}
  </div>
  return (
    <div data-output-rows={dispatchId} style={{ display: 'flex', flexDirection: 'column', gap: 4, marginLeft: 36, maxWidth: 724 }}>
      {rows.map(r => (
        <div key={r.id} data-output-row={r.id} data-output-state={r.open.kind} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 10px', border: `1px solid ${T.border}`, borderRadius: 6 }}>
          <span style={{ flex: '1 1 auto', minWidth: 0, overflowWrap: 'anywhere' }}>
            产出：{r.title} · {r.kind}{r.rev === undefined ? '' : ` · r${r.rev}`}{r.open.kind === 'unavailable' ? ` · ${r.open.text}` : ''}
          </span>
          <Button size="sm" variant="outline" data-output-open="" onClick={() => {
            const open = r.open
            if (open.kind === 'focus') { setNote(undefined); access.open(open.focus) } else setNote(`${open.text}：Artifact ${access.reason}；记录仍在，恢复后可打开`)
          }}>打开</Button>
        </div>
      ))}
      {note !== undefined && <div data-output-note="" role="note" style={{ ...muted, color: T.warnLabel }}>{note}</div>}
    </div>
  )
}
