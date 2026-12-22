/**
 * T010 — Core storage domain 的声明（spec DR-007；design §3）。
 *
 * - **落盘标识**：逻辑名 `orkest-core`，落盘单元名 `orkest_core`——dsh 的 `UNIT_NAME_RE`
 *   （`^[a-z][a-z0-9_]*$`）不允许连字符，`defineDomain` 会在模块加载时直接抛错（F002 同坑）。
 *   单元名与表名改动 = 已落盘记录变成读不到也不报错的孤儿，由测试锁死字面量。
 * - **per-record + backup-and-skip**：记录数随使用增长；坏记录只影响自己（design §3 / DQ-001）。
 * - **新增字段一律 `.optional()`**（CLAUDE.md 静默失效清单第 2 条）：required 新字段会让旧记录
 *   被整批挪成 `.bak`，等于历史数据消失（T003 实测），升版本号救不了。
 * - schema 推导的类型与 `@qiaozhi/orkest-core-domain` 的记录类型双向一致，由测试的编译期断言守住。
 */
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import {
  APPROVAL_RULE_LIFETIMES, APPROVAL_TIERS, COMBO_LIMITS, COMBO_TIERS, CONTEXT_DELIVERIES, CONTEXT_REF_KINDS, CONTEXT_ROLES, COORDINATOR_OUTCOMES, COORDINATOR_TRIGGERS,
  DECLARED_OUTPUT_CALL_REJECTIONS, EVIDENCE_REJECT_FIELDS, EVIDENCE_REJECTIONS, DECLARED_OUTPUT_SETTLE_REJECTIONS, DISPATCH_FAILURE_CODES, DISPATCH_ORIGINS, EDGE_OUTCOMES, COMMAND_OUTCOME_RESULTS, FACET_SUBJECT_KINDS, INDEPENDENCE_VERDICTS,
  PARTICIPANT_ROLES, RECOMMENDATION_OUTCOMES, RECOMMENDATION_RULES, ROOM_END_REASONS, ROTATION_REASONS, RECOMMENDATION_SOURCES, SESSION_PRIMITIVES, SNAPSHOT_QUALITIES, WORK_MODES, WORKSPACE_SKIP_REASONS, WORKSPACE_SNAPSHOT_STATES,
} from '@qiaozhi/orkest-core-domain'
import type {
  AcceptanceReport, ApprovalRule, ApprovalTier, CollabMetaSnapshot, ComboTier, CoordinatorCall, Dispatch, ExecutionRef, FacetEnvelopeRecord, HandoffSuggestion, LifecycleEvent, Operation,
  OutputRefRecord, Project, RepoRef, Room, RoomMessage, RoomParticipant, Task, TaskGoalRevision, WorkspaceSnapshotRecord,
} from '@qiaozhi/orkest-core-domain'
import { z } from 'zod'

import { lifecycleEvents, revision, taskGoals } from './schema-f011.ts'
import { acceptanceReports, evidenceAccepted } from './schema-f016.ts'
import { F012_DISPATCH_FIELDS, F012_IDEMPOTENCY_FIELDS, F012_SNAPSHOT_FIELDS, projects, repoRefs } from './schema-f012.ts'
import { F014_DISPATCH_FIELDS, F014_EXECUTION_FIELDS, F014_PARTICIPANT_FIELDS } from './schema-f014.ts'
import { cliAccounts, cliLifecycle, cliManifest, cliOperations, modelRecommendRules } from './schema-f055.ts'
import type { CliAccountRecord, CliLifecycleRecord, CliManifestRecord, CliOperationRecord, ModelRecommendRuleRecord } from './schema-f055.ts'

export const CORE_DOMAIN_NAME = 'orkest-core'
export const CORE_DOMAIN_UNIT = CORE_DOMAIN_NAME.replaceAll('-', '_')

/**
 * F005 追加后四张（design §3）：新表不影响旧表的落盘目录，旧 domain 原样可开（`f005-records.test.ts` 实测锁住）。
 * F018 追加 `approval_rules`（同理，`approval-compat.test.ts` 锁住）。
 */
