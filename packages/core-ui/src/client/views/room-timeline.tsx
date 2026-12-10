/**
 * 主栏 Room 时间线（T024，spec UX-002 / UX-005）：loading / empty / error 三态；用户消息靠右，
 * 成员消息与派工行按 `timeline-model` 排序；「需要介入」进入时滚动并高亮到触发它的 Dispatch 行。
 * @module @qiaozhi/orkest-core-ui/client/views/room-timeline
 */
import { SOLO_SUBTITLE } from '../room-hero-model.ts'
import { HeroHeadline } from './room-hero.tsx'
import { Fragment, useEffect, useRef } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ComboOption, Dispatch, ExecutionRef, RoomView } from '@qiaozhi/orkest-core-service/types'

import { clockText } from '../copy.ts'
import type { CoreApi } from '../data/api.ts'
import type { WorkbenchState, WorkbenchStore } from '../data/store.ts'
import { lifecycleTextOf, timelineOf } from '../timeline-model.ts'
import { scopeTierOf } from '../approval-policy-model.ts'
import { DispatchRow } from './dispatch-row.tsx'
import { ApprovalBatchBar } from './approval-batch.tsx'
import { muted, stateBox, T } from './styles.ts'
import type { ActionRunner } from './task/action-model.ts'
import { RecommendationRow } from './task/recommendation-row.tsx'
import { draftOf } from '../draft-model.ts'
import type { CarrierSource } from './task/recommendation-row.tsx'
import { sessionNoteOf, summaryOutcomeOf, SUMMARY_EVENT_TEXT, workspaceRotationNoteOf } from './session-note-model.ts'
import { SessionNoteRow } from './session-note.tsx'
import { dispatchFailureReasonOf } from '../copy.ts'
import { isRecommendation, recommendationCardOf } from './task/recommendation-model.ts'
import { AttentionRowView } from './task/attention-row.tsx'
import { MessageBody, PendingJump, useFollowBottom } from './timeline-follow.tsx'
import { attentionRowOf, scheduledRowOf } from './task/attention-rows.ts'
import type { AttentionRow } from './task/attention-rows.ts'

/** BUG-20261004001：回答里的宽表格与长代码块在原位横向滚动，不撑出时间线、不被副栏盖住。 */
const WIDE_CONTENT = '[data-timeline] [data-answer-text] table { display: block; max-width: 100%; overflow-x: auto; } [data-timeline] [data-answer-text] pre { max-width: 100%; overflow-x: auto; }'

/** 推荐派工在确认之前（含被拒 / 过期）呈现为推荐卡；确认后是普通派工行（F009 T016）。 */
const asCard = (d: RoomView['dispatches'][number]): boolean => isRecommendation(d) && d.confirmed_at === undefined

/**
 * F009 T017：提醒行的落位。排期类替换它所属推荐的卡片；其余独立提醒行（未给建议 / 无需下一步 / 协调结果）排在关联派工之后，
 * 没有关联派工的（协调调用）排在时间线末尾。F003 三类与待确认推荐已由派工行 / 推荐卡呈现，不重复。
 */
function placementOf(view: RoomView, combos: readonly ComboOption[]): { readonly schedule: ReadonlyMap<string, AttentionRow>; readonly after: ReadonlyMap<string, readonly AttentionRow[]>; readonly tail: readonly AttentionRow[] } {
  const rows = view.attention.map(i => attentionRowOf(i, { ...view, combos })).filter(r => r.placement === 'row')
  const schedule = new Map<string, AttentionRow>()
  const after = new Map<string, AttentionRow[]>()
  const tail: AttentionRow[] = []
  for (const r of rows) {
    if ((r.code === 'schedule_due' || r.code === 'schedule_postponed') && r.dispatchId !== undefined) schedule.set(r.dispatchId, r)
    else if (r.dispatchId !== undefined && view.dispatches.some(d => d.dispatch_id === r.dispatchId)) after.set(r.dispatchId, [...(after.get(r.dispatchId) ?? []), r])
    else tail.push(r)
  }
  return { schedule, after, tail }
}

