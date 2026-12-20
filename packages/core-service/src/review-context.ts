import type { ContextRef, Dispatch, ExecutionRef } from '@qiaozhi/orkest-core-domain'
import { isDeliveryUnknown } from '@qiaozhi/orkest-core-domain'
import type { CoreStore } from '@qiaozhi/orkest-core-storage'

import { recommendedMessageSourcesOf } from './queries.ts'

type Reader = Pick<CoreStore, 'get' | 'list'>

export interface ReviewSessionWindow {
  readonly sessionId: string
  /** 旧记录投影用本轮开始前的事实，不能让将来的交付改变既有证据。 */
  readonly before?: { readonly at: string | undefined; readonly coldStart: boolean }
}

export function reviewSessionOf(d: Dispatch, execution: ExecutionRef | undefined): ReviewSessionWindow | undefined {
  if (execution === undefined) return undefined
  const recordedAt = execution.started_at ?? d.submitted_at
  return { sessionId: execution.executor_session_id, before: { at: recordedAt, coldStart: execution.cold_start } }
}

function isBeforeReview(
  store: Pick<Reader, 'get'>, prior: Dispatch, current: Dispatch, window: ReviewSessionWindow, at: string | undefined, coldStart = false,
): boolean {
  const { before } = window
  if (before === undefined) return true  // 当前正在交付，会话里只有过去的记录。
  if (before.coldStart) return false
  if (coldStart) return true             // 是同一个实际会话的首轮。
  if (at !== undefined && before.at !== undefined && at !== before.at) return at < before.at
  // 多轮在同一毫秒时，只接受能证明在先的记录。
  const previousMessage = prior.source_message_id === undefined ? undefined : store.get('messages', prior.source_message_id)
  const currentMessage = current.source_message_id === undefined ? undefined : store.get('messages', current.source_message_id)
  if (previousMessage !== undefined && currentMessage !== undefined && previousMessage.room_id === currentMessage.room_id) return previousMessage.seq < currentMessage.seq
  return prior.settled_at !== undefined && prior.settled_at < current.created_at
}

export function sessionDispatchHistoryOf(store: Pick<Reader, 'get'>, executions: readonly ExecutionRef[], d: Dispatch, window: ReviewSessionWindow | undefined): readonly Dispatch[] {
  if (window === undefined) return []
  const history = new Map<string, Dispatch>()
  for (const e of executions) {
    if (e.executor_session_id !== window.sessionId || e.dispatch_id === d.dispatch_id || history.has(e.dispatch_id)) continue
    const prior = store.get('dispatches', e.dispatch_id)
    const startedAt = e.started_at ?? prior?.submitted_at
    if (prior !== undefined && isBeforeReview(store, prior, d, window, startedAt, e.cold_start)) history.set(e.dispatch_id, prior)
  }
  return [...history.values()]
}

/** 交付时冻结扩大上下文，旧记录按本轮实际会话和交接摘要还原。 */
export function reviewContextExpandedOf(
  store: Reader, d: Dispatch, refs: readonly ContextRef[], history: readonly Dispatch[], window: ReviewSessionWindow | undefined,
): boolean {
  const sourceFacts = new Map<string, boolean>()

  function expandedAtDelivery(source: Dispatch): boolean {
    if (source.review_context_expanded !== undefined) return source.review_context_expanded
    const cached = sourceFacts.get(source.dispatch_id)
    if (cached !== undefined) return cached
    sourceFacts.set(source.dispatch_id, false) // 旧记录的来源链以派工去重，防止坏引用成环。
    const executions = store.list('executions')
    const execution = executions.filter(e => e.dispatch_id === source.dispatch_id).sort((a, b) => b.sequence - a.sequence)[0]
    const session = reviewSessionOf(source, execution)
    const sessionHistory = sessionDispatchHistoryOf(store, executions, source, session)
    const expanded = expandedSources(source, source.context_refs ?? [])
      || sessionHistory.some(prior => expandedSources(prior, prior.context_refs ?? [])) || unknownDelivery(source, session)
    sourceFacts.set(source.dispatch_id, expanded)
    return expanded
  }

  function expandedSources(dispatch: Dispatch, context: readonly ContextRef[]): boolean {
    if (dispatch.review_context_expanded !== undefined) return dispatch.review_context_expanded
    if (dispatch.context_policy?.override?.expanded === true) return true
    if (dispatch.purpose === 'session_summary') {
      const messages = new Set(context.filter(r => r.kind === 'message' && r.role === 'history' && r.delivery === 'rendered').map(r => r.id))
      if (recommendedMessageSourcesOf(store, dispatch.dispatch_id, messages).length > 0) return true
    }
    for (const ref of context) {
      if (ref.kind !== 'answer' || ref.delivery !== 'rendered') continue
      const source = store.get('dispatches', ref.id)
      if (source === undefined) continue
      if (dispatch.purpose === 'session_summary' && ref.role === 'history') {
        if (source.target_participant_id !== dispatch.target_participant_id || expandedAtDelivery(source)) return true
      }
      if (ref.role === 'session_summary' && source.purpose === 'session_summary' && expandedAtDelivery(source)) return true
    }
    return false
  }
  function unknownDelivery(dispatch: Dispatch, session: ReviewSessionWindow | undefined): boolean {
    if (session === undefined) return false
    return store.list('operations').some(op => {
      if (op.kind !== 'dispatch_start' || op.phase !== 'handing_off' || op.dispatch_id === undefined || op.dispatch_id === dispatch.dispatch_id) return false
      const prior = store.get('dispatches', op.dispatch_id)
      const intent = op.intent as { session_id?: string; started_at?: string; review_context_expanded?: boolean; context_refs?: readonly ContextRef[] } | undefined
      return prior !== undefined && intent?.session_id === session.sessionId
        // 再次中断可能已经写入派工终态，第二次对账只会用状态结算 operation。
        && (op.outcome === 'delivery_unknown' || isDeliveryUnknown(prior))
        && isBeforeReview(store, prior, dispatch, session, intent.started_at ?? op.created_at)
        && (intent.review_context_expanded ?? expandedSources(prior, intent.context_refs ?? []))
    })
  }

  return expandedSources(d, refs) || history.some(prior => expandedSources(prior, prior.context_refs ?? [])) || unknownDelivery(d, window)
}