export const CORE_TABLES = [
  'tasks', 'rooms', 'participants', 'messages', 'dispatches', 'executions', 'operations', 'idempotency',
  'handoff_suggestions', 'combo_tiers', 'collab_meta_snapshots', 'coordinator_calls', 'approval_rules',
  'workspace_snapshots', 'outputs', 'facets', 'acceptance_reports', 'task_goals', 'lifecycle_events', 'projects', 'repo_refs',
  'cli_lifecycle', 'cli_manifest', 'cli_accounts', 'cli_operations', 'model_recommend_rules',
] as const

/** 幂等键 → 已创建对象（design §3 设计要点 2：重复提交返回同一对象不必扫描业务表）。 */
export interface IdempotencyRecord {
  readonly idempotency_key: string
  readonly kind: string
  readonly object_id: string
  readonly created_at: string
  /** F018-CODE-006：`create_task` 请求的初始审批档（规范化后）；重试比对它，而不是任务的当前档。修复前的记录没有。 */
  readonly approval_tier?: ApprovalTier
  /** F012（DR-008）：`create_task` 请求创建时的项目；重试比对用它，不比任务当前值。 */
  readonly project_id?: string
}

const id = z.string().min(1)
const at = z.string().min(1)
const ids = z.array(id).readonly()

/** F018（DR-001）：任务红线。v0.1 不设 `kind`。 */
const redLine = z.object({ id, pattern: z.string().min(1), label: z.string().min(1), builtin: z.literal(true).optional() })

const titleSource = z.enum(['manual', 'automatic', 'fallback']).optional()

const tasks = z.object({
  title_source: titleSource,
  task_id: id, key: z.string().optional(), project_id: id.optional(), title: z.string().optional(), goal: z.string(),
  lifecycle: z.enum(['open', 'closed', 'archived']),
  work_state: z.enum(['idle', 'queued', 'active', 'waiting', 'blocked', 'failed']),
  pinned: z.boolean(), starred: z.boolean(), created_at: at, updated_at: at, closed_at: at.optional(),
  // F018（DR-001）：optional、不回填；缺省由 core-domain 的 taskApprovalTier / taskRedLines 解读，空数组原样保留
  approval_tier: z.enum(APPROVAL_TIERS).optional(), red_lines: z.array(redLine).readonly().optional(),
  // F011（DR-003 / DR-004）：optional、不回填
  goal_revision: revision.optional(), archived_from: z.enum(['open', 'closed']).optional(), archived_at: at.optional(),
  // F043（DR-001）：optional、写一次、不回填
  scratch_path: z.string().min(1).optional(),
})

const rooms = z.object({
  title_source: titleSource,
  room_id: id, task_id: id.optional(), project_id: id.optional(), title: z.string(), state: z.enum(['active', 'ended']),
  coordinator_combo_ref: z.string().optional(), lead_participant_id: id.optional(), created_at: at, ended_at: at.optional(),
  // F011（DR-002）：optional、不回填
  linked_at: at.optional(), end_reason: z.enum(ROOM_END_REASONS).optional(),
  // BUG-20261012008 / F038（DR-002 / DR-004）：optional、不回填（静默失效 #2 / #11）——归档时刻；会话置顶；独立会话审批档
  archived_at: at.optional(), pinned: z.boolean().optional(), approval_tier: z.enum(APPROVAL_TIERS).optional(),
  // F043（DR-002）：optional、写一次、不回填（只对独立会话写）
  scratch_path: z.string().min(1).optional(),
})

const participants = z.object({
  participant_id: id, room_id: id, kind: z.enum(['user', 'agent']), combo_ref: z.string().optional(), role: z.enum(PARTICIPANT_ROLES).optional(),
  state: z.enum(['active', 'left']), joined_at: at, left_at: at.optional(), ...F014_PARTICIPANT_FIELDS,
})

const messages = z.object({
  message_id: id, room_id: id, seq: z.number().int().min(0), author_participant_id: id, body: z.string(),
  mentions: ids, body_digest: z.string().min(1), created_at: at,
  reply_to: z.object({ kind: z.enum(['message', 'execution']), id }).strict().optional(),
})

