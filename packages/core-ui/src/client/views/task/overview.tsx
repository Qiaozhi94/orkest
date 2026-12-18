/**
 * F009 T019 — 概览视图（spec FR-001；基线 §B1，差异见 spec §6）：目标（只读）→ 现在 → 下一步 → 简况。
 * 「下一步」用与会话里同一套呈现（推荐卡 / 提醒行）；F003 三类在派工行里处理，这里给「去会话处理」。概览不计数（Q-001）。
 * @module @qiaozhi/orkest-core-ui/client/views/task/overview
 */
import type { PluginCapabilityState } from '@qiaozhi/orkest-contracts'
import type { TaskPendingRequest } from '@qiaozhi/orkest-contracts/client'
import { useContext } from 'react'
import type { ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ComboOption, RoomView, Task, TaskListRow } from '@qiaozhi/orkest-core-service/types'

import { Deliveries, Heading, Members, Progress } from './overview-sections.tsx'
import { WorkbenchIcon } from '../workbench-icon.tsx'
import { agoText } from '../../copy.ts'
import { muted, T } from '../styles.ts'
import type { ActionRunner } from './action-model.ts'
import { AttentionRowView } from './attention-row.tsx'
import { attentionRowOf, scheduledRowOf } from './attention-rows.ts'
import { overviewOf } from './overview-model.ts'
import { RecommendationRow } from './recommendation-row.tsx'
import { recommendationCardOf } from './recommendation-model.ts'
import { ArtifactAccessContext } from '../output-rows.tsx'
import type { CoreApi } from '../../data/api.ts'
import { GoalEditor } from './goal-editor.tsx'
import { matchesProjectScope } from '../../navigation-state.ts'
import { inboxRequestRowsOf } from '../out-of-scope-model.ts'
import { useTaskInbox } from '../out-of-scope-pending.tsx'

function NextStep({ view, combos, runner, onOpenRoom, first }: { view: RoomView; combos: readonly ComboOption[]; runner: ActionRunner | undefined; onOpenRoom: () => void; first: NonNullable<ReturnType<typeof overviewOf>['next']['first']> }) {
  const row = attentionRowOf(first, { ...view, combos })
  if (row.placement === 'card' && row.dispatchId !== undefined) {
    const d = view.dispatches.find(x => x.dispatch_id === row.dispatchId)
    // F033 T043：推荐的确认在会话 tab 的输入框里发出（草稿即确认），概览只呈现并给入口。
    if (d !== undefined) {
      return (
        <div data-next-recommendation="" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <RecommendationRow key={d.dispatch_id} model={recommendationCardOf(d, view, combos)} combos={combos} runner={runner} inDraft={false} />
          <span><Button size="sm" variant="outline" onClick={onOpenRoom}>去会话处理</Button></span>
        </div>
      )
    }
  }
  if (row.placement === 'row') {
    const d = row.dispatchId === undefined ? undefined : view.dispatches.find(x => x.dispatch_id === row.dispatchId)
    const shown = d !== undefined && row.code === 'scheduled' ? scheduledRowOf(d) : row
    return <AttentionRowView key={shown.sourceKey} row={shown} runner={runner} />
  }
  return (
    <div data-next-dispatch="" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <span>{row.text}</span>
      <Button size="sm" variant="outline" onClick={onOpenRoom}>去会话处理</Button>
    </div>
  )
}

export function taskRequestsOf(view: RoomView, combos: readonly ComboOption[]) {
  return view.attention.flatMap(item => {
    if (item.weak || item.ref.kind !== 'dispatch' || (item.code !== 'waiting_approval' && item.code !== 'waiting_input')) return []
    return [{ dispatchId: item.ref.id, question: item.code === 'waiting_input', text: attentionRowOf(item, { ...view, combos }).text }]
  })
}

/** 任务列表、概览与验证页沿用同一条 Core 的待答流。 */
export function useTaskOverviewRequests(
  api: CoreApi, scope: string, tasks: readonly TaskListRow[], view: RoomView | undefined, combos: readonly ComboOption[],
) {
  const hasPending = tasks.some(t =>
    matchesProjectScope(t.projectId, scope) && (t.status === 'waiting_input' || t.status === 'waiting_approval'))
  const inbox = useTaskInbox(api, scope !== 'all' || hasPending)
  const room = view?.room
  const current = room && inbox.streamStatus === 'live' ? inboxRequestRowsOf(inbox.entries.filter(entry =>
    entry.roomId === room.room_id && (entry.taskId === undefined || entry.taskId === room.task_id))) : []
  const requests = current.length ? current : view ? taskRequestsOf(view, combos) : []
  return { inbox, requests }
}

