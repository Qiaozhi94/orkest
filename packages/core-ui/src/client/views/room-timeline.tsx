/**
 * 主栏 Room 时间线（T024，spec UX-002 / UX-005）：loading / empty / error 三态；用户消息靠右，
 * 成员消息与派工行按 `timeline-model` 排序；「需要介入」进入时滚动并高亮到触发它的 Dispatch 行。
 * @module @qiaozhi/orkest-core-ui/client/views/room-timeline
 */
import { ConversationTools, RoomConversation, UserBubble } from './task/room-view.tsx'
import { SOLO_SUBTITLE } from '../room-hero-model.ts'
import { HeroHeadline } from './room-hero.tsx'
import type { ReactNode, Ref } from 'react'
import { Fragment, useContext, useEffect, useImperativeHandle, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { RoomProcess } from './task/room-style.tsx'
import { WorkbenchIcon } from './workbench-icon.tsx'
import { Button, Menu } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ComboOption, Dispatch, ExecutionRef, RoomView } from '@qiaozhi/orkest-core-service/types'

import { clockText } from '../copy.ts'
import { navigationState } from '../navigation-state.ts'
import type { CoreApi } from '../data/api.ts'
import type { WorkbenchState, WorkbenchStore } from '../data/store.ts'
import { lifecycleTextOf, timelineOf } from '../timeline-model.ts'
import { scopeTierOf } from '../approval-policy-model.ts'
import { linkedTimeline, type ReplySource } from './message-links-model.ts'
import { Receipt, RoomLinks, SentStamp, SentQuote } from './message-links.tsx'
import { DispatchRow, memberLabelOf } from './dispatch-row.tsx'
import { muted, stateBox, T } from './styles.ts'
import type { ActionRunner } from './task/action-model.ts'
import { RecommendationRow } from './task/recommendation-row.tsx'
import { dockedRecommendations, isDockedAttention } from './composer-advice.tsx'
import type { CarrierSource } from './task/recommendation-row.tsx'
import { sessionNoteOf, summaryOutcomeOf, SUMMARY_EVENT_TEXT, workspaceRotationNoteOf } from './session-note-model.ts'
import { SessionNoteRow } from './session-note.tsx'
import { dispatchFailureReasonOf } from '../copy.ts'
import { isRecommendation, recommendationCardOf } from './task/recommendation-model.ts'
import { AttentionRowView } from './task/attention-row.tsx'
import { MessageBody, PendingJump, useFollowBottom } from './timeline-follow.tsx'
import { timelineScrollAction } from './timeline-follow-model.ts'
import { attentionRowOf, scheduledRowOf } from './task/attention-rows.ts'
import type { AttentionRow } from './task/attention-rows.ts'

/** BUG-20261004001：回答里的宽表格与长代码块在原位横向滚动，不撑出时间线、不被副栏盖住。 */
const WIDE_CONTENT = '[data-timeline] [data-answer-text] table { display: block; max-width: 100%; overflow-x: auto; } [data-timeline] [data-answer-text] :is(td, th) { min-width: 6em; overflow-wrap: normal; } [data-timeline] [data-answer-text] pre { max-width: 100%; overflow-x: auto; }'

/** 推荐派工在确认之前（含被拒 / 过期）呈现为推荐卡；确认后是普通派工行（F009 T016）。 */
const asCard = (d: RoomView['dispatches'][number]): boolean => isRecommendation(d) && d.confirmed_at === undefined

/**
 * F009 T017：提醒行的落位。排期类替换它所属推荐的卡片；其余独立提醒行（未给建议 / 无需下一步 / 协调结果）排在关联派工之后，
 * 没有关联派工的（协调调用）排在时间线末尾。F003 三类与待确认推荐已由派工行 / 推荐卡呈现，不重复。
 */
