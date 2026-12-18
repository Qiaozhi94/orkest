/** v2.0 的成员与过程栏。按成员展示最近执行，明确回看历史执行时以该次为准。 */
import type { Dispatch, ExecutionRef, RoomView } from '@qiaozhi/orkest-core-service/types'
import { clockText, elapsedText, observedCopyOf } from '../../copy.ts'
import { approvalStatusOf } from '../../approval-model.ts'
import type { CoreApi } from '../../data/api.ts'
import { toolInputTextOf } from '../../tool-status.ts'
import { ApprovalCard } from '../approval-card.tsx'
import { ContextGiven } from '../context-given.tsx'
import type { ExecutionLive, WorkbenchStore } from '../../data/store.ts'
import { modeLabelOf } from '../../dispatch-model.ts'
import { isTerminalObserved } from '../../timeline-model.ts'
import { memberLabelOf, useNow } from '../dispatch-row.tsx'
import { toolLineOf } from '../tool-line-model.ts'
import { WorkbenchIcon } from '../workbench-icon.tsx'

interface Run { dispatch: Dispatch; execution: ExecutionRef }

export function membersOf(view: RoomView, dispatchId: string, executionId?: string) {
  const byId = new Map(view.dispatches.map(d => [d.dispatch_id, d]))
  const members = new Map<string, Run>()
  for (const execution of view.executions) {
    const dispatch = byId.get(execution.dispatch_id)
    if (!dispatch) continue
    const key = dispatch.target_participant_id
    const old = members.get(key)
    if (old) {
      if (old.dispatch.dispatch_id === dispatch.dispatch_id) {
        if (old.execution.execution_id === executionId || (execution.execution_id !== executionId && old.execution.sequence >= execution.sequence)) continue
      } else if (old.dispatch.dispatch_id === dispatchId || (dispatch.dispatch_id !== dispatchId && old.dispatch.created_at > dispatch.created_at)) continue
    }
    members.set(key, { dispatch, execution })
  }
  return [...members.values()]
}

export function RunState({ dispatch, execution }: Run) {
  const state = execution.observed_state
  const abandoned = dispatch.state === 'failed' && dispatch.failure_code === 'unreachable'
  const terminal = isTerminalObserved(state) || abandoned
  const now = useNow(1000, !terminal)
  const start = Date.parse(execution.started_at ?? dispatch.submitted_at ?? dispatch.created_at)
  const end = execution.ended_at ?? (terminal ? dispatch.settled_at : undefined)
  const duration = end ? Date.parse(end) - start : terminal ? undefined : now - start
  const tone = state === 'completed' ? 'green' : state === 'waiting_input' || state === 'waiting_approval' ? 'amber'
    : terminal || state === 'unknown' ? 'red' : 'blue'
  const icon = tone === 'green' ? 'done' : tone === 'red' ? 'alert' : tone === 'amber' ? (state === 'waiting_input' ? 'chat' : 'shield') : 'spinner'
  return <span className="execution-state"><WorkbenchIcon name={icon} size={14} />
    <span className={tone}>{abandoned ? '已放弃' : observedCopyOf(execution)}</span>
    {duration !== undefined && duration >= 0 && <small>{elapsedText(duration)}</small>}
  </span>
}

export const marks: Readonly<Record<string, string>> = { codex: 'Cx', 'claude-code': 'Cl', opencode: 'Op' }

export function MemberProcess({ view, live, api, store, dispatchId, executionId, onSelect, onLocate }: {
  api: CoreApi; store: WorkbenchStore
  view: RoomView; live: Readonly<Record<string, ExecutionLive>>; dispatchId: string; executionId?: string | undefined
  onSelect: (id: string) => void; onLocate: (id: string) => void
}) {
  const members = membersOf(view, dispatchId, executionId)
  const selected = members.find(m => m.dispatch.dispatch_id === dispatchId)
  if (!selected) return null
  const { dispatch, execution } = selected
  const run = live[execution.execution_id]
  const items = run?.items ?? []
  const executorName = store.getState().executors.find(e => e.executorId === execution.executor_id)?.displayName ?? execution.executor_id
  const records = items.flatMap((item, index) => {
    if (!run || item.kind !== 'approval_request') return []
    const status = approvalStatusOf(run, index, execution.observed_state)
    if (status !== 'answered' && status !== 'expired') return []
    const note = item.requestId === undefined ? undefined : run.answerNotes?.[item.requestId]
    return [<ApprovalCard key={index} item={item} status={status} executorName={executorName}
      executionId={execution.execution_id} api={api} store={store} {...(note === undefined ? {} : { note })} />]
  })
  const results = new Map(items.filter(i => i.kind === 'tool_result' && i.callId).map(i => [i.callId, i.status]))
  const tools = items.filter(i => i.kind === 'tool_use')
  const owned = new Set(view.dispatches.filter(d => d.target_participant_id === dispatch.target_participant_id).map(d => d.dispatch_id))
  const first = view.executions.flatMap(e => owned.has(e.dispatch_id) && e.started_at ? [e.started_at] : []).sort()[0]
  const stamp = execution.ended_at ?? execution.started_at ?? dispatch.submitted_at
  return <>
    <div className="memberlist">
      {members.map(run => {
        const d = run.dispatch
        const name = memberLabelOf(d, view)
        const cli = run.execution.executor_id
        const current = d.dispatch_id === dispatchId
        return <button type="button" className={current ? 'plain recent selected' : 'plain recent'} key={d.target_participant_id}
          data-process-member={d.target_participant_id} aria-current={current ? 'true' : undefined} onClick={() => { onSelect(d.dispatch_id) }}>
          <span aria-hidden="true" className={cli === 'claude-code' ? 'person claude' : 'person'}>{marks[cli] ?? name.slice(0, 2)}</span>
          <span className="grow">{name}</span><RunState {...run} />
        </button>
      })}
    </div>
    <div className="line sect"><h2>{memberLabelOf(dispatch, view)}</h2><span className="grow" />{stamp && <span className="tag">{clockText(stamp)}</span>}</div>
    <small>{dispatch.combo_snapshot.combo_label} · {modeLabelOf(dispatch.mode, view)}{first && ' · 首次执行 ' + clockText(first)}</small>
    <ol className="steps" data-tool-events={tools.length}>
      {tools.map((item, i) => {
        const status = item.callId ? results.get(item.callId) : undefined
        const line = toolLineOf(item.name, item.detailJson)
        const raw = `${item.name ?? ''} ${toolInputTextOf(item.detailJson)}`
        return <li key={item.callId ?? i} data-tool-kind={line.kind} data-tool-status={status}
          title={raw.length > 500 ? raw.slice(0, 500) + '…' : raw}><i className={`dot ${status === 'completed' ? 'green' : status === 'failed' ? 'red' : ''}`} />
          {line.text}{status === 'cancelled' && '（已取消）'}{status === 'failed' && '（失败）'}</li>
      })}
    </ol>
    <div className="trace" key={execution.execution_id} data-process-records={dispatchId} data-process-execution={execution.execution_id}>
      <ContextGiven dispatch={dispatch} view={view} panel />
      {records}
    </div>
    <button type="button" className="dsh-btn dsh-btn--outline dsh-btn--sm" data-process-locate="" onClick={() => { onLocate(dispatchId) }}>
      <WorkbenchIcon name="back" />定位原消息
    </button>
  </>
}