function Timeline({ view, state, store, api, runner, loadCarriers, heroSubtitle }: { view: RoomView; state: WorkbenchState; store: WorkbenchStore; api: CoreApi; runner: ActionRunner | undefined; loadCarriers: (() => Promise<readonly string[]>) | undefined; heroSubtitle: string | undefined }) {
  const entries = timelineOf(view, state.optimistic)
  const placed = placementOf(view, state.combos)
  const draftId = draftOf(view, Date.now(), state.draftRequest?.dispatchId)?.recommendationId
  const room = view.room
  const carrier: CarrierSource | undefined = room === null || loadCarriers === undefined ? undefined
    : { roomId: room.room_id, ...(room.coordinator_combo_ref === undefined ? {} : { override: room.coordinator_combo_ref }), load: loadCarriers }
  const focus = state.selection?.focusDispatchId
  // BUG-20261004003：黄色描边只表示「这里有事等你处理」——聚焦且该派工仍在提醒里才画；处理完即消失。
  // 聚焦本身（selection.focusDispatchId）保留：轨迹副栏靠它定位，滚动定位也只在进入时做一次。
  const pending = new Set(view.attention.filter(a => a.ref.kind === 'dispatch' && a.weak !== true).map(a => a.ref.id))
  const endRef = useRef<HTMLDivElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  useFollowBottom(rootRef, entries.length > 0)
  useEffect(() => {
    if (focus !== undefined) document.querySelector(`[data-dispatch-row="${CSS.escape(focus)}"]`)?.scrollIntoView({ block: 'center' })
    else endRef.current?.scrollIntoView({ block: 'end' })
  }, [focus, entries.length])
  if (entries.length === 0) {
    // 2026-10-12：还没有消息的会话用新建会话的居中形态（room-hero），标题块沿用 empty 锚点。
    return <HeroHeadline subtitle={heroSubtitle ?? SOLO_SUBTITLE} anchor={{ 'data-timeline-state': 'empty' }} />
  }
  return (
    <div ref={rootRef} data-timeline="" style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 12 }}>
      <style>{WIDE_CONTENT}</style>
      {/* F018 T029：本会话 ≥ 2 张待审批时的「全部允许 / 全部拒绝」（吸顶）。 */}
      <ApprovalBatchBar view={view} live={state.live} api={api} store={store} />
      {entries.map(e => (e.kind === 'message'
        ? (
          <div key={e.message.message_id} data-message={e.message.message_id} data-from={e.fromUser ? 'user' : 'agent'} style={{ alignSelf: e.fromUser ? 'flex-end' : 'flex-start', maxWidth: '70%' }}>
            <MessageBody body={e.message.body} style={{ whiteSpace: 'pre-wrap', padding: '8px 13px', borderRadius: e.fromUser ? '14px 14px 4px 14px' : '4px 14px 14px 14px', background: T.tint }} />
            <div style={{ ...muted, textAlign: e.fromUser ? 'right' : 'left', marginTop: 2 }}>{e.fromUser ? '我' : '成员'} · {clockText(e.message.created_at)}</div>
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
        : asCard(e.dispatch)
          ? (e.dispatch.state === 'proposed' && e.dispatch.not_before !== undefined
            ? <AttentionRowView key={e.dispatch.dispatch_id} row={placed.schedule.get(e.dispatch.dispatch_id) ?? scheduledRowOf(e.dispatch)} runner={runner} />
            : <RecommendationRow key={e.dispatch.dispatch_id} model={recommendationCardOf(e.dispatch, view, state.combos, state.executors)} combos={state.combos} runner={runner} {...(carrier === undefined ? {} : { carrier })}
                inDraft={e.dispatch.dispatch_id === draftId} onDraft={() => { store.requestDraft(e.dispatch.dispatch_id) }} />)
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
    </div>
  )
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

export function RoomTimeline({ state, store, api, runner, loadCarriers, heroSubtitle }: { state: WorkbenchState; store: WorkbenchStore; api: CoreApi; runner: ActionRunner | undefined; loadCarriers?: () => Promise<readonly string[]>; heroSubtitle?: string }) {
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
  const timeline = <Timeline view={room.value} state={state} store={store} api={api} runner={runner} loadCarriers={loadCarriers} heroSubtitle={heroSubtitle} />
  if (!state.reconnecting.room) return timeline
  // BUG-20261004005：推送断开、自动重连中——保留断开前的记录，顶部说明。
  return (
    <>
      <div data-timeline-state="reconnecting" role="status" style={{ ...muted, padding: '6px 12px', borderBottom: `1px solid ${T.border}` }}>正在重新连接…</div>
      {timeline}
    </>
  )
}