function placementOf(view: RoomView, combos: readonly ComboOption[]): { readonly after: ReadonlyMap<string, readonly AttentionRow[]>; readonly tail: readonly AttentionRow[] } {
  const rows = view.attention.map(i => attentionRowOf(i, { ...view, combos })).filter(r => r.placement === 'row')
  const after = new Map<string, AttentionRow[]>()
  const tail: AttentionRow[] = []
  for (const r of rows) {
    if (isDockedAttention(r)) continue
    if (r.dispatchId !== undefined && view.dispatches.some(d => d.dispatch_id === r.dispatchId)) after.set(r.dispatchId, [...(after.get(r.dispatchId) ?? []), r])
    else tail.push(r)
  }
  return { after, tail }
}

function Timeline({ view, state, store, api, runner, loadCarriers, heroSubtitle, roomSwitch, locateMessage }: { locateMessage?: Ref<(id: string) => void> | undefined; roomSwitch?: ReactNode; view: RoomView; state: WorkbenchState; store: WorkbenchStore; api: CoreApi; runner: ActionRunner | undefined; loadCarriers: (() => Promise<readonly string[]>) | undefined; heroSubtitle: string | undefined }) {
  const taskRoom = useContext(RoomProcess) !== undefined
  const [filterOpen, setFilterOpen] = useState(false)
  const entries = timelineOf(view, state.optimistic)
  const placed = placementOf(view, state.combos)
  const docked = new Set(dockedRecommendations(view, Date.now()).map(d => d.dispatch_id))
  const dockedSchedules = new Set(view.attention.filter(a => a.code === 'schedule_due' || a.code === 'schedule_postponed').map(a => a.ref.id))
  const room = view.room
  const carrier: CarrierSource | undefined = room === null || loadCarriers === undefined ? undefined
    : { roomId: room.room_id, ...(room.coordinator_combo_ref === undefined ? {} : { override: room.coordinator_combo_ref }), load: loadCarriers }
  const focus = state.selection?.focusDispatchId
  // BUG-20261004003：黄色描边只表示「这里有事等你处理」——聚焦且该派工仍在提醒里才画；处理完即消失。
  // 聚焦本身（selection.focusDispatchId）保留：轨迹副栏靠它定位，滚动定位也只在进入时做一次。
  const pending = new Set(view.attention.filter(a => a.ref.kind === 'dispatch' && a.weak !== true).map(a => a.ref.id))
  const endRef = useRef<HTMLDivElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const lastFocusedRef = useRef<string | undefined>(undefined)
  const prevEntryCountRef = useRef(0)
  useFollowBottom(rootRef, entries.length > 0)
  useEffect(() => {
    const target = focus === undefined ? null : document.querySelector(`[data-dispatch-row="${CSS.escape(focus)}"]`)
    const decision = timelineScrollAction({
      focus,
      lastFocused: lastFocusedRef.current,
      hasFocusTarget: target !== null,
      entryCount: entries.length,
      prevEntryCount: prevEntryCountRef.current,
    })
    lastFocusedRef.current = decision.nextLastFocused
    prevEntryCountRef.current = decision.nextPrevEntryCount
    if (decision.action === 'focus') target?.scrollIntoView({ block: 'center' })
    else if (decision.action === 'bottom') endRef.current?.scrollIntoView({ block: 'end' })
  }, [focus, entries.length])
  const nav = useSyncExternalStore(navigationState.subscribe, navigationState.get)
  const [memberFilter, setMemberFilter] = useState<string>('all')
  const memberTabs = useMemo(() => {
    const map = new Map<string, string>()
    for (const d of view.dispatches) {
      if (d.state === 'proposed') continue
      if (!map.has(d.target_participant_id)) map.set(d.target_participant_id, memberLabelOf(d, view) || d.combo_snapshot.combo_ref || d.target_participant_id)
    }
    return [...map.entries()].map(([id, label]) => ({ id, label }))
  }, [view.dispatches])
  const activeMemberFilter = memberFilter !== 'all' && memberTabs.some(m => m.id === memberFilter) ? memberFilter : 'all'
  useImperativeHandle(locateMessage, () => (id: string) => {
    if (activeMemberFilter !== 'all' && !view.dispatches.some(d => d.dispatch_id === id && d.target_participant_id === activeMemberFilter)) setMemberFilter('all')
    requestAnimationFrame(() => {
      const row = rootRef.current?.querySelector<HTMLElement>(`[data-dispatch-row="${CSS.escape(id)}"]`)
      row?.scrollIntoView({ block: 'center' })
      row?.focus({ preventScroll: true })
    })
  }, [activeMemberFilter, view.dispatches])
  const { visible: visibleEntries, deliveries } = linkedTimeline(entries, activeMemberFilter)
  const highlight = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => { clearTimeout(highlight.current) }, [])
  const jump = (source: ReplySource) => {
    const attr = source.kind === 'message' ? 'data-message' : 'data-reply-execution'
    const find = () => rootRef.current?.querySelector<HTMLElement>(`[${attr}="${CSS.escape(source.id)}"]`)
    if (!find() && activeMemberFilter !== 'all') setMemberFilter('all')
    requestAnimationFrame(() => {
      const el = find()
      if (!el) return
      clearTimeout(highlight.current)
      rootRef.current?.querySelector('[data-link-highlight]')?.removeAttribute('data-link-highlight')
      el.tabIndex = -1
      el.scrollIntoView({ block: 'center' })
      el.focus({ preventScroll: true })
      el.setAttribute('data-link-highlight', '')
      highlight.current = setTimeout(() => { el.removeAttribute('data-link-highlight') }, 3000)
    })
  }
  if (entries.length === 0) {
    // 2026-10-12：还没有消息的会话用新建会话的居中形态（room-hero），标题块沿用 empty 锚点。
    return <>{roomSwitch}<HeroHeadline subtitle={heroSubtitle ?? SOLO_SUBTITLE} anchor={{ 'data-timeline-state': 'empty' }} /></>
  }
  const steerMessageIds = new Set((view.steerFollowups ?? []).map(f => f.messageId))
  const focusNotice = nav.focusNotice !== undefined && room !== null && nav.focusNotice.roomId === room.room_id ? nav.focusNotice : undefined
  const content = (
    <>
      <style>{WIDE_CONTENT}{`
        [data-room-timeline] { --message-fill: ${T.tint}; }
        body[data-ds-dark-theme] [data-room-timeline] { --message-fill: color-mix(in srgb, ${T.link} 18%, ${T.bg}); }
      `}</style>
      {focusNotice !== undefined && (
        <div
          role="status"
          data-focus-request-notice={focusNotice.kind}
          {...(focusNotice.kind === 'legacy_dispatch' ? { 'data-notify-legacy-dispatch-limit': '' } : {})}
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: '6px 10px', borderRadius: 8, border: `1px solid ${T.border2}`, background: T.warnBg, color: T.warnLabel, fontSize: 12 }}
        >
          <span>{focusNotice.text}</span>
          <button type="button" onClick={() => { navigationState.dismissFocusNotice() }} style={{ border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer', font: 'inherit' }}>知道了</button>
        </div>
      )}
      {(!taskRoom || memberTabs.length < 2) && roomSwitch}
      {taskRoom && memberTabs.length >= 2 && (
        <ConversationTools>
          {roomSwitch}
          <Menu open={filterOpen} portal align="end" onClose={() => { setFilterOpen(false) }}
            items={[{ id: 'all', label: '全部成员' }, ...memberTabs].map(m => ({ id: m.id, label: <span data-member-filter-option={m.id}>{m.label}</span> }))}
            onSelect={id => { setMemberFilter(id); setFilterOpen(false) }}
            anchor={<button type="button" className="dsh-btn dsh-btn--ghost dsh-btn--sm" aria-expanded={filterOpen} onClick={() => { setFilterOpen(!filterOpen) }}>
              {memberTabs.find(m => m.id === activeMemberFilter)?.label ?? '全部成员'}<WorkbenchIcon name="down" />
            </button>} />
        </ConversationTools>
      )}
      {!taskRoom && memberTabs.length >= 2 && (
        <div data-room-member-filter="" style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 12 }}>
          <button type="button" data-member-filter-option="all" aria-pressed={activeMemberFilter === 'all'} onClick={() => { setMemberFilter('all') }} style={{ border: `1px solid ${activeMemberFilter === 'all' ? T.brand : T.border}`, borderRadius: 6, padding: '2px 8px', background: activeMemberFilter === 'all' ? T.tint : 'transparent', color: T.label, font: 'inherit', cursor: 'pointer' }}>全部成员</button>
          {memberTabs.map(m => (
            <button key={m.id} type="button" data-member-filter-option={m.id} aria-pressed={activeMemberFilter === m.id} onClick={() => { setMemberFilter(m.id) }} style={{ border: `1px solid ${activeMemberFilter === m.id ? T.brand : T.border}`, borderRadius: 6, padding: '2px 8px', background: activeMemberFilter === m.id ? T.tint : 'transparent', color: T.label, font: 'inherit', cursor: 'pointer' }}>{m.label}</button>
          ))}
        </div>
      )}
      {visibleEntries.map(e => (e.kind === 'message'
        ? steerMessageIds.has(e.message.message_id) ? null : taskRoom && e.fromUser ? (
          <Fragment key={e.message.message_id}>
            <SentStamp id={e.message.message_id} at={e.message.created_at} />
            <UserBubble messageId={e.message.message_id}><SentQuote source={e.message.reply_to} /><MessageBody body={e.message.body} style={{}} /></UserBubble>
            {deliveries(e.message.message_id).map(entry => <Receipt key={entry.dispatch.dispatch_id} entry={{ dispatch: entry.dispatch, execution: entry.execution }} />)}
          </Fragment>
        ) : (
          <div key={e.message.message_id} data-message={e.message.message_id} data-from={e.fromUser ? 'user' : 'agent'} style={{ alignSelf: e.fromUser ? 'flex-end' : 'flex-start', maxWidth: 'min(76%, 64em)' }}>
            <div style={{ ...muted, color: T.secondary, textAlign: e.fromUser ? 'right' : 'left', marginBottom: 4 }}>{e.fromUser ? '我' : '成员'} · {clockText(e.message.created_at)}</div>
            <MessageBody body={e.message.body} style={{ whiteSpace: 'pre-wrap', padding: '9px 14px', borderRadius: e.fromUser ? '14px 14px 4px 14px' : '4px 14px 14px 14px', background: 'var(--message-fill)' }} />
          </div>
        )
        : e.kind === 'lifecycle'
          ? (
            // F011（TR-002）：生命周期事件是状态变更，不是消息——居中的系统行。
            <div key={e.event.event_id} data-lifecycle-event={e.event.kind} style={{ ...muted, alignSelf: 'center', textAlign: 'center' }}>
              {lifecycleTextOf(e.event)} · {clockText(e.event.at)}
            </div>
          )
        : e.kind === 'acceptance'
          ? (
            // F016（UX-005）：验收结论是状态变更，不是消息——居中的事件行，不产生气泡。
            <div key={e.report.id} data-acceptance-event={e.report.verdict} style={{ ...muted, alignSelf: 'center', textAlign: 'center' }}>
              验收结论：{e.report.verdict === 'accepted' ? '通过' : '不通过'}{e.report.note === undefined ? '' : ` · ${e.report.note}`} · {clockText(e.report.reported_at)}
            </div>
          )
        : docked.has(e.dispatch.dispatch_id) || dockedSchedules.has(e.dispatch.dispatch_id) ? null
        : asCard(e.dispatch)
          ? (e.dispatch.state === 'proposed' && e.dispatch.not_before !== undefined
            ? <AttentionRowView key={e.dispatch.dispatch_id} row={scheduledRowOf(e.dispatch)} runner={runner} />
            : <RecommendationRow key={e.dispatch.dispatch_id} model={recommendationCardOf(e.dispatch, view, state.combos, state.executors)} combos={state.combos} runner={runner} {...(carrier === undefined ? {} : { carrier })}
                inDraft={false} onDraft={() => { store.requestDraft(e.dispatch.dispatch_id) }} />)
          : (
          <Fragment key={e.dispatch.dispatch_id}>
            {e.dispatch.purpose === 'session_summary' && <div data-session-event="" style={{ ...muted, alignSelf: 'center', textAlign: 'center' }}>{SUMMARY_EVENT_TEXT}</div>}
            <DispatchRow dispatch={e.dispatch} {...(e.execution === undefined ? {} : { execution: e.execution })} missing={e.missing}
              focused={focus === e.dispatch.dispatch_id && pending.has(e.dispatch.dispatch_id)} executors={state.executors} live={state.live} answers={state.answers} api={api} store={store} view={view}
              approvalTier={scopeTierOf(state.task?.status === 'ready' ? state.task.value : undefined, room)} />
            <SessionNotes dispatch={e.dispatch} execution={e.execution} view={view} api={api} />
            {(placed.after.get(e.dispatch.dispatch_id) ?? []).map(r => <AttentionRowView key={r.sourceKey} row={r} runner={runner} />)}
          </Fragment>
        )))}
      {placed.tail.map(r => <AttentionRowView key={r.sourceKey} row={r} runner={runner} />)}
      <PendingJump rootRef={rootRef} />
      <div ref={endRef} />
    </>
  )
  return taskRoom ? <RoomLinks.Provider value={{ view, state, jump }}><RoomConversation timelineRef={rootRef}>{content}</RoomConversation></RoomLinks.Provider>
    : <div ref={rootRef} data-timeline="" data-room-timeline="" style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '12px clamp(12px, 3vw, 28px)', lineHeight: '22px' }}>{content}</div>
}

