/**
 * F005 的记录类型（design §3，DR-001 / DR-002 / DR-003 / DR-006 / DR-007）。
 *
 * 存储形状在 `core-storage/src/schema.ts`，两边由编译期断言双向对齐。新增字段一律 optional、枚举只追加（静默失效清单 #2），
 * 历史记录不回填（#7）。写入一律经 `CoreStore.put`（#11）。
 */

import type { DeclaredEvidence, DeclaredOutputs, WorkMode } from '@qiaozhi/orkest-contracts'

import type { CollabMeta } from './collab-meta.ts'
import type { ComboTierValue } from './handoff-rules.ts'
import type { ScheduleCheckResult } from './not-before.ts'

/** F016 只追加：「验证」组合系统出边 / `recordOutcome` 落的推荐、能力（插件）经 `proposeForCapability` 落的推荐（design §3「推荐的来源」）。 */
export const DISPATCH_ORIGINS = ['user', 'member_recommended', 'coordinator_recommended', 'system_recommended', 'capability_recommended'] as const
export type DispatchOrigin = (typeof DISPATCH_ORIGINS)[number]

export const RECOMMENDATION_OUTCOMES = ['accepted_as_is', 'accepted_modified', 'rejected', 'expired'] as const
export type RecommendationOutcome = (typeof RECOMMENDATION_OUTCOMES)[number]

export const RECOMMENDATION_RULES = ['member_handoff', 'arbitration_merge', 'coordinator', 'system_edge', 'capability_request'] as const
/** 推荐的来源（F016 只追加 system / capability：都不是成员或协调者的先手，不计入先手推荐率）。 */
export const RECOMMENDATION_SOURCES = ['member', 'coordinator', 'system', 'capability'] as const

/** 是推荐派工（等用户确认的 proposed / 由推荐确认来的）：四种推荐来源都算。 */
export function isRecommendationOrigin(origin: DispatchOrigin): boolean {
  return origin !== 'user'
}

/** `Dispatch.recommendation`：推荐的来源、理由、候选与排除原因。 */
export interface DispatchRecommendation {
  readonly source: (typeof RECOMMENDATION_SOURCES)[number]
  readonly suggestion_id?: string
  readonly coordinator_call_id?: string
  readonly action: 'next_member' | 'pause_until_quota' | 'suggest_downgrade'
  readonly rule: (typeof RECOMMENDATION_RULES)[number]
  readonly reason: string
  readonly candidates?: readonly string[]
  readonly excluded?: readonly { readonly combo_ref: string; readonly reason: string }[]
  /** 修改后确认：原推荐的快照。 */
  readonly modified_from?: { readonly combo_ref: string; readonly mode: WorkMode; readonly instruction: string }
}

export interface ScheduleCheck {
  readonly at: string
  readonly result: ScheduleCheckResult
  /** F033 FR-016：结论的补充原因（连续探测未知后才落 `unreadable` 时写「探测未知」）。 */
  readonly reason?: string
}

/** 每次 `handoff` 调用一条（含被拒、被取代与失效的）：审计「成员说了什么、Core 怎么判」。 */
export interface HandoffSuggestion {
  /** `H(execution_id, call_seq)`：确定性，重放幂等。 */
  readonly id: string
  readonly dispatch_id: string
  readonly execution_id: string
  readonly call_seq: number
  /** 原始入参（被拒的调用也原样留下，因此不按合法形状收窄）。 */
  readonly args: Readonly<Record<string, unknown>>
  readonly verdict: 'accepted' | 'rejected' | 'superseded' | 'lapsed'
  readonly reasons: readonly { readonly code: string; readonly text: string }[]
  readonly lapsed_at?: string
  readonly proposed_dispatch_id?: string
  readonly observed_via: 'callback' | 'observed'
  /** F040 FR-011：来自回答末尾的文本交接块（`observed_via` 恒为 observed）；缺省 = 工具调用。 */
  readonly observed_source?: 'text_block'
  readonly created_at: string
  /** F033：旧会话建议了旧值（plan / rework / research）时映射前的原值（ADR-0013 决策 3 的留痕）。 */
  readonly mode_mapped_from?: WorkMode
  /** F033：回到实现时目标被改写为原作者，建议原本给的组合（design §2「回到实现」）。 */
  readonly target_rewritten_from?: string
  /** F015（DR-004）：该次调用声明的交付件（规范化结果）；writer 与 `handoff` 受理相同。 */
  readonly declared_outputs?: DeclaredOutputs
  /** F016（DR-002）：该次调用的 evidence 受理结果（形状 / 节点校验后）；optional、历史不回填。 */
  readonly evidence?: DeclaredEvidence
}

/** 执行组合的能力档次。键 = `combo_ref` 的哈希（combo_ref 含 `/` 与 `%`，不是 path-safe，DR-003）。 */
export interface ComboTier {
  readonly id: string
  readonly combo_ref: string
  readonly tier: ComboTierValue
  readonly source: 'auto' | 'import' | 'user'
  readonly basis: string
  readonly updated_at: string
}

/** 协作元信息快照：内容寻址、不可变。 */
export interface CollabMetaSnapshot {
  readonly id: string
  readonly content: CollabMeta
  readonly created_at: string
}

export const COORDINATOR_TRIGGERS = ['conflict', 'no_suggestion', 'user_asked', 'quota_replan'] as const
export const COORDINATOR_OUTCOMES = ['pending', 'recommended', 'no_next_step', 'failed'] as const

/** 每次协调调用一条：承担 SOP 原则 3 的归属（协调不是派工，ADR-0011 修订第 4 条）。 */
export interface CoordinatorCall {
  /** `H(room_id, trigger_key)`：同一触发重放幂等。 */
  readonly id: string
  readonly room_id: string
  readonly task_id?: string
  readonly trigger: (typeof COORDINATOR_TRIGGERS)[number]
  readonly initiated_by: 'system' | 'user'
  /** 组级调用（conflict、并行组整组的 quota_replan）所属并行组。 */
  readonly group_id?: string
  readonly subject_dispatch_id?: string
  readonly carrier_combo_ref: string
  readonly collab_meta_snapshot_id: string
  readonly suggestion_ids: readonly string[]
  readonly input_fields: readonly string[]
  readonly outcome: (typeof COORDINATOR_OUTCOMES)[number]
  readonly sealed_session_ref?: string
  readonly recommend_args?: Readonly<Record<string, unknown>>
  readonly failure_reason?: string
  readonly recommended_dispatch_id?: string
  readonly duration_ms?: number
  readonly created_at: string
}

export type { ScheduleCheckResult }
