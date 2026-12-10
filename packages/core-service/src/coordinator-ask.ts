/**
 * F005 T021 — 协调调用的触发对象与送出的建议（design §5「协调推荐的父派工与送出的建议」表，DOC-067 / 075 / 085，Round 12 B-2）。
 *
 * | 触发 | subject_dispatch_id | 送出的建议 |
 * | ② no_suggestion（用户） | about（必填） | 无 |
 * | ③ user_asked（用户） | about；未给则取同范围尚未推进的最近一条 settled 派工；都没有则留空 | subject 的最后一条 accepted；属并行组时为组内全部 |
 * | ④ quota_replan（系统，单独派工） | 该派工 | 它的 rejected / lapsed |
 * | ④ quota_replan（用户） | about（必填） | subject 的 rejected / lapsed |
 *
 * about 的约束只对 ② 与用户 ④：必须是同 Room 的 settled 派工或一条推荐派工，其余 → about_invalid；③ 的 about 可以是同 Room 任意派工
 * （含并行组里失败 / 撤销的成员）。about 是推荐派工时，subject 与建议一律改取它的父派工（推荐从未执行、没有建议）。
 */
import { isSubjectCandidate, suggestionDisplayOrder } from '@qiaozhi/orkest-core-domain'
import type { Dispatch, HandoffSuggestion, HandoffSuggestionArgs } from '@qiaozhi/orkest-core-domain'

import type { CoreDeps } from './deps.ts'
import type { Rejection } from './dispatch-types.ts'
import { reject } from './rejection.ts'
import { latestExecutionOf } from './queries.ts'
import { advancedSince } from './replay.ts'

export interface AskInput {
  readonly reason: 'no_suggestion' | 'user_asked' | 'quota_replan'
  readonly about?: string
  readonly idempotencyKey: string
}

export interface Resolved {
  readonly subjectDispatchId?: string
  readonly suggestionIds: readonly string[]
}

const isRecommendation = (d: Dispatch): boolean => d.origin !== 'user' // F016：四种推荐来源

/** 同一条消息派出两个及以上派工 = 并行组（group_id = source_message_id）。 */
export function groupOf(deps: CoreDeps, d: Dispatch): readonly Dispatch[] {
  const source = d.source_message_id
  if (source === undefined) return [d]
  const members = deps.store.list('dispatches').filter(x => x.source_message_id === source)
  return members.length >= 2 ? members : [d]
}

function suggestionsOf(deps: CoreDeps, d: Dispatch): readonly HandoffSuggestion[] {
  const exec = latestExecutionOf(deps, d.dispatch_id)
  return exec === undefined ? [] : deps.store.list('handoff_suggestions').filter(s => s.execution_id === exec.execution_id).sort((a, b) => a.call_seq - b.call_seq)
}

export function lastAcceptedOf(deps: CoreDeps, d: Dispatch): HandoffSuggestion | undefined {
  return suggestionsOf(deps, d).filter(s => s.verdict === 'accepted').at(-1)
}

export function failedSuggestionsOf(deps: CoreDeps, d: Dispatch): readonly HandoffSuggestion[] {
  return suggestionsOf(deps, d).filter(s => s.verdict === 'rejected' || s.verdict === 'lapsed')
}

/** 用户发起的询问：校验 about，解析出 subject 与送出的建议。 */
export function resolveAsk(deps: CoreDeps, roomId: string, input: AskInput): Resolved | Rejection {
  const { store } = deps
  const needsAbout = input.reason !== 'user_asked'
  if (needsAbout && input.about === undefined) return reject('precondition_changed', '这类询问要指明是关于哪一次派工', 'about_required')
  let subject: Dispatch | undefined
  if (input.about !== undefined) {
    const about = store.get('dispatches', input.about)
    if (about === undefined || about.room_id !== roomId) return reject('precondition_changed', '指明的派工不在这个会话里', 'about_invalid')
    if (needsAbout && about.state !== 'settled' && !isRecommendation(about)) return reject('precondition_changed', '只能就已完成的派工或一条推荐发起', 'about_invalid')
    const parent = isRecommendation(about) ? about.parent_dispatch_id : about.dispatch_id
    subject = parent === undefined ? undefined : store.get('dispatches', parent)
  } else {
    subject = latestOpenSettled(deps, roomId)
  }
  if (subject === undefined) return { suggestionIds: [] }
  const ids = input.reason === 'no_suggestion' ? []
    : input.reason === 'quota_replan' ? failedSuggestionsOf(deps, subject).map(s => s.id)
      : groupOrdered(deps, subject)
  return { subjectDispatchId: subject.dispatch_id, suggestionIds: ids }
}

/** ③ 未给 about：同一范围里作用域尚未推进的最近一条 settled 派工。 */
function latestOpenSettled(deps: CoreDeps, roomId: string): Dispatch | undefined {
  return deps.store.list('dispatches')
    .filter(d => isSubjectCandidate(d) && d.room_id === roomId && d.state === 'settled' && d.settled_at !== undefined && !advancedSince(deps, d, d.settled_at))
    .sort((a, b) => (a.settled_at ?? '').localeCompare(b.settled_at ?? ''))
    .at(-1)
}

/** ③：subject 所在组内各成员最后一条 accepted 建议，按展示顺序（与冲突仲裁同一个函数，F005-CODE-018）。 */
function groupOrdered(deps: CoreDeps, subject: Dispatch): string[] {
  const picked = groupOf(deps, subject).flatMap(m => {
    const s = lastAcceptedOf(deps, m)
    return s === undefined ? [] : [{ item: s.id, ...(m.mode === undefined ? {} : { memberMode: m.mode }), args: s.args as unknown as HandoffSuggestionArgs, createdAt: Date.parse(s.created_at) }]
  })
  return suggestionDisplayOrder(picked)
}
