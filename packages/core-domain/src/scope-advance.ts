/**
 * F014 T025（spec FR-016；design §5「摘要派工不推进作用域」）——摘要派工的两个谓词与换会话的派生判定。
 *
 * 所有判「作用域已推进」「以派工为主题」的地方一律经这两个谓词（登记制门禁：`core-service/tests/scope-advance-registry.test.ts`）。
 * 后一支只锁 `purpose` 为**不可省略**的键：视图漏了它、或把它声明成 optional，都编译不过（逐个列消费方会漏，见检视 F014-DOC-004）。
 */
import type { DispatchPurpose, SessionRotation } from './f014-records.ts'
import type { Dispatch, RoomParticipant } from './model.ts'

export type ScopeView = Dispatch | { readonly submitted_at?: string; readonly purpose: DispatchPurpose | undefined }

/** 这条派工的提交推进了作用域（摘要派工不算）。 */
export function advancesScope(d: ScopeView): boolean {
  return d.submitted_at !== undefined && d.purpose !== 'session_summary'
}

/** 这条派工能当协作的主题（摘要派工不能）。 */
export function isSubjectCandidate(d: ScopeView): boolean {
  return d.purpose !== 'session_summary'
}

/**
 * 已结束的摘要派工：不当「成员最近一条派工」，不顶掉更早的失败，也不算任务已完成（F014-CODE-012）。
 * 在飞的摘要照常计入：成员被它占着，等审批要能看见（F014-CODE-019）。
 */
export function isEndedSummary(d: Pick<Dispatch, 'purpose' | 'state'>): boolean {
  return d.purpose === 'session_summary' && (d.state === 'settled' || d.state === 'failed')
}

/** 上下文占用超过窗口这个比例即「会话较长」（design §5，收口门数据再调）。 */
export const LONG_SESSION_RATIO = 0.8

/**
 * 换会话请求是否待生效（DR-004）：有请求、没作废、还没有派工消费它。「已消费」从派工派生（`session_summary_of` 只随 submitted 落盘），
 * 所以提交与崩溃之间不会出现再换一次；`start_interrupted` 的派工不带它，请求仍待生效。
 */
export function pendingRotationOf(participant: Pick<RoomParticipant, 'session_rotation'>, dispatches: readonly Pick<Dispatch, 'session_summary_of'>[]): SessionRotation | undefined {
  const r = participant.session_rotation
  if (r === undefined || r.voided_at !== undefined) return undefined
  return dispatches.some(d => d.session_summary_of === r.summary_dispatch_id) ? undefined : r
}
