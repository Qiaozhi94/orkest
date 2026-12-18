/**
 * F011 / F056 会话详情与任务共用时间线和输入框。标题可重命名，更多操作包含转成任务和结束会话。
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
import { Button, Menu, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ApprovalTier, RoomListRow } from '@qiaozhi/orkest-core-service/types'

import { DEFAULT_TIER, TIER_OPTIONS } from '../../approval-policy-model.ts'
import { isRejection } from '../../data/api.ts'
import type { OnOpenTask } from '../open-task.ts'
import type { CoreApi } from '../../data/api.ts'
import type { WorkbenchStore } from '../../data/store.ts'
import { inFlightOf } from '../../timeline-model.ts'
import { Composer } from '../composer.tsx'
import { ApprovalUnifiedBar } from '../approval-unified-bar.tsx'
import { RoomTimeline } from '../room-timeline.tsx'
import { Heading, Members } from '../task/overview-sections.tsx'
import { RoomProcess, TaskRoomStyle } from '../task/room-style.tsx'
import { MemberProcess } from '../task/member-process.tsx'
import { attentionRowOf } from '../task/attention-rows.ts'
import { WorkbenchIcon } from '../workbench-icon.tsx'
import { muted, T } from '../styles.ts'
import type { ActionRunner } from '../task/action-model.ts'
import { stampTextOf } from '../task/task-header-model.ts'
import { WindDownDialog } from '../task/wind-down-dialog.tsx'
import { observedCopyOf } from '../../copy.ts'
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
export function OrkestRoomPane({ focused, onFocus, row, api, store, runner, onConvert, onOpenTask, focusDispatchId }: { focused: boolean; onFocus: () => void; row: RoomListRow; api: CoreApi; store: WorkbenchStore; runner: ActionRunner | undefined; onConvert: () => void; onOpenTask: OnOpenTask; focusDispatchId?: string | undefined }) {
  const state = useSyncExternalStore(store.subscribe, store.getState)
  // F020（IR-002）：`focusDispatchId` 来自 `orkestWorkbench.open` 的定位派工（时间线滚到派工行）。
  useEffect(() => { store.select({ roomId: row.roomId, ...(row.taskId === undefined ? {} : { taskId: row.taskId }), ...(focusDispatchId === undefined ? {} : { focusDispatchId }) }) }, [store, row.roomId, row.taskId, focusDispatchId])
  const view = state.room?.status === 'ready' && state.selection?.roomId === row.roomId ? state.room.value : undefined
  const readonly = readonlyReasonOf(row)
  const solo = row.taskId === undefined
  const roomProject = roomProjectOf(row)
  const [tierOpen, setTierOpen] = useState(false)
  const [processId, setProcessId] = useState<string>()
  const [executionId, setExecutionId] = useState<string>()
  const inspect = (id: string, execution?: string) => { setExecutionId(execution); setProcessId(id) }
  useEffect(() => { setProcessId(undefined) }, [row.roomId])
  const locate = (id: string) => {
    setProcessId(undefined)
    store.select({ roomId: row.roomId, ...(row.taskId === undefined ? {} : { taskId: row.taskId }), focusDispatchId: id })
    setRoomTab('room')
  }
  const [ending, setEnding] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [tierError, setTierError] = useState<string | undefined>()
  const [roomTab, setRoomTab] = useState<'overview' | 'room'>('room')
  useEffect(() => { if (focusDispatchId !== undefined) setRoomTab('room') }, [focusDispatchId])
  const hero = readonly === undefined && isEmptyRoom(view, state.optimistic)
  const canEnd = row.state === 'active' && row.closing === undefined && (row.taskLifecycle === undefined || row.taskLifecycle === 'open')
  // F038（IR-002 / DR-004）：独立会话的审批档可在此改（任务里的会话随任务、只读）。
  const changeTier = async (tier: ApprovalTier): Promise<void> => {
    setTierError(undefined)
    try { const out = await api.setApprovalTier(row.roomId, tier); if (isRejection(out)) setTierError(out.message) } catch (e) { setTierError(e instanceof Error ? e.message : String(e)) }
  }
  const tierLabel = TIER_OPTIONS.find(t => t.id === (row.approvalTier ?? DEFAULT_TIER))?.label ?? row.approvalTier ?? DEFAULT_TIER
  const requests = view?.attention.filter(item => item.code === 'waiting_approval' || item.code === 'waiting_input') ?? []
  const recent = view?.executions.at(-1)
  const answer = recent && state.answers[recent.execution_id]
  const progress = answer?.status === 'ready' && answer.value.kind === 'complete' ? answer.value.text : undefined
  const tierItems: MenuEntry[] = TIER_OPTIONS.map(t => ({ id: t.id, label: <span data-room-tier-option={t.id}>{t.label}</span> }))
  const actions: MenuEntry[] = []
  if (solo && row.state === 'active') actions.push({ id: 'convert', label: <span data-room-convert="">转成任务</span> })
  if (canEnd) actions.push({ id: 'end', label: <span data-room-end="">结束会话…</span> })
  const ended = row.state === 'ended'
  const done = recent?.observed_state === 'completed'
  const status = ended ? '已结束' : requests.length ? '待处理' : row.inFlight ? '进行中' : recent ? observedCopyOf(recent) : '新会话'
  const icon = 'dsh-btn dsh-btn--ghost dsh-btn--icon-sm'
  return (
    <RoomProcess.Provider value={inspect}>
      <TaskRoomStyle />
      <header data-room-head={row.roomId} className="paperhead">
        <div className="line wrap">
          <h1><RenameTitle title={row.title} attr="room" onRename={async next => { const out = await api.renameRoom(row.roomId, next); return isRejection(out) ? out.message : undefined }} /></h1>
          <span data-room-state={row.state} role="img" aria-label={status} title={status}
            className={`room-status ${ended ? '' : requests.length ? 'amber' : row.inFlight ? 'blue running' : done ? 'green' : recent ? 'red' : ''}`}>
            <WorkbenchIcon name={ended ? 'archive' : requests.length ? 'shield' : row.inFlight ? 'spinner' : done ? 'done' : recent ? 'alert' : 'clock'} size={16} />
          </span>
          <div className="line end actions">
            {row.taskId !== undefined && <button type="button" className="dsh-btn dsh-btn--outline dsh-btn--sm" onClick={() => { if (row.taskId) onOpenTask({ taskId: row.taskId, roomId: row.roomId }) }}>回到任务</button>}
            <button type="button" className="dsh-btn dsh-btn--ghost dsh-btn--sm" data-room-inspect="" disabled={!recent}
              onClick={() => { if (recent) inspect(recent.dispatch_id) }}><WorkbenchIcon name="panel" />成员与过程</button>
            <button type="button" className={icon} data-room-focus="" aria-pressed={focused} aria-label={focused ? '退出专注' : '专注'} onClick={onFocus}>
              <WorkbenchIcon name={focused ? 'collapse' : 'expand'} />
            </button>
            <Menu open={menuOpen} align="end" portal onClose={() => { setMenuOpen(false) }} items={actions}
              onSelect={id => { setMenuOpen(false); if (id === 'convert') onConvert(); else if (id === 'end') setEnding(true) }}
              anchor={<button type="button" className={icon} aria-label="更多操作" disabled={!actions.length} aria-expanded={menuOpen} data-room-menu-toggle="" onClick={() => { setMenuOpen(!menuOpen) }}><WorkbenchIcon name="more" /></button>} />
          </div>
        </div>
        <div className="meta line wrap" title={[row.lastCombo?.label, stampTextOf(row.createdAt)].filter(Boolean).join(' · ')}>
          <span>{solo ? '独立会话' : row.taskTitle ?? '任务会话'}</span>
          {solo && <span>·</span>}
          {solo && (roomProject === undefined ? <WorkspaceLine view={view?.workspace} /> : <RoomProjectLine model={roomProject} />)}
          <span>·</span>
          {solo
            ? <Menu open={tierOpen} portal items={tierItems} selectedId={row.approvalTier ?? DEFAULT_TIER}
                onClose={() => { setTierOpen(false) }} onSelect={id => { setTierOpen(false); void changeTier(id as ApprovalTier) }}
                anchor={<button className="plain" type="button" data-room-tier={row.approvalTier ?? DEFAULT_TIER} disabled={ended}
                  aria-expanded={tierOpen} aria-haspopup="menu" onClick={() => { setTierOpen(!tierOpen) }}><WorkbenchIcon name="shield" size={14} />{tierLabel}审批</button>} />
            : <button type="button" className="plain" data-room-tier-follow="" onClick={() => { if (row.taskId !== undefined) onOpenTask({ taskId: row.taskId, roomId: row.roomId }) }}><WorkbenchIcon name="shield" size={14} />随任务 · {TIER_OPTIONS.find(t => t.id === (row.taskApprovalTier ?? DEFAULT_TIER))?.label ?? DEFAULT_TIER}</button>}
          {tierError !== undefined && <span role="alert" data-room-tier-error="" style={{ color: T.error, fontSize: 12 }}>{tierError}</span>}
        </div>
        <nav role="tablist" data-room-tabs="" className="tabs">
          {([{ tab: 'overview', label: '概览' }, { tab: 'room', label: '会话' }] as const).map(t => (
            <button key={t.tab} type="button" role="tab" aria-selected={roomTab === t.tab} aria-current={roomTab === t.tab ? 'page' : undefined}
              data-tab={t.tab} onClick={() => { setRoomTab(t.tab) }}>{t.label}</button>
          ))}
        </nav>
      </header>
      <WindDownDialog open={ending} api={api} scope={{ roomId: row.roomId }} action="end_room" label={row.title} onClose={() => { setEnding(false) }} onDone={() => { setEnding(false) }} />
      {roomTab === 'overview' ? (
        <section data-room-overview={row.roomId} data-detail-body="" style={{ flex: '1 1 0', minHeight: 0, overflow: 'auto' }}>
          <div data-detail-grid="" className="chat-summary progress-layout">
            <div>
              <section>
                <Heading name="会话主题">
                  <button className="dsh-btn dsh-btn--outline dsh-btn--sm" type="button" data-room-overview-enter="" onClick={() => { setRoomTab('room') }}>
                    <WorkbenchIcon name="chat" />{readonly ? '查看会话' : '继续会话'}
                  </button>
                </Heading>
                <p>{view?.messages.find(message => message.message_id === view.dispatches[0]?.source_message_id)?.body || row.title}</p>
              </section>
              <section>
                <Heading name="当前进展">
                  {recent && <button type="button" className="plain subtle" data-room-overview-locate="" onClick={() => { locate(recent.dispatch_id) }}>查看原消息<WorkbenchIcon name="next" size={13} /></button>}
                </Heading>
                <p data-room-progress="">{progress ?? (row.state === 'ended' ? '已结束' : row.inFlight ? '运行中' : '暂无进展')}</p>
              </section>
              <section data-room-decisions="">
                <Heading name="关键决策" />
                <p className="muted">暂无已确认的决策</p>
              </section>
              {!solo && row.taskId !== undefined && <div>
                <Button size="sm" variant="outline" data-room-overview-open-task="" onClick={() => { if (row.taskId) onOpenTask({ taskId: row.taskId, roomId: row.roomId }) }}>打开任务</Button>
              </div>}
            </div>
            <aside>
              <section>
                <Heading name="待处理事项" count={requests.length} />
                {view && requests.map(item => <div key={item.sourceKey} className="progress-row">
                  <span className="grow">{attentionRowOf(item, { ...view, combos: state.combos }).text}</span>
                  <button type="button" className="dsh-btn dsh-btn--outline dsh-btn--sm" onClick={() => {
                    if (item.ref.kind === 'dispatch') locate(item.ref.id)
                    else setRoomTab('room')
                  }}>{item.code === 'waiting_input' ? '答复' : '审批'}</button>
                </div>)}
                {!requests.length && <p className="muted">{view ? '暂无待处理事项' : '正在读取会话…'}</p>}
              </section>
              {view && <Members view={view} title="参与成员" onInspect={inspect} />}
              {view && !view.executions.length && <section><Heading name="参与成员" count={0} /><p className="muted">暂无执行记录</p></section>}
            </aside>
          </div>
        </section>
      ) : (
      <RoomStage hero={hero} scrollAnchor={{ 'data-room-scroll': '' }}
        top={<RoomTimeline state={state} store={store} api={api} runner={runner} heroSubtitle={heroSubtitleOf(state.task?.status === 'ready' ? state.task.value : undefined, solo)} />}
        composer={readonly !== undefined
        ? <ReadonlyBar text={readonly} />
        : view !== undefined && <><ApprovalUnifiedBar key={row.roomId + ':approvals'} view={view} live={state.live} api={api} store={store} /><Composer key={row.roomId} hero={hero} roomId={row.roomId} view={view} combos={state.combos} executors={state.executors} executorsLoaded={state.executorsLoaded} store={store} api={api} runner={runner} inflight={inFlightOf(view, state.optimistic)} {...(state.draftRequest === undefined ? {} : { draftRequest: state.draftRequest })} /></>} />
      )}
      {view && processId && <Modal {...WIDE_MODAL} open title="成员与过程" closeLabel="关闭成员与过程" onClose={() => { setProcessId(undefined) }}>
        <WideModalStyle />
        <div data-room-process="">
          <MemberProcess api={api} store={store} view={view} live={state.live} dispatchId={processId} {...(executionId ? { executionId } : {})} onSelect={id => { inspect(id) }} onLocate={locate} />
        </div>
      </Modal>}
    </RoomProcess.Provider>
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