/** F004（design §3）：派工的上下文策略、装配引用、独立性结论与粘贴标记。 */
const modeSource = z.enum(['default', 'user'])
const sourceKey = z.object({ kind: z.enum(CONTEXT_REF_KINDS), id })
const contextPolicy = z.object({
  mode: z.enum(WORK_MODES), mode_source: modeSource, overridden: z.boolean(),
  override: z.object({ removed: z.array(sourceKey).readonly(), expanded: z.boolean() }).optional(),
  direction: z.enum(['narrowed', 'expanded', 'both']).optional(),
})
// F033：kind 追加 file（枚举只追加）；sha256 只在 file 类上写（optional）。
const contextRef = z.object({ kind: z.enum(CONTEXT_REF_KINDS), id, role: z.enum(CONTEXT_ROLES), delivery: z.enum(CONTEXT_DELIVERIES), sha256: z.string().optional(), goal_echo: z.literal(true).optional(), revision: revision.optional() })
const independence = z.object({
  verdict: z.enum(INDEPENDENCE_VERDICTS), newSession: z.boolean(), newParticipant: z.boolean(),
  sameCombo: z.boolean(), expanded: z.boolean(), subjectDispatchId: id,
})
const offset = z.number().int().min(0)
const pasteMark = z.object({ start: offset, end: offset })

/** F005（design §3）：推荐派工的来源、排期与处理结果。 */
const recommendation = z.object({
  source: z.enum(RECOMMENDATION_SOURCES), suggestion_id: id.optional(), coordinator_call_id: id.optional(),
  action: z.enum(['next_member', 'pause_until_quota', 'suggest_downgrade']), rule: z.enum(RECOMMENDATION_RULES), reason: z.string(),
  candidates: z.array(z.string()).readonly().optional(),
  excluded: z.array(z.object({ combo_ref: z.string(), reason: z.string() })).readonly().optional(),
  modified_from: z.object({ combo_ref: z.string(), mode: z.enum(WORK_MODES), instruction: z.string() }).optional(),
})
const scheduleCheck = z.object({ at, result: z.enum(['recovered', 'unreadable', 'postponed']), reason: z.string().optional() })
/** F033（ADR-0013 决策 3）：提交时的原语快照。 */
const primitivesSnapshot = z.object({ session: z.enum(SESSION_PRIMITIVES), required_roles: z.array(z.enum(CONTEXT_ROLES)).readonly(), adoption: z.boolean() })

