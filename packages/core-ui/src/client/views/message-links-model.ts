import type { Dispatch, ExecutionRef, RoomMessage, RoomView } from '@qiaozhi/orkest-core-service/types'
import type { WorkbenchState } from '../data/store.ts'
import { memberNameOf, observedCopyOf } from '../copy.ts'
import { memberOrdinalOf } from '../dispatch-model.ts'
import type { TimelineEntry } from '../timeline-model.ts'

export type ReplySource = NonNullable<RoomMessage['reply_to']>
export type Delivery = Extract<TimelineEntry, { kind: 'dispatch' }>

export function memberLabelOf(dispatch: Dispatch, view: RoomView | undefined): string {
  const label = memberNameOf(dispatch.combo_snapshot) || dispatch.combo_snapshot.combo_label || dispatch.target_participant_id
  const n = view && memberOrdinalOf(view, dispatch.target_participant_id)
  return n === undefined ? label : `${label} #${n}`
}

// 唯一的来源键是派工记录上的消息 ID。筛选只影响阅读，保留系统事件和无派工的消息。
export function linkedTimeline(entries: readonly TimelineEntry[], member: string) {
  const byMessage = new Map<string, Delivery[]>()
  for (const e of entries) {
    if (e.kind !== 'dispatch' || !e.dispatch.source_message_id || e.dispatch.state === 'proposed') continue
    const id = e.dispatch.source_message_id
    const group = byMessage.get(id) ?? []
    group.push(e)
    byMessage.set(id, group)
  }
  const visible = member === 'all' ? entries : entries.filter(e => {
    if (e.kind === 'dispatch') return e.dispatch.target_participant_id === member
    if (e.kind !== 'message' || !e.fromUser) return true
    const group = byMessage.get(e.message.message_id)
    return group === undefined || group.some(d => d.dispatch.target_participant_id === member)
  })
  const deliveries = (id: string) => byMessage.get(id)?.filter(e => member === 'all' || member === e.dispatch.target_participant_id) ?? []
  return { visible, deliveries }
}

export function deliveryProgress(d: Dispatch, execution?: ExecutionRef) {
  if (d.state === 'cancelled') return '已撤销'
  if (d.state === 'pending_start') return '发送中'
  if (d.failure_code === 'delivery_unknown') return '送达待核对'
  if (d.failure_code === 'unreachable') return '已放弃'
  if (d.state === 'failed') return d.submitted_at ? '回复失败' : '未送达'
  if (!execution) return '回复状态待核对'
  if (execution.observed_state === 'completed') return '已回复'
  if (execution.observed_state === 'running') return '正在回复'
  return observedCopyOf(execution)
}

/** 不从相邻消息、检视对象或成员的最近回答推测引用。不同重试的执行不可互换。 */
export function sourcePreview(ref: ReplySource, view: RoomView, state: Pick<WorkbenchState, 'live' | 'answers'>) {
  if (ref.kind === 'message') {
    const message = view.messages.find(m => m.message_id === ref.id)
    if (!message) return undefined
    const user = view.participants.some(p => p.participant_id === message.author_participant_id && p.kind === 'user')
    return { label: user ? '我' : '成员', body: message.body }
  }
  const run = view.executions.find(e => e.execution_id === ref.id)
  if (!run || view.executions.some(e => e.dispatch_id === run.dispatch_id && e.sequence > run.sequence)) return undefined
  const dispatch = view.dispatches.find(d => d.dispatch_id === run.dispatch_id)
  if (!dispatch) return undefined
  const answer = state.answers[run.execution_id]
  const value = answer?.status === 'ready' ? answer.value : undefined
  const body = value?.kind === 'complete' ? value.text
    : value?.kind === 'failed' || value?.kind === 'stopped' ? value.partial
      : state.live[ref.id]?.items.filter(e => e.kind === 'text').map(e => e.delta).join('')
  return { label: memberLabelOf(dispatch, view), body: body || (answer?.status === 'loading' ? '正在读取回答…' : '原回答暂不可读') }
}
