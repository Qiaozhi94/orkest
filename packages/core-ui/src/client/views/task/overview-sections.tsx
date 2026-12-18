/** 任务概览。进展、派工指令和交付均沿用 Room 中的持久身份。 */
import { useContext, type ReactNode } from 'react'
import type { RoomView } from '@qiaozhi/orkest-core-service/types'
import { agoText } from '../../copy.ts'
import { modeLabelOf } from '../../dispatch-model.ts'
import { memberLabelOf } from '../dispatch-row.tsx'
import { ArtifactAccessContext } from '../output-rows.tsx'
import { outputRowOf } from '../output-row-model.ts'
import { WorkbenchIcon } from '../workbench-icon.tsx'
import { activityOf } from './activity-model.ts'
import { marks, membersOf, RunState } from './member-process.tsx'
import { RoomProcess } from './room-style.tsx'

export function Heading({ name, count, children }: { name: string; count?: number; children?: ReactNode }) {
  return <div className="line progress-heading"><h2>{name}</h2>
    {count !== undefined && <span className="count">{count}</span>}<span className="grow" />{children}
  </div>
}

export function Members({ view, title = '协作成员', onInspect }: {
  view: RoomView; title?: string; onInspect?: (dispatch: string, execution: string) => void
}) {
  const taskInspect = useContext(RoomProcess)
  const inspect = onInspect ?? taskInspect
  const members = membersOf(view, '')
  if (!members.length) return null
  return <section data-overview-members="">
    <Heading name={title} count={members.length} />
    <div className="panel">{members.map(run => {
      const { dispatch, execution } = run
      const name = memberLabelOf(dispatch, view)
      const cli = execution.executor_id
      return <button key={dispatch.target_participant_id} type="button" className="plain progress-row"
        data-overview-member={dispatch.dispatch_id} disabled={!inspect}
        onClick={() => { inspect?.(dispatch.dispatch_id, execution.execution_id) }}>
        <span aria-hidden="true" className={cli === 'claude-code' ? 'person claude' : 'person'}>{marks[cli] ?? name.slice(0, 2)}</span>
        <span className="grow"><b>{name}</b><small>{modeLabelOf(dispatch.mode, view)} · {dispatch.combo_snapshot.combo_label ?? cli}</small></span>
        <RunState {...run} /><WorkbenchIcon name="next" size={14} />
      </button>
    })}</div>
  </section>
}

export function Deliveries({ view, onAll }: { view: RoomView; onAll: () => void }) {
  const access = useContext(ArtifactAccessContext)
  const latest = new Map<string, NonNullable<RoomView['outputs']>[number]>()
  for (const output of view.outputs ?? []) {
    if (output.owner_capability !== 'artifact') continue
    const key = output.target_ref.replace(/@\d+$/u, '')
    const old = latest.get(key)
    if (!old || old.created_at <= output.created_at) latest.set(key, output)
  }
  const files = [...latest.values()].sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 3)
  if (!files.length) return null
  const enabled = access.state === 'available' || access.state === 'degraded'
  return <section data-overview-deliveries="">
    <Heading name="最近交付">
      <button type="button" className="plain subtle" disabled={!enabled} onClick={onAll}>全部资源<WorkbenchIcon name="next" size={13} /></button>
    </Heading>
    <div className="panel">{files.map(file => {
      const row = outputRowOf(file, access.state)
      return <button type="button" key={file.id} data-overview-output={file.id}
        className="plain progress-row" disabled={!enabled} title={enabled ? file.title : access.reason}
        onClick={() => { if (row.open.kind === 'focus') access.open(row.open.focus) }}>
        <WorkbenchIcon name="file" /><span className="grow">{row.title}</span>
        {row.rev !== undefined && <span className="tag">v{row.rev}</span>}<WorkbenchIcon name="next" size={14} />
      </button>
    })}</div>
  </section>
}

export function Progress({ view, onOpenRoom, locate }: { view: RoomView; onOpenRoom: () => void; locate: (id: string) => void }) {
  const facts = activityOf(view)
  const byId = new Map(view.dispatches.map(d => [d.dispatch_id, d]))
  const byExecution = new Map(view.executions.map(e => [e.execution_id, e.dispatch_id]))
  const seen = new Set<string>()
  const items: { event: typeof facts[number]; dispatch: RoomView['dispatches'][number] | undefined }[] = []
  for (const event of facts) {
    const [kind, id] = event.key.split(':')
    const key = kind === 'exec' && id ? byExecution.get(id) : kind === 'dispatch' ? id : undefined
    const dispatch = key ? byId.get(key) : undefined
    if (dispatch) {
      if (seen.has(dispatch.dispatch_id)) continue
      seen.add(dispatch.dispatch_id)
    } else if (view.dispatches.length) continue
    items.push({ event, dispatch })
    if (items.length === 3) break
  }
  const last = [...view.dispatches].reverse().find(d => d.mode === 'implement' && d.source_message_id && d.state !== 'cancelled')
  const instruction = last && view.messages.find(m => m.message_id === last.source_message_id)?.body
  return <>
    {items.length > 0 && <section data-overview-progress="">
      <Heading name="开发进展"><button type="button" className="plain subtle" onClick={onOpenRoom}>全部会话<WorkbenchIcon name="next" size={13} /></button></Heading>
      <ol className="task-activity">{items.map(({ event, dispatch }, i) => {
        const tone = dispatch?.state === 'failed' ? 'risk' : dispatch?.state === 'settled' ? 'complete' : 'active'
        const message = dispatch && view.messages.find(m => m.message_id === dispatch.source_message_id)
        const age = agoText(event.at)
        return <li key={event.key} className={tone}>
          <small><time dateTime={event.at}>{i && agoText(items[i - 1]!.event.at) === age ? '' : age}</time></small>
          <button type="button" className="plain activity-link" onClick={() => { if (dispatch) locate(dispatch.dispatch_id); else onOpenRoom() }}>
            <span className="grow"><b>{event.text}</b>{message && <small>{message.body.slice(0, 100)}</small>}</span>
            <WorkbenchIcon name="next" size={14} />
          </button>
        </li>
      })}</ol>
    </section>}
    {last && instruction && <section data-overview-decisions="">
      <Heading name="关键决策" />
      <div className="panel"><button type="button" className="plain progress-row" onClick={() => { locate(last.dispatch_id) }}>
        <WorkbenchIcon name="branch" /><span className="grow">{instruction.slice(0, 160)}<small>派工指令</small></span>
        <WorkbenchIcon name="next" size={14} />
      </button></div>
    </section>}
  </>
}