const dispatches = z.object({
  // F005：origin 枚举追加两种推荐来源（只追加）。
  dispatch_id: id, room_id: id, task_id: id.optional(), origin: z.enum(DISPATCH_ORIGINS), source_message_id: id.optional(),
  target_participant_id: id, combo_snapshot: z.record(z.string(), z.string()).readonly(), instruction: z.string(),
  context_sources: ids, adoption: z.enum(['pending', 'adopted', 'reworked', 'redirected']),
  // F005 T011：追加 proposed（推荐派工）。枚举只追加，F003 / F004 的旧记录原样可读（静默失效清单 #2）。
  state: z.enum(['proposed', 'pending_start', 'submitted', 'settled', 'failed', 'cancelled']), idempotency_key: id,
  created_at: at, submitted_at: at.optional(), settled_at: at.optional(), failure_code: z.enum(DISPATCH_FAILURE_CODES).optional(),
  // BUG-20261009001：执行器同步拒绝的原因原文（optional，旧记录原样可读，静默失效清单 #2）。
  failure_detail: z.string().optional(),
  // F004：全部 optional，F003 历史派工原样可读、不回填（静默失效清单 #2 / #7）
  mode: z.enum(WORK_MODES).optional(), mode_source: modeSource.optional(), context_policy: contextPolicy.optional(),
  subject_dispatch_id: id.optional(), paste_marks: z.array(pasteMark).readonly().optional(),
  context_refs: z.array(contextRef).readonly().optional(), independence: independence.optional(), context_manual: z.boolean().optional(),
  review_context_expanded: z.boolean().optional(),
  // F005：全部 optional，历史派工原样可读、不回填（静默失效清单 #2 / #7）
  parent_dispatch_id: id.optional(), recommendation: recommendation.optional(), recommendation_outcome: z.enum(RECOMMENDATION_OUTCOMES).optional(),
  not_before: at.optional(), collab_meta_snapshot_id: id.optional(), confirmed_at: at.optional(), schedule_check: scheduleCheck.optional(),
  postponed_from: at.optional(),
  // F033：行为档案与行为组合实例归属，全部 optional、历史不回填（静默失效清单 #2 / #7）
  behavior_profile_id: id.optional(), primitives_snapshot: primitivesSnapshot.optional(),
  behavior_combo_instance_id: id.optional(), behavior_node_id: id.optional(), behavior_combo_def_version: id.optional(),
  subject_paths: z.array(z.string().min(1)).readonly().optional(), // F033 T039：检视对象为文件路径（相对工作区）
  // F033 T042：指令来自成员草稿（目标是检视时）
  instruction_origin: z.enum(['member_draft']).optional(),
  // F033 FR-018：失败已被用户确认（只对 failed 写）
  failure_acknowledged_at: at.optional(),
  // F018（DR-003）：交付时取的任务审批档；先写 handing_off intent，历史派工不回填（静默失效清单 #7 / #12）
  approval_tier_snapshot: z.enum(APPROVAL_TIERS).optional(),
  // F016：轨道（由行为组合节点派生冻结）与「验证」实例绑定的开发实例；随归属先入 intent，历史派工不回填（#2 / #7 / #23）
  track: z.enum(['impl', 'test']).optional(), behavior_bound_instance_id: id.optional(),
  // F016：执行节点的具名结果（只经 recordOutcome 写）
  node_outcome: z.object({
    outcome: z.enum(EDGE_OUTCOMES), source: z.enum(['evidence_check']), check_ref: z.string().min(1), recorded_at: at,
    // F016-CODE-073：逐条命令结论（返工指令据此渲染「命令 → 退出码 / 未运行 / 被拒」）；新增字段 optional（#2）
    detail: z.array(z.object({
      command: z.string(), result: z.enum(COMMAND_OUTCOME_RESULTS), exit_code: z.number().int().optional(), denied: z.boolean().optional(), observed: z.string().optional(),
    })).readonly().optional(),
  }).optional(),
  // F016：随派工下发的 Finding 摘要；推荐目标由系统缺省选取
  finding_brief: z.object({ ids: z.array(id).readonly(), text: z.string() }).optional(), target_defaulted: z.literal(true).optional(),
  cross_track_same_combo: z.array(id).readonly().optional(), ...F014_DISPATCH_FIELDS, ...F012_DISPATCH_FIELDS, // F014（DR-004 / DR-005）、F012（DR-003）
})

const executions = z.object({
  execution_id: id, dispatch_id: id, sequence: z.number().int().min(1), executor_id: id, runtime_id: id,
  executor_session_id: id,
  // F008：waiting_input 只追加枚举值（旧记录不受影响；回滚到旧版本时含新值的记录会被 backup-and-skip，同所有枚举扩展）。
  observed_state: z.enum(['starting', 'running', 'waiting_approval', 'waiting_input', 'completed', 'failed', 'stopped', 'interrupted', 'unknown']),
  cold_start: z.boolean(), started_at: at.optional(), ended_at: at.optional(), last_observed_at: at,
  first_visible_event_at: at.optional(), answer_digest: z.string().optional(),
  context_provenance: z.enum(['complete', 'incomplete']).optional(), rotated_from_session_id: id.optional(),
  // F043：换会话原因（optional，枚举只追加）
  rotation_reason: z.enum(ROTATION_REASONS).optional(),
  // F005（DR-007）
  host_tools_available: z.array(z.string()).readonly().optional(),
  host_tools_unavailable_reason: z.enum(['session_predates', 'cli_rejected', 'stub_unavailable']).optional(),
  host_tools_channel: z.enum(['text_block']).optional(), /* F040-CODE-006 */ handoff_block_verdict: z.enum(['accepted', 'rejected', 'none']).optional(), handoff_block_reason: z.string().optional(), /* CODE-027 */ saved_allow_rules: z.array(z.object({ action: z.string(), resource: z.string() })).readonly().optional(), saved_allow_unknown: z.string().optional(),
  // F035 FR-007：被 dsh 归档停止。optional，历史记录不回填（静默失效 #2）。
  stop_cause: z.enum(['dsh_archive']).optional(), ...F014_EXECUTION_FIELDS, // F014（DR-005）
})

