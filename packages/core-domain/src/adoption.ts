/**
 * F004 T028 — `Dispatch.adoption` 的判定：首个决定性事件定值（spec FR-009 / DR-006；design §5）。
 *
 * 事件 = 同一 Task（无 Task 时同一 Room）里 D 结算之后进入 submitted 的另一条派工 E，按 submitted_at 升序；
 * 与 D 同一条用户消息的派工不算。按表逐行匹配，第一条命中的行生效；一经判定不再改变，不设时间窗。
 * 判定只由持久记录决定，重启后重算结果一致——写回 `Dispatch.adoption` 视为缓存。
 */
import type { DispatchPurpose } from './f014-records.ts'
import { advancesScope } from './scope-advance.ts'
import { BEHAVIOR_PROFILE } from './behavior-profile.ts'
import type { DispatchAdoption, DispatchState, WorkMode } from './model.ts'

/** 判定所需的派工事实（服务层从 Dispatch 与 stop operation 取）。 */
export interface AdoptionFacts {
  readonly dispatch_id: string
  readonly room_id: string
  /** **有效任务**（调用方经 `effectiveTaskOf` 填；F011 FR-013）——不是派工上的 `task_id` 快照，转成任务前的派工也落进任务范围。 */
  readonly task_id?: string
  readonly mode?: WorkMode
  readonly target_participant_id: string
  readonly source_message_id?: string
  readonly state: DispatchState
  /** 被用户主动停止而结算（F003 Q-002）。 */
  readonly stopped: boolean
  readonly submitted_at?: string
  /** F014：不可省略（`advancesScope` 的联合类型后一支锁它，design §5）。 */
  readonly purpose: DispatchPurpose | undefined
  readonly settled_at?: string
  /** 验证派工验证的那条（`independence.subjectDispatchId`）。 */
  readonly subject_dispatch_id?: string
  /** 返工派工装配的「结果」（`context_refs` 中 role = result 的派工 id）。 */
  readonly result_dispatch_id?: string
  /** F033：开发里沿 fail 边（检视不通过）回到的实现——视同返工（design §2「采纳判定」）。 */
  readonly from_fail_edge?: boolean
}

/** 进采纳判定读行为档案的原语（F033 T038）；没有 mode 的历史派工不判定。 */
const inAdoption = (mode: WorkMode | undefined): mode is WorkMode => mode !== undefined && BEHAVIOR_PROFILE[mode].primitives.adoption

/** F033：沿 fail 边回到的实现「视同返工」——判定表里一律按返工对待（design §2「采纳判定」）。 */
function asJudged(x: AdoptionFacts): AdoptionFacts {
  return x.mode === 'implement' && x.from_fail_edge === true ? { ...x, mode: 'rework' } : x
}

/**
 * @param acceptanceCovered - F016（spec §8 Q-002）：该范围内全部「验收通过」上报覆盖的派工 id 之并集（粘滞：之后的「不通过」不撤销）。
 *   在其中的派工判 `adopted`，先于下表的事件规则。
 * @param closedAt - F011（FR-010，F004 规则表「Task 进入 closed」一行）：有效任务的关闭时刻。只作用于逐事件匹配到底**仍无决定性事件**
 *   且在关闭前已结算的派工（判 `adopted`）；第 6 行（同模式同成员续作）在循环里返回的 pending 是**被取代**，永久不再判。
 */
export function judgeAdoption(raw: AdoptionFacts, rawScope: readonly AdoptionFacts[], acceptanceCovered?: ReadonlySet<string>, closedAt?: string): DispatchAdoption {
  const d = asJudged(raw)
  const scope = rawScope.map(asJudged)
  const settledAt = d.settled_at
  if (!inAdoption(d.mode) || d.state !== 'settled' || d.stopped || settledAt === undefined) return 'pending'
  if (acceptanceCovered?.has(d.dispatch_id) === true) return 'adopted'
  const inScope = (e: AdoptionFacts) => (d.task_id !== undefined ? e.task_id === d.task_id : e.room_id === d.room_id)
  const events = scope
    .filter(e => e.dispatch_id !== d.dispatch_id && inScope(e) && advancesScope(e) && (e.submitted_at ?? '') > settledAt) // F014：摘要派工不算下一次提交
    .filter(e => d.source_message_id === undefined || e.source_message_id !== d.source_message_id)
    .sort((a, b) => (a.submitted_at ?? '').localeCompare(b.submitted_at ?? '') || a.dispatch_id.localeCompare(b.dispatch_id))
  for (const e of events) {
    if (!inAdoption(e.mode)) continue // 历史派工不推断；讨论只是在问（第 1 行）
    if (e.mode === 'rework' && e.result_dispatch_id === d.dispatch_id) return 'reworked' // 第 2 行（F033：来自 fail 边的实现已按返工对待）
    if (d.mode === 'verify' && e.mode === 'verify') {
      if (d.subject_dispatch_id !== undefined && e.subject_dispatch_id === d.subject_dispatch_id) return 'redirected' // 第 3 行
      continue // 第 4 行：验证的不是同一条
    }
    if (d.mode === 'research' && e.mode === 'research') continue // 第 4 行：调研每次都建新参与者（并行调研已取消，保留用于历史）
    if (e.mode === d.mode) return e.target_participant_id !== d.target_participant_id ? 'redirected' : 'pending' // 第 5 / 6 行（第 6 行 = 被续作取代，关闭也不判）
    if ((d.mode === 'implement' || d.mode === 'rework') && e.mode === 'verify') continue // 第 7 行
    return 'adopted' // 第 8 行
  }
  // 无决定性事件：任务关闭（晚于结算）即采纳（F011 FR-010）。
  return closedAt !== undefined && closedAt > settledAt ? 'adopted' : 'pending'
}