export function Overview({ row, view, goal, goalError, combos, runner, onOpenRoom, onResources, locate, requests, onRequest, capabilityStates, goalEdit, acceptanceSummary }: {
  row: TaskListRow; view: RoomView; goal: string | undefined; goalError: string | undefined; combos: readonly ComboOption[]; runner: ActionRunner | undefined; onOpenRoom: () => void
  goalEdit?: { readonly task: Task | undefined; readonly api: Pick<CoreApi, 'setGoal'>; readonly editing: boolean; readonly onEditing: (editing: boolean) => void; readonly onSaved: (task: Task) => void; readonly reload?: () => Promise<Task | undefined> }
  capabilityStates?: Readonly<Record<string, PluginCapabilityState>>
  onResources: () => void; locate: (id: string) => void
  requests: readonly TaskPendingRequest[]; onRequest: (item: TaskPendingRequest) => void
  acceptanceSummary?: ReactNode
}) {
  const access = useContext(ArtifactAccessContext)
  const o = overviewOf({ goal, ...(goalError === undefined ? {} : { goalError }), row, view, availability: id => (id === 'artifact' ? access.state : capabilityStates?.[id] ?? 'available') })
  return (
    <div data-overview="" data-task-overview="" data-detail-body="">
      <div data-detail-grid="" className="task-layout progress-layout">
        <div className="task-main">
          <section className="progress-brief task-brief" data-detail-brief="">
            <div className="line wrap progress-kicker">
              <WorkbenchIcon name="task" />任务进展<span className="tag blue">{o.now.status}</span>
              <span className="grow" />
              <button className="dsh-btn dsh-btn--outline dsh-btn--sm" type="button" onClick={onOpenRoom}><WorkbenchIcon name="chat" />查看会话</button>
            </div>
            {o.now.latest && <h2 data-overview-now="">{o.now.latest.text} · {agoText(o.now.latest.at)}</h2>}
            {goalEdit === undefined
              ? <p data-overview-goal="" style={{ whiteSpace: 'pre-wrap' }}>目标　{o.goal}</p>
              : <GoalEditor goal={o.goal} task={goalEdit.task} api={goalEdit.api} editing={goalEdit.editing} onEditing={goalEdit.onEditing} onSaved={goalEdit.onSaved} {...(goalEdit.reload === undefined ? {} : { reload: goalEdit.reload })} />}
            <div className="task-next" data-overview-next="">
              <b style={{ color: T.link }}>下一步</b>
              {o.next.first === undefined
                ? <div style={muted}>{o.next.emptyText}</div>
                : <NextStep view={view} combos={combos} runner={runner} onOpenRoom={onOpenRoom} first={o.next.first} />}
              {o.next.restText !== undefined && <Button size="sm" variant="ghost" data-overview-rest="" onClick={onOpenRoom}>{o.next.restText}</Button>}
            </div>
          </section>
          {acceptanceSummary !== undefined && <section>{acceptanceSummary}</section>}
          <Progress view={view} onOpenRoom={onOpenRoom} locate={locate} />
        </div>
        <aside className="task-side">
          {requests.length > 0 && <section data-overview-requests="">
            <Heading name="待处理" count={requests.length} />
            <div className="panel">{requests.map(item => (
              <div className="progress-row" key={item.request ? JSON.stringify(item.request) : item.dispatchId} data-overview-request={item.request?.requestId}>
                <WorkbenchIcon name={item.question ? 'chat' : 'shield'} />
                <div className="grow">
                  <div>{item.text}</div>
                  {(item.member || item.at) && <small>{[item.member, item.at ? agoText(item.at) : undefined].filter(Boolean).join(' · ')}</small>}
                </div>
                <button type="button" className="dsh-btn dsh-btn--outline dsh-btn--sm" onClick={() => { onRequest(item) }}>
                  {item.request ? (item.question ? '答复' : '审批') : '查看'}
                </button>
              </div>
            ))}</div>
          </section>}
          <Members view={view} />
          <Deliveries view={view} onAll={onResources} />
          <section>
            <Heading name="简况" />
            <div data-overview-summary="">
              {o.summary.map(s => <div data-detail-row="" key={s.label}>{s.label} {s.value}</div>)}
              {o.facets.map(f => <div data-detail-row="" key={f.text}>{f.text}</div>)}
            </div>
            {o.facets.some(f => f.unavailable) && <div data-overview-facet-unavailable="" style={{ ...muted, color: T.warnLabel }}>{o.facets.filter(f => f.unavailable).map(f => f.text).join('、')}：能力当前不可用</div>}
          </section>
        </aside>
      </div>
    </div>
  )
}