const operations = z.object({
  operation_id: id, kind: z.enum(['send', 'dispatch_start', 'steer', 'stop', 'approval', 'reconcile', 'input_answer', 'lifecycle']),
  state: z.enum(['pending', 'settled', 'failed']), phase: z.string().optional(), room_id: id.optional(),
  message_id: id.optional(), participant_id: id.optional(), dispatch_id: id.optional(), execution_id: id.optional(),
  intent: z.unknown().optional(), outcome: z.string().optional(), created_at: at, settled_at: at.optional(),
  // F007-CODE-020
  delivery_revoked_at: at.optional(), delivery_revoked_reason: z.string().optional(),
})

const idempotency = z.object({ idempotency_key: id, kind: id, object_id: id, created_at: at, approval_tier: z.enum(APPROVAL_TIERS).optional(), ...F012_IDEMPOTENCY_FIELDS })

// ---------------------------------------------------------------- F005 的四张新表（design §3）

const handoffSuggestions = z.object({
  id, dispatch_id: id, execution_id: id, call_seq: z.number().int().min(1),
  args: z.record(z.string(), z.unknown()).readonly(),
  verdict: z.enum(['accepted', 'rejected', 'superseded', 'lapsed']),
  reasons: z.array(z.object({ code: z.string(), text: z.string() })).readonly(),
  lapsed_at: at.optional(), proposed_dispatch_id: id.optional(), observed_via: z.enum(['callback', 'observed']), observed_source: z.enum(['text_block']).optional(), created_at: at,
  // F033 T039：旧值映射前的原值、回到实现时被改写的组合（留痕，optional）
  mode_mapped_from: z.enum(WORK_MODES).optional(), target_rewritten_from: z.string().optional(),
  // F015（DR-004）：该次调用声明的交付件（规范化结果），optional、历史不回填
  declared_outputs: z.object({
    accepted: z.array(z.object({ path: z.string().min(1), title: z.string().optional() })).readonly(),
    rejected: z.array(z.object({ path: z.string(), reason: z.enum(DECLARED_OUTPUT_CALL_REJECTIONS) })).readonly(),
  }).optional(),
  // F016（DR-002）：该次调用的 evidence 受理结果，optional、历史不回填（条目内容由 Core 受理时按形状校验，这里只锁外层）
  evidence: z.object({
    accepted: evidenceAccepted,
    rejected: z.array(z.object({ field: z.enum(EVIDENCE_REJECT_FIELDS), index: z.number().int().min(0).optional(), reason: z.enum(EVIDENCE_REJECTIONS) })).readonly(),
  }).optional(),
})

const comboTiers = z.object({
  id, combo_ref: z.string().min(1), tier: z.enum(COMBO_TIERS), source: z.enum(['auto', 'import', 'user']), basis: z.string(), updated_at: at,
})

/** 协作元信息的封闭字段集合（ADR-0011 §4）：多一个字段就过不了 schema，不会被悄悄存进去。 */
const rateLimitWindow = z.object({ label: z.string(), usedPercent: z.number().optional(), resetsAt: z.number().optional() }).strict()
const collabMeta = z.object({
  combos: z.array(z.object({
    combo_ref: z.string(), label: z.string(), tier: z.enum(COMBO_TIERS).optional(), tier_source: z.enum(['auto', 'import', 'user']).optional(),
    quota: z.object({ state: z.enum(['ok', 'exhausted', 'unreadable']), windows: z.array(rateLimitWindow).readonly() }).strict(),
    in_flight: z.boolean(),
    cli_default: z.literal(true).optional(),
    availability: z.literal('unknown').optional(),
    catalog_reason: z.string().optional(), limits: z.array(z.enum(COMBO_LIMITS)).readonly().optional(), // BUG-20261023001
  }).strict()).readonly(),
  task: z.object({ goal: z.string() }).strict().nullable(),
  round: z.number().int().min(0),
  members: z.array(z.object({
    participant_id: id, combo_ref: z.string(), seq: z.number().int(), last_mode: z.enum(WORK_MODES).optional(),
    state: z.enum(['idle', 'in_flight', 'done', 'failed']),
  }).strict()).readonly(),
  // F033：当前节点的合法出边（optional；只改变新快照的 id，旧快照不变）
  // F016 T043：system 只追加（optional）——系统出边的合并投影。
  next_edges: z.array(z.object({ outcome: z.enum(EDGE_OUTCOMES), mode: z.enum(WORK_MODES).optional(), system: z.literal(true).optional() }).strict()).readonly().optional(),
  // F016 T041：检视对象派工的产出（引用 + 来源路径，不含标题；optional，旧快照不变）
  subject_outputs: z.array(z.object({ target_ref: z.string().min(1), source_path: z.string().min(1).optional() }).strict()).readonly().optional(),
}).strict()
const collabMetaSnapshots = z.object({ id, content: collabMeta, created_at: at })

