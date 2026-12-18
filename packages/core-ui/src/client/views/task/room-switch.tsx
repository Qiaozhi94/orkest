/**
 * F011 T026（`FR-005`、`FR-006`、`UX-003`；基线 `VS-08` 会话切换条、`f011-room-switch-*`）——任务会话 tab 的会话切换条：
 * 多会话逐个列出（活跃 / 已结束，当前的高亮），行菜单「重命名 / 结束会话…」（不提供删除）；单个活跃会话不显示切换条。
 * 可以从旧草稿继续，或在所有会话都结束后继续任务。结束会话走先停再关确认框（wind-down-dialog.tsx）。
 * @module @qiaozhi/orkest-core-ui/client/views/task/room-switch
 */
import { useState } from 'react'
import { Button, Menu } from '@deepseek-ai/dsh-client-ui-primitives'
import type { MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives'
import type { RoomView } from '@qiaozhi/orkest-core-service/types'

import type { CoreApi } from '../../data/api.ts'
import { isRejection } from '../../data/api.ts'
import { muted, T } from '../styles.ts'
import { roomSwitchOf } from './lifecycle-model.ts'
import type { RoomChip } from './lifecycle-model.ts'
import { WindDownDialog } from './wind-down-dialog.tsx'

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e))

function ChipMenu({ chip, onRename, onEnd }: { chip: RoomChip; onRename: () => void; onEnd: () => void }) {
  const [open, setOpen] = useState(false)
  const items: MenuEntry[] = [
    { id: 'rename', label: <span data-room-menu-item="rename">重命名</span> },
    ...(chip.endable ? [{
      id: 'end', danger: true, disabled: chip.endDisabledReason !== undefined,
      label: <span data-room-menu-item="end" title={chip.endDisabledReason}>结束会话…{chip.endDisabledReason !== undefined && <small style={{ display: 'block', color: T.tertiary }}>{chip.endDisabledReason}</small>}</span>,
    } satisfies MenuEntry] : []),
  ]
  return (
    <Menu open={open} align="end" portal items={items} onClose={() => { setOpen(false) }}
      onSelect={id => { setOpen(false); if (id === 'rename') onRename(); else if (id === 'end') onEnd() }}
      anchor={<Button size="sm" variant="ghost" aria-label={`管理会话${chip.title}`} aria-expanded={open} data-room-menu-toggle={chip.roomId} onClick={() => { setOpen(!open) }}>•••</Button>} />
  )
}

function RenameChip({ chip, api, onDone }: { chip: RoomChip; api: Pick<CoreApi, 'renameRoom'>; onDone: () => void }) {
  const [value, setValue] = useState(chip.title)
  const [error, setError] = useState<string | undefined>()
  const save = (): void => {
    api.renameRoom(chip.roomId, value).then(r => { if (isRejection(r)) setError(r.message); else onDone() }, (e: unknown) => { setError(errorText(e)) })
  }
  return (
    <form data-room-rename={chip.roomId} style={{ display: 'inline-flex', flexDirection: 'column' }} onSubmit={e => { e.preventDefault(); save() }}>
      <input aria-label="会话名称" value={value} autoFocus onChange={e => { setValue(e.target.value) }} onKeyDown={e => { if (e.key === 'Escape') onDone() }}
        style={{ font: 'inherit', fontSize: 12, padding: '2px 6px', borderRadius: 6, border: `1px solid ${T.border2}`, background: T.bg, color: T.label }} />
      {error !== undefined && <small role="alert" style={{ color: T.error }}>{error}</small>}
    </form>
  )
}

export function RoomSwitch({ compact, view, selectedRoomId, draft, savedDraft, api, onPick, onNew }: {
  compact?: boolean; view: RoomView; selectedRoomId: string; draft: boolean; savedDraft: boolean; api: Pick<CoreApi, 'renameRoom' | 'previewWindDown' | 'closeTask' | 'archiveTask' | 'endRoom'>
  onPick: (roomId: string) => void; onNew: () => void
}) {
  const [renaming, setRenaming] = useState<string | undefined>()
  const [ending, setEnding] = useState<RoomChip | undefined>()
  const s = roomSwitchOf(view, selectedRoomId, draft)
  const canContinue = !s.newRoom.disabled && (savedDraft || view.taskRooms?.every(r => r.state === 'ended') === true)
  if (s.chips.length === 0 && !draft && !canContinue) return null
  return (
    <div data-room-switch="" role="tablist" aria-label="任务的会话" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, padding: compact ? 0 : '6px 12px', borderBottom: compact ? undefined : `1px solid ${T.border}` }}>
      {s.chips.map(c => (
        <span key={c.roomId} data-room-chip={c.roomId} data-room-state={c.stateText === '活跃' ? 'active' : 'ended'} data-room-active={c.active ? 'true' : 'false'}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 2, borderRadius: 12, border: `1px solid ${c.active ? T.brand : T.border2}`, padding: '0 2px 0 8px' }}>
          {renaming === c.roomId
            ? <RenameChip chip={c} api={api} onDone={() => { setRenaming(undefined) }} />
            : (
              <button type="button" role="tab" aria-selected={c.active} data-room-pick={c.roomId} onClick={() => { onPick(c.roomId) }}
                style={{ border: 'none', background: 'transparent', color: T.label, font: 'inherit', fontSize: 12, cursor: 'pointer', padding: '2px 0' }}>
                {c.title} <small style={muted}>{c.stateText}</small>
              </button>
            )}
          <ChipMenu chip={c} onRename={() => { setRenaming(c.roomId) }} onEnd={() => { setEnding(c) }} />
        </span>
      ))}
      {draft && s.chips.length === 0 && (
        <Button size="sm" variant="ghost" onClick={() => { onPick(selectedRoomId) }}>返回会话</Button>
      )}
      {canContinue && (
        <Button size="sm" variant="ghost" data-room-continue="" onClick={onNew}>{savedDraft ? '继续写草稿' : '继续任务'}</Button>
      )}
      {ending !== undefined && (
        <WindDownDialog open api={api} scope={{ roomId: ending.roomId }} action="end_room" label={ending.title} onClose={() => { setEnding(undefined) }} onDone={() => undefined} />
      )}
    </div>
  )
}
