/**
 * F011 T024（FR-003 / FR-004 / FR-006，UX-001 / UX-006）—— 会话面右侧的 Orkest 会话：头部（名称、「转成任务」、••• 结束会话；
 * 一行灰字：进行中图标、执行组合、开始时间、审批档）+ 时间线 + 输入框，对话组件与任务面同一套（`RoomTimeline` / `Composer`）。
 *
 * - 转成任务：目标必填（预填会话标题）、审批档三选一默认标准；有成员在跑时禁止（Core 也会以 `in_flight` 拒绝）。
 * 基线：VS-25、`f011-solo-draft-lazy` / `f011-convert-to-task` / `f011-convert-blocked-running`。
 * @module @qiaozhi/orkest-core-ui/client/views/threads/orkest-room-pane
 */
import { heroSubtitleOf, isEmptyRoom } from '../../room-hero-model.ts'
import { RoomStage } from '../room-hero.tsx'
import { WorkspaceLine } from '../workspace-line.tsx'
import { RoomProjectLine } from './room-project-line.tsx'
import { ROOM_PROJECT_COPY, roomProjectOf } from './room-project-model.ts'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { Button, Menu, Modal, StateDot } from '@deepseek-ai/dsh-client-ui-primitives'
import type { MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ApprovalTier, RoomListRow } from '@qiaozhi/orkest-core-service/types'

import { DEFAULT_TIER, TIER_OPTIONS } from '../../approval-policy-model.ts'
import { isRejection } from '../../data/api.ts'
import type { OnOpenTask } from '../open-task.ts'
import type { CoreApi } from '../../data/api.ts'
import type { WorkbenchStore } from '../../data/store.ts'
import { inFlightOf } from '../../timeline-model.ts'
import { Composer } from '../composer.tsx'
import { RoomTimeline } from '../room-timeline.tsx'
import { muted, T } from '../styles.ts'
import type { ActionRunner } from '../task/action-model.ts'
import { stampTextOf } from '../task/task-header-model.ts'
import { WindDownDialog } from '../task/wind-down-dialog.tsx'
import { ChipMenu } from '../new-entry/chip-menu.tsx'
import { WIDE_MODAL, WideModalStyle } from '../wide-modal.tsx'
import { RenameTitle } from './rename-title.tsx'
import { randomId } from '../../random-id.ts'

export const ROOM_PANE_COPY = {
  draftTitle: '新会话',
  convertBlocked: '成员还在跑：等它结束或停止后再转',
  goalEmpty: '先写目标：要做什么、什么算做完',
  ended: '会话已结束，不能再发消息',
  taskClosed: '任务已关闭：重新打开后可继续',
  taskArchived: '任务已归档：恢复后可继续',
  closing: '正在关闭…',
} as const

/** 只读输入框的原因（已结束 / 任务非进行中 / 正在关闭）；可写时 undefined。 */
export function readonlyReasonOf(row: Pick<RoomListRow, 'state' | 'taskLifecycle' | 'closing'>): string | undefined {
  if (row.closing !== undefined) return ROOM_PANE_COPY.closing
  if (row.state === 'ended') return ROOM_PANE_COPY.ended
  if (row.taskLifecycle === 'closed') return ROOM_PANE_COPY.taskClosed
  if (row.taskLifecycle === 'archived') return ROOM_PANE_COPY.taskArchived
  return undefined
}

function ReadonlyBar({ text }: { text: string }) {
  return <div data-composer-readonly="" role="status" style={{ ...muted, borderTop: `1px solid ${T.border}`, padding: '10px 12px' }}>{text}</div>
}