const coordinatorCalls = z.object({
  id, room_id: id, task_id: id.optional(), trigger: z.enum(COORDINATOR_TRIGGERS), initiated_by: z.enum(['system', 'user']),
  group_id: id.optional(), subject_dispatch_id: id.optional(), carrier_combo_ref: z.string().min(1), collab_meta_snapshot_id: id,
  suggestion_ids: ids, input_fields: z.array(z.string()).readonly(), outcome: z.enum(COORDINATOR_OUTCOMES),
  sealed_session_ref: z.string().optional(), recommend_args: z.record(z.string(), z.unknown()).readonly().optional(),
  failure_reason: z.string().optional(), recommended_dispatch_id: id.optional(), duration_ms: z.number().min(0).optional(), created_at: at,
})

// ---------------------------------------------------------------- F018 的项目规则表（design §3；DR-002）

/** 新表没有旧记录，必需字段可以 required；`lifetime = 'dispatch'` 必带 `dispatch_id`（否则派工结算后无从判定失效）。 */
const approvalRules = z.object({
  rule_id: id, scope_root: z.string().min(1), tool: z.string().min(1), pattern: z.string().min(1),
  lifetime: z.enum(APPROVAL_RULE_LIFETIMES), dispatch_id: id.optional(), source_operation_id: id.optional(),
  created_at: at, revoked_at: at.optional(),
}).refine(r => r.lifetime !== 'dispatch' || r.dispatch_id !== undefined, { message: "lifetime = 'dispatch' 的规则必须带 dispatch_id", path: ['dispatch_id'] })

// ---------------------------------------------------------------- F015 的三张新表（design §3；DR-001 / DR-002 / DR-003）

/** dsh `attachments` 的文件引用（原样保存，读取必须带回 `name`）。 */
const attachmentRef = z.object({ attachmentId: z.string().regex(/^sha256:[0-9a-f]{64}$/), name: z.string().min(1), bytes: z.number().int().min(0) })
const declaredResult = z.object({
  path: z.string().min(1), title: z.string().optional(), origin: z.enum(['snapshot', 'capture']).optional(), blob: z.string().optional(),
  capture_ref: attachmentRef.optional(), captured_at: at.optional(), rejected: z.enum(DECLARED_OUTPUT_SETTLE_REJECTIONS).optional(),
  quality: z.enum(SNAPSHOT_QUALITIES).optional(),
})
const workspaceSnapshots = z.object({
  execution_id: id, dispatch_id: id, task_id: id.optional(), repo_key: z.string().optional(), workdir_rel: z.string().optional(), ...F012_SNAPSHOT_FIELDS,
  state: z.enum(WORKSPACE_SNAPSHOT_STATES), skip_reason: z.enum(WORKSPACE_SKIP_REASONS).optional(),
  before_tree: z.string().optional(), after_tree: z.string().optional(), before_at: at.optional(), after_at: at.optional(), window_start: at.optional(),
  failure: z.object({ phase: z.enum(['before', 'after']), code: z.string().min(1), detail: z.string().optional() }).optional(),
  declared_results: z.array(declaredResult).readonly().optional(), declared_settled_at: at.optional(),
})
const outputs = z.object({
  id, task_id: id, room_id: id.optional(), dispatch_id: id.optional(), execution_id: id.optional(), kind: z.string().min(1),
  target_ref: z.string().min(1), title: z.string(), owner_capability: z.string().min(1), created_at: at,
  // F016 请求：来源相对路径（optional，旧记录不回填，静默失效 #2）
  source_path: z.string().min(1).optional(),
})
const facets = z.object({
  id, owner_capability: z.string().min(1), subject_kind: z.enum(FACET_SUBJECT_KINDS), subject_id: id, facet_kind: z.string().min(1),
  schema_version: z.number().int().min(1), state_ref: z.string().min(1), summary: z.string().optional(), updated_at: at,
})