/** F014 T027：该成员最新一条派工下方的会话提示；摘要派工没换成的结局句。 */
function SessionNotes({ dispatch, execution, view, api }: { dispatch: Dispatch; execution: ExecutionRef | undefined; view: RoomView; api: CoreApi }) {
  const note = sessionNoteOf({ dispatch, dispatches: view.dispatches, executions: view.executions, participants: view.participants })
  const outcome = summaryOutcomeOf(dispatch, execution, dispatchFailureReasonOf(dispatch.failure_code, dispatch.failure_detail))
  const moved = workspaceRotationNoteOf(dispatch, execution, view.dispatches, view.executions)
  if (note === undefined && outcome === undefined && moved === undefined) return null
  return (
    <>
      {moved !== undefined && <div data-workspace-rotated="" style={{ ...muted, alignSelf: 'center', textAlign: 'center' }}>{moved}</div>}
      {outcome !== undefined && <div data-session-failed="" style={{ ...muted, alignSelf: 'center', textAlign: 'center' }}>{outcome}</div>}
      {note !== undefined && <SessionNoteRow note={note} api={api} roomId={dispatch.room_id} participantId={dispatch.target_participant_id} />}
    </>
  )
}

export function RoomTimeline({ state, store, api, runner, loadCarriers, heroSubtitle, roomSwitch, locateMessage }: { locateMessage?: Ref<(id: string) => void> | undefined; roomSwitch?: ReactNode; state: WorkbenchState; store: WorkbenchStore; api: CoreApi; runner: ActionRunner | undefined; loadCarriers?: () => Promise<readonly string[]>; heroSubtitle?: string }) {
  const room = state.room
  if (room === undefined) return null
  if (room.status === 'loading') {
    return <div data-timeline-state="loading" aria-busy="true" style={stateBox}><span style={muted}>正在读取会话记录…</span></div>
  }
  if (room.status === 'error') {
    return (
      <div data-timeline-state="error" role="alert" style={stateBox}>
        <strong style={{ color: T.label }}>⚠ 会话记录读不出来</strong>
        <span>恢复后会补齐</span>
        <span style={muted}>{room.message}</span>
        <Button size="sm" variant="outline" onClick={() => { store.retryRoom() }}>重试</Button>
      </div>
    )
  }
  const timeline = <Timeline locateMessage={locateMessage} roomSwitch={roomSwitch} view={room.value} state={state} store={store} api={api} runner={runner} loadCarriers={loadCarriers} heroSubtitle={heroSubtitle} />
  if (!state.reconnecting.room) return timeline
  // BUG-20261004005：推送断开、自动重连中——保留断开前的记录，顶部说明。
  return (
    <>
      <div data-timeline-state="reconnecting" role="status" style={{ ...muted, padding: '6px 12px', borderBottom: `1px solid ${T.border}` }}>正在重新连接…</div>
      {timeline}
    </>
  )
}