/** 已存在的 Orkest 会话（独立或任务）。 */
export function OrkestRoomPane({ row, api, store, runner, onConvert, onOpenTask, focusDispatchId }: { row: RoomListRow; api: CoreApi; store: WorkbenchStore; runner: ActionRunner | undefined; onConvert: () => void; onOpenTask: OnOpenTask; focusDispatchId?: string | undefined }) {
  const state = useSyncExternalStore(store.subscribe, store.getState)
  // F020（IR-002）：`focusDispatchId` 来自 `orkestWorkbench.open` 的定位派工（时间线滚到派工行）。
  useEffect(() => { store.select({ roomId: row.roomId, ...(row.taskId === undefined ? {} : { taskId: row.taskId }), ...(focusDispatchId === undefined ? {} : { focusDispatchId }) }) }, [store, row.roomId, row.taskId, focusDispatchId])
  const view = state.room?.status === 'ready' && state.selection?.roomId === row.roomId ? state.room.value : undefined
  const readonly = readonlyReasonOf(row)
  const solo = row.taskId === undefined
  const roomProject = roomProjectOf(row)
  const [ending, setEnding] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [tierError, setTierError] = useState<string | undefined>()
  const hero = readonly === undefined && isEmptyRoom(view, state.optimistic)
  const canEnd = row.state === 'active' && row.closing === undefined && (row.taskLifecycle === undefined || row.taskLifecycle === 'open')
  // F038（IR-002 / DR-004）：独立会话的审批档可在此改（任务里的会话随任务、只读）。
  const changeTier = async (tier: ApprovalTier): Promise<void> => {
    setTierError(undefined)
    try { const out = await api.setApprovalTier(row.roomId, tier); if (isRejection(out)) setTierError(out.message) } catch (e) { setTierError(e instanceof Error ? e.message : String(e)) }
  }
  const tierLabel = TIER_OPTIONS.find(t => t.id === (row.approvalTier ?? DEFAULT_TIER))?.label ?? row.approvalTier ?? DEFAULT_TIER
  const tierItems: MenuEntry[] = TIER_OPTIONS.map(t => ({ id: t.id, label: <span data-room-tier-option={t.id}>{t.label}</span> }))
  return (
    <>
      {/* BUG-20261017007：两行，与任务页标题区同构——标题 + 右侧操作（结束会话收进 •••）；一行灰字：进行中图标 · 组合 · 开始时间 · 审批档。 */}
      <header data-room-head={row.roomId} style={{ padding: '10px 12px', borderBottom: `1px solid ${T.border}`, display: 'flex', flexDirection: 'column', gap: 4 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ flex: '1 1 auto', minWidth: 0 }}>
            <RenameTitle title={row.title} attr="room" onRename={async next => { const out = await api.renameRoom(row.roomId, next); return isRejection(out) ? out.message : undefined }} />
          </span>
          <span style={{ flexShrink: 0, whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          {solo && row.state === 'active' && <Button size="sm" variant="ghost" data-room-convert="" onClick={onConvert}>转成任务</Button>}
          {canEnd && (
            <Menu open={menuOpen} align="end" portal onClose={() => { setMenuOpen(false) }} onSelect={() => { setMenuOpen(false); setEnding(true) }}
              items={[{ id: 'end', label: <span data-room-end="">结束会话…</span> }]}
              anchor={<Button size="sm" variant="ghost" aria-label="会话操作" aria-expanded={menuOpen} data-room-menu-toggle="" onClick={() => { setMenuOpen(!menuOpen) }}>•••</Button>} />
          )}
          </span>
        </div>
        <div style={{ ...muted, display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <span data-room-state={row.state} style={{ display: 'inline-flex', alignItems: 'center' }}>
            {row.state === 'ended' ? '已结束 · ' : row.inFlight ? <span role="img" aria-label="进行中" title="进行中" style={{ display: 'inline-flex' }}><StateDot state="ongoing" size={10} /></span> : null}
          </span>
          {!solo && row.taskTitle !== undefined && <span>{row.taskTitle} ·</span>}
          {row.lastCombo !== undefined && <span>{row.lastCombo.label} ·</span>}
          <span>{stampTextOf(row.createdAt)}</span>
          {/* F053 FR-006：项目会话显示所属项目、不显示工作目录行；无项目会话照 F043 显示工作目录行。 */}
          {solo && (roomProject === undefined ? <WorkspaceLine view={view?.workspace} /> : <RoomProjectLine model={roomProject} />)}
          {solo
            ? <ChipMenu attr="data-room-tier" attrValue={row.approvalTier ?? DEFAULT_TIER} text={`审批档：${tierLabel}`} items={tierItems} selectedId={row.approvalTier ?? DEFAULT_TIER}
                disabled={row.state === 'ended'} onSelect={id => { void changeTier(id as ApprovalTier) }} />
            : <Button size="sm" variant="outline" data-room-tier-follow="" onClick={() => { if (row.taskId !== undefined) onOpenTask({ taskId: row.taskId, roomId: row.roomId }) }}>审批档：随任务 · {TIER_OPTIONS.find(t => t.id === (row.taskApprovalTier ?? DEFAULT_TIER))?.label ?? DEFAULT_TIER}</Button>}
          {tierError !== undefined && <span role="alert" data-room-tier-error="" style={{ color: T.error, fontSize: 12 }}>{tierError}</span>}
        </div>
      </header>
      <WindDownDialog open={ending} api={api} scope={{ roomId: row.roomId }} action="end_room" label={row.title} onClose={() => { setEnding(false) }} onDone={() => { setEnding(false) }} />
      {/* BUG-20261012005：时间线在自己的区域里滚动（RoomStage 的上段用 column）。2026-10-12：还没有消息时用居中形态（room-hero）。 */}
      <RoomStage hero={hero} scrollAnchor={{ 'data-room-scroll': '' }}
        top={<RoomTimeline state={state} store={store} api={api} runner={runner} heroSubtitle={heroSubtitleOf(state.task?.status === 'ready' ? state.task.value : undefined, solo)} />}
        composer={readonly !== undefined
        ? <ReadonlyBar text={readonly} />
        : view !== undefined && <Composer key={row.roomId} hero={hero} roomId={row.roomId} view={view} combos={state.combos} executors={state.executors} executorsLoaded={state.executorsLoaded} store={store} api={api} runner={runner} inflight={inFlightOf(view, state.optimistic)} {...(state.draftRequest === undefined ? {} : { draftRequest: state.draftRequest })} />} />
    </>
  )
}

/** 转成任务弹窗（FR-004）。 */
export function ConvertToTaskDialog({ open, row, api, onClose, onDone }: { open: boolean; row: RoomListRow; api: CoreApi; onClose: () => void; onDone: (taskId: string) => void }) {
  const [goal, setGoal] = useState(row.title)
  const [tier, setTier] = useState<ApprovalTier>(row.approvalTier ?? DEFAULT_TIER)
  const [error, setError] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const [key] = useState(randomId)
  // F038（DR-004 / F038-DOC-006）：每次打开都以该会话当前的档初始化（缺字段按标准），用户可改选。
  useEffect(() => { if (open) { setGoal(row.title); setTier(row.approvalTier ?? DEFAULT_TIER); setError(undefined) } }, [open, row.title, row.approvalTier])
  const blocked = row.inFlight
  const project = roomProjectOf(row) // F053 UX-003：会话属于项目时写明新任务的项目（随迁，FR-003）
  const confirm = (): void => {
    if (goal.trim() === '') { setError(ROOM_PANE_COPY.goalEmpty); return }
    setBusy(true); setError(undefined)
    api.linkToNewTask({ roomId: row.roomId, goal: goal.trim(), approvalTier: tier, idempotencyKey: key }).then(out => {
      if (isRejection(out)) { setError(out.code === 'in_flight' ? ROOM_PANE_COPY.convertBlocked : out.message); return }
      onDone(out.task.task_id)
    }, (e: unknown) => { setError(e instanceof Error ? e.message : String(e)) }).finally(() => { setBusy(false) })
  }
  return (
    <Modal {...WIDE_MODAL} open={open} onClose={onClose} title="转成任务" description="消息与派工仍留在本会话" closeLabel="关闭转成任务"
      footer={(
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <Button data-convert-cancel="" onClick={onClose}>取消</Button>
          <Button variant="primary" data-convert-confirm="" disabled={blocked || busy} onClick={confirm}>转成任务</Button>
        </div>
      )}>
      <WideModalStyle />
      <div data-convert-dialog="" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {blocked && <div role="alert" data-convert-blocked="" style={{ color: T.warnLabel, fontSize: 12 }}>{ROOM_PANE_COPY.convertBlocked}</div>}
        {project !== undefined && <div data-convert-project={project.projectId} style={muted}>{ROOM_PROJECT_COPY.convertNote(project.title)}</div>}
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={muted}>任务目标（必填）</span>
          <textarea data-convert-goal="" value={goal} rows={3} onChange={e => { setGoal(e.target.value) }}
            style={{ resize: 'vertical', font: 'inherit', padding: 8, borderRadius: 6, border: `1px solid ${T.border2}`, background: T.bg, color: T.label }} />
        </label>
        <div role="radiogroup" aria-label="审批档" style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 6 }}>
          {TIER_OPTIONS.map(t => (
            <label key={t.id} data-convert-tier={t.id} style={{ display: 'flex', flexDirection: 'column', gap: 2, padding: '6px 8px', borderRadius: 6, cursor: 'pointer', border: `1px solid ${tier === t.id ? T.label : T.border2}` }}>
              <span><input type="radio" name="convert-tier" checked={tier === t.id} onChange={() => { setTier(t.id) }} />{t.label}</span>
              <small style={{ color: T.secondary }}>{t.note}</small>
            </label>
          ))}
        </div>
        {error !== undefined && <div role="alert" data-convert-error="" style={{ color: T.error, fontSize: 12 }}>{error}</div>}
      </div>
    </Modal>
  )
}