/**
 * 每张表的记录 schema。**不得**给它加 `z.ZodType<Task>` 之类的显式标注：那会把 `z.infer`
 * 固定成目标类型，测试里的双向类型对齐断言从此永远成立——漏字段、枚举缩小都不再报错。
 */
export const recordSchemas = {
  tasks, rooms, participants, messages, dispatches, executions, operations, idempotency,
  handoff_suggestions: handoffSuggestions, combo_tiers: comboTiers, collab_meta_snapshots: collabMetaSnapshots, coordinator_calls: coordinatorCalls,
  approval_rules: approvalRules, workspace_snapshots: workspaceSnapshots, outputs, facets,
  acceptance_reports: acceptanceReports, task_goals: taskGoals, lifecycle_events: lifecycleEvents, projects, repo_refs: repoRefs,
  cli_lifecycle: cliLifecycle, cli_manifest: cliManifest, cli_accounts: cliAccounts, cli_operations: cliOperations, model_recommend_rules: modelRecommendRules,
} as const

export const CORE_DOMAIN_SPEC = defineDomain({
  name: CORE_DOMAIN_UNIT, version: 1, compatibleVersions: [], layout: 'per-record', invalidRecords: 'backup-and-skip',
  tables: {
    tasks: domainTable<string, Task>(recordSchemas.tasks), rooms: domainTable<string, Room>(recordSchemas.rooms),
    participants: domainTable<string, RoomParticipant>(recordSchemas.participants), messages: domainTable<string, RoomMessage>(recordSchemas.messages),
    dispatches: domainTable<string, Dispatch>(recordSchemas.dispatches), executions: domainTable<string, ExecutionRef>(recordSchemas.executions),
    operations: domainTable<string, Operation>(recordSchemas.operations), idempotency: domainTable<string, IdempotencyRecord>(recordSchemas.idempotency),
    handoff_suggestions: domainTable<string, HandoffSuggestion>(recordSchemas.handoff_suggestions), combo_tiers: domainTable<string, ComboTier>(recordSchemas.combo_tiers),
    collab_meta_snapshots: domainTable<string, CollabMetaSnapshot>(recordSchemas.collab_meta_snapshots), coordinator_calls: domainTable<string, CoordinatorCall>(recordSchemas.coordinator_calls),
    approval_rules: domainTable<string, ApprovalRule>(recordSchemas.approval_rules), workspace_snapshots: domainTable<string, WorkspaceSnapshotRecord>(recordSchemas.workspace_snapshots),
    outputs: domainTable<string, OutputRefRecord>(recordSchemas.outputs), facets: domainTable<string, FacetEnvelopeRecord>(recordSchemas.facets),
    acceptance_reports: domainTable<string, AcceptanceReport>(recordSchemas.acceptance_reports), task_goals: domainTable<string, TaskGoalRevision>(recordSchemas.task_goals),
    lifecycle_events: domainTable<string, LifecycleEvent>(recordSchemas.lifecycle_events), projects: domainTable<string, Project>(recordSchemas.projects),
    repo_refs: domainTable<string, RepoRef>(recordSchemas.repo_refs),
    cli_lifecycle: domainTable<string, CliLifecycleRecord>(recordSchemas.cli_lifecycle), cli_manifest: domainTable<string, CliManifestRecord>(recordSchemas.cli_manifest),
    cli_accounts: domainTable<string, CliAccountRecord>(recordSchemas.cli_accounts), cli_operations: domainTable<string, CliOperationRecord>(recordSchemas.cli_operations),
    model_recommend_rules: domainTable<string, ModelRecommendRuleRecord>(recordSchemas.model_recommend_rules),
  },
})
