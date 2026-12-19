import { ComposeTools } from './room-view.tsx'
import { useState } from 'react'
import type { ReactNode } from 'react'
import { Button, Menu } from '@deepseek-ai/dsh-client-ui-primitives'
import type { RoomView } from '@qiaozhi/orkest-core-service/types'
import { behaviorOptionsOf, modeLabelOf } from '../../dispatch-model.ts'
import type { WorkMode } from '../../dispatch-model.ts'
import { executeOptionOf } from '../../execute-option.ts'
import type { Target } from '../../targets.ts'
import { WorkbenchIcon } from '../workbench-icon.tsx'

const icon = 'dsh-btn dsh-btn--ghost dsh-btn--icon-sm'
const small = 'dsh-btn dsh-btn--ghost dsh-btn--sm'

export function RoomLeadMenu({ members, lead, pending, onPick }: {
  members: readonly Target[]; lead: Target; pending: boolean; onPick: (participantId: string) => void
}) {
  const [open, setOpen] = useState(false)
  if (members.length < 2) return null
  return <Menu open={open} portal align="start" selectedId={lead.key} onClose={() => { setOpen(false) }}
    items={members.map(m => ({ id: m.key, label: <span data-lead-option={m.key}>{m.label}</span> }))}
    onSelect={key => {
      setOpen(false)
      const chosen = members.find(m => m.key === key)
      if (!pending && chosen && key !== lead.key && 'participantId' in chosen.mention) onPick(chosen.mention.participantId)
    }}
    anchor={<button type="button" className={small} data-room-lead="" aria-label={`会话主理人 · ${lead.label}`}
      aria-expanded={open} disabled={pending} onClick={() => { setOpen(!open) }} style={{ maxWidth: 180 }}>
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{pending ? '正在切换主理人…' : '主理人 · ' + lead.label}</span>
      <WorkbenchIcon name="down" />
    </button>} />
}

export function RoomRecipients({ members, recipients, steer, onPick }: {
  members: readonly Target[]; recipients: readonly Target[]; steer: boolean; onPick: (target: Target) => void
}) {
  const [open, setOpen] = useState(false)
  if (!members.length) return null
  const target = recipients.map(t => t.label).join('、')
  return <Menu open={open} portal align="start" onClose={() => { setOpen(false) }}
    items={members.map(m => ({ id: m.key, label: m.role === 'reviewer' ? <span aria-label={m.label + '成员'}>{m.label}</span> : m.label }))}
    onSelect={id => { const m = members.find(item => item.key === id); if (m) onPick(m); setOpen(false) }}
    anchor={<button type="button" className={small} aria-label="选择成员" aria-expanded={open} onClick={() => { setOpen(!open) }}>
      <WorkbenchIcon name="people" /><span>{target ? (steer ? '追加给 ' : '发送给 ') + target : '选择成员'}</span><WorkbenchIcon name="down" />
    </button>} />
}

export function ModeControl({ taskRoom, view, first, mode, modeMenu, chooseMode, toggleMode, closeMode }: {
  taskRoom: boolean; view: RoomView; first: Target | undefined; mode: WorkMode; modeMenu: boolean
  chooseMode: (mode: WorkMode) => void; toggleMode: () => void; closeMode: () => void
}) {
  return <>
    {taskRoom ? <button type="button" className={small} data-mode-button={mode} aria-expanded={modeMenu} onClick={toggleMode}>
      {modeLabelOf(mode, view)}<WorkbenchIcon name="down" />
    </button> : <Button size="sm" variant="ghost" data-mode-button={mode} aria-expanded={modeMenu} onClick={toggleMode}>{modeLabelOf(mode, view)} ▾</Button>}
    {modeMenu && (
      <div data-mode-menu="" style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }} onKeyDown={event => { if (event.key === 'Escape') closeMode() }}>
        {behaviorOptionsOf(view).map(item => {
          const gate = item.mode === 'execute' ? executeOptionOf(view, first?.comboRef) : undefined
          return <Button key={item.mode} size="sm" variant={item.mode === mode ? 'primary' : 'outline'} data-mode-choice={item.mode} disabled={gate?.disabled === true} title={gate?.disabled === true ? gate.reason : undefined} onClick={() => { chooseMode(item.mode) }}>{item.label}</Button>
        })}
      </div>
    )}
  </>
}

export function RoomToolbar({ taskRoom, leading, panelOpen, togglePanel, target, mode, picker, extra, children }: {
  taskRoom: boolean; leading: ReactNode; panelOpen: boolean; togglePanel: () => void
  target: ReactNode; mode: ReactNode; picker: ReactNode; extra: ReactNode; children: ReactNode
}) {
  if (!taskRoom) return <div data-composer-toolbar="" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', position: 'relative' }}>
    {leading}{mode}
    <Button size="sm" variant="ghost" data-context-settings="" aria-expanded={panelOpen} onClick={togglePanel}>高级上下文设置</Button>
    {picker}{extra}<span style={{ flex: '1 1 auto' }} />{children}
  </div>
  return <ComposeTools actions={<>
    <button type="button" className={icon} aria-label="派工方式与队列" disabled title="派工方式与队列尚未接入"><WorkbenchIcon name="clock" /></button>
    <button type="button" className={icon} data-context-settings="" aria-label="预览派工" title="预览派工、额度、会话主理人与高级上下文设置" aria-expanded={panelOpen} onClick={togglePanel}>
      <WorkbenchIcon name="list" />
    </button>
    {children}
  </>}>
    {extra && <div className="room-extras">{extra}</div>}
    {leading ?? <button type="button" className={icon} aria-label="添加材料" disabled title="添加材料尚未接入"><WorkbenchIcon name="plus" /></button>}
    {target}{mode}{picker}
  </ComposeTools>
}
