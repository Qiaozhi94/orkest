/**
 * T010 — Core storage domain 的声明（spec DR-007；design §3）。
 *
 * 锁三类会「静默失效」的东西：
 * 1. 落盘标识（单元名 / 表名）：改名 = 已落盘记录变成读不到也不报错的孤儿；
 * 2. optional 字段：新增字段被写成 required，旧记录会被 `backup-and-skip` 静默挪走
 *    （CLAUDE.md 静默失效清单第 2 条，T003 实测）；
 * 3. 上游版本：peer 精确版本（ADR-0004，T004 锁定；F035 起 `0.2.1-alpha.1`）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import type {
  AcceptanceReport, ApprovalRule, CollabMetaSnapshot, ComboTier, CoordinatorCall, Dispatch, ExecutionRef, FacetEnvelopeRecord, HandoffSuggestion, LifecycleEvent, Operation, OutputRefRecord, Room,
  RoomMessage, RoomParticipant, Task, TaskGoalRevision, WorkspaceSnapshotRecord,
  Project, RepoRef,
} from '@qiaozhi/orkest-core-domain'
import type { z } from 'zod'

import { CORE_DOMAIN_NAME, CORE_DOMAIN_SPEC, CORE_DOMAIN_UNIT, CORE_TABLES, recordSchemas } from '../src/index.ts'
import type { IdempotencyRecord } from '../src/index.ts'

/** 编译期：schema 推导出的类型与 core-domain 的记录类型双向一致（不一致 typecheck 红）。 */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
const typeAlignment: {
  tasks: Same<z.infer<typeof recordSchemas.tasks>, Task>
  rooms: Same<z.infer<typeof recordSchemas.rooms>, Room>
  participants: Same<z.infer<typeof recordSchemas.participants>, RoomParticipant>
  messages: Same<z.infer<typeof recordSchemas.messages>, RoomMessage>
  dispatches: Same<z.infer<typeof recordSchemas.dispatches>, Dispatch>
  executions: Same<z.infer<typeof recordSchemas.executions>, ExecutionRef>
  operations: Same<z.infer<typeof recordSchemas.operations>, Operation>
  idempotency: Same<z.infer<typeof recordSchemas.idempotency>, IdempotencyRecord>
  handoff_suggestions: Same<z.infer<typeof recordSchemas.handoff_suggestions>, HandoffSuggestion>
  combo_tiers: Same<z.infer<typeof recordSchemas.combo_tiers>, ComboTier>
  collab_meta_snapshots: Same<z.infer<typeof recordSchemas.collab_meta_snapshots>, CollabMetaSnapshot>
  coordinator_calls: Same<z.infer<typeof recordSchemas.coordinator_calls>, CoordinatorCall>
  approval_rules: Same<z.infer<typeof recordSchemas.approval_rules>, ApprovalRule>
  workspace_snapshots: Same<z.infer<typeof recordSchemas.workspace_snapshots>, WorkspaceSnapshotRecord>
  outputs: Same<z.infer<typeof recordSchemas.outputs>, OutputRefRecord>
  facets: Same<z.infer<typeof recordSchemas.facets>, FacetEnvelopeRecord>
  acceptance_reports: Same<z.infer<typeof recordSchemas.acceptance_reports>, AcceptanceReport>
  task_goals: Same<z.infer<typeof recordSchemas.task_goals>, TaskGoalRevision>
  lifecycle_events: Same<z.infer<typeof recordSchemas.lifecycle_events>, LifecycleEvent>
  projects: Same<z.infer<typeof recordSchemas.projects>, Project>
  repo_refs: Same<z.infer<typeof recordSchemas.repo_refs>, RepoRef>
} = { tasks: true, rooms: true, participants: true, messages: true, dispatches: true, executions: true, operations: true, idempotency: true, handoff_suggestions: true, combo_tiers: true, collab_meta_snapshots: true, coordinator_calls: true, approval_rules: true, workspace_snapshots: true, outputs: true, facets: true, acceptance_reports: true, task_goals: true, lifecycle_events: true, projects: true, repo_refs: true }

/**
 * 编译期：键集合也必须一致。结构化互相赋值查不出「schema 少了一个可选字段」——少掉的字段会被
 * zod 静默剥离，写进去的值再也读不回来（补测：变异存活项）。
 */
const keyAlignment: {
  tasks: Same<keyof z.infer<typeof recordSchemas.tasks>, keyof Task>
  rooms: Same<keyof z.infer<typeof recordSchemas.rooms>, keyof Room>
  participants: Same<keyof z.infer<typeof recordSchemas.participants>, keyof RoomParticipant>
  messages: Same<keyof z.infer<typeof recordSchemas.messages>, keyof RoomMessage>
  dispatches: Same<keyof z.infer<typeof recordSchemas.dispatches>, keyof Dispatch>
  executions: Same<keyof z.infer<typeof recordSchemas.executions>, keyof ExecutionRef>
  operations: Same<keyof z.infer<typeof recordSchemas.operations>, keyof Operation>
  idempotency: Same<keyof z.infer<typeof recordSchemas.idempotency>, keyof IdempotencyRecord>
  handoff_suggestions: Same<keyof z.infer<typeof recordSchemas.handoff_suggestions>, keyof HandoffSuggestion>
  combo_tiers: Same<keyof z.infer<typeof recordSchemas.combo_tiers>, keyof ComboTier>
  collab_meta_snapshots: Same<keyof z.infer<typeof recordSchemas.collab_meta_snapshots>, keyof CollabMetaSnapshot>
  coordinator_calls: Same<keyof z.infer<typeof recordSchemas.coordinator_calls>, keyof CoordinatorCall>
  approval_rules: Same<keyof z.infer<typeof recordSchemas.approval_rules>, keyof ApprovalRule>
  workspace_snapshots: Same<keyof z.infer<typeof recordSchemas.workspace_snapshots>, keyof WorkspaceSnapshotRecord>
  outputs: Same<keyof z.infer<typeof recordSchemas.outputs>, keyof OutputRefRecord>
  facets: Same<keyof z.infer<typeof recordSchemas.facets>, keyof FacetEnvelopeRecord>
  acceptance_reports: Same<keyof z.infer<typeof recordSchemas.acceptance_reports>, keyof AcceptanceReport>
  task_goals: Same<keyof z.infer<typeof recordSchemas.task_goals>, keyof TaskGoalRevision>
  lifecycle_events: Same<keyof z.infer<typeof recordSchemas.lifecycle_events>, keyof LifecycleEvent>
  projects: Same<keyof z.infer<typeof recordSchemas.projects>, keyof Project>
  repo_refs: Same<keyof z.infer<typeof recordSchemas.repo_refs>, keyof RepoRef>
} = { tasks: true, rooms: true, participants: true, messages: true, dispatches: true, executions: true, operations: true, idempotency: true, handoff_suggestions: true, combo_tiers: true, collab_meta_snapshots: true, coordinator_calls: true, approval_rules: true, workspace_snapshots: true, outputs: true, facets: true, acceptance_reports: true, task_goals: true, lifecycle_events: true, projects: true, repo_refs: true }

const AT = '2026-09-23T10:00:00.000Z'

/** 每张表一条「只含必填字段」的样本：它能通过 = 没有字段被意外写成 required。 */
const MINIMAL: Record<(typeof CORE_TABLES)[number], Record<string, unknown>> = {
  tasks: { task_id: 't', goal: 'g', lifecycle: 'open', work_state: 'idle', pinned: false, starred: false, created_at: AT, updated_at: AT },
  rooms: { room_id: 'r', title: 'r', state: 'active', created_at: AT },
  participants: { participant_id: 'p', room_id: 'r', kind: 'user', state: 'active', joined_at: AT },
  messages: { message_id: 'm', room_id: 'r', seq: 1, author_participant_id: 'p', body: 'b', mentions: [], body_digest: 'd', created_at: AT },
  dispatches: {
    dispatch_id: 'd', room_id: 'r', origin: 'user', target_participant_id: 'p', combo_snapshot: {}, instruction: 'i',
    context_sources: [], adoption: 'pending', state: 'pending_start', idempotency_key: 'k', created_at: AT,
  },
  executions: {
    execution_id: 'e', dispatch_id: 'd', sequence: 1, executor_id: 'codex', runtime_id: 'local', executor_session_id: 's',
    observed_state: 'starting', cold_start: true, last_observed_at: AT,
  },
  operations: { operation_id: 'o', kind: 'send', state: 'pending', created_at: AT },
  idempotency: { idempotency_key: 'k', kind: 'create_task', object_id: 't', created_at: AT },
  handoff_suggestions: { id: 'h', dispatch_id: 'd', execution_id: 'e', call_seq: 1, args: {}, verdict: 'accepted', reasons: [], observed_via: 'callback', created_at: AT },
  combo_tiers: { id: 'ct', combo_ref: 'codex/x', tier: 'strong', source: 'auto', basis: 'b', updated_at: AT },
  collab_meta_snapshots: { id: 'cms', content: { combos: [], task: null, round: 0, members: [] }, created_at: AT },
  coordinator_calls: {
    id: 'cc', room_id: 'r', trigger: 'user_asked', initiated_by: 'user', carrier_combo_ref: 'dsh-native/p/m', collab_meta_snapshot_id: 'cms',
    suggestion_ids: [], input_fields: [], outcome: 'pending', created_at: AT,
  },
  approval_rules: { rule_id: 'ar', scope_root: '/repo', tool: 'Bash', pattern: 'npm test', lifetime: 'permanent', created_at: AT },
  workspace_snapshots: { execution_id: 'e', dispatch_id: 'd', state: 'pending_before' },
  outputs: { id: 'o', task_id: 't', kind: 'artifact', target_ref: 'artifact:a@1', title: 't', owner_capability: 'artifact', created_at: AT },
  facets: { id: 'f', owner_capability: 'artifact', subject_kind: 'task', subject_id: 't', facet_kind: 'k', schema_version: 1, state_ref: 's', updated_at: AT },
  // F016：验收结论上报
  acceptance_reports: { id: 'acr', task_id: 't', verdict: 'accepted', covered_dispatch_ids: [], source_acceptance_id: 'acc', owner_capability: 'evidence', reported_at: AT },
  // F011：目标版本与生命周期事件
  task_goals: { id: 'tgr', task_id: 't', revision: 1, goal: 'g', set_at: AT },
  lifecycle_events: { event_id: 'lce', kind: 'room_ended', actor: 'user', at: AT, detail: {} },
  projects: { project_id: 'prj', title: 't', state: 'active', created_at: AT, updated_at: AT },
  repo_refs: { repo_id: 'rep', project_id: 'prj', role: 'primary', resolved_path: '/p', display_name: 'p', created_at: AT, updated_at: AT },
  // F055：CLI 生命周期、初始化清单、账号资料、操作与模型推荐规则
  cli_lifecycle: { family_id: 'codex', state: 'attached', generation: 1, revision: 1, updated_at: AT },
  cli_manifest: { manifest_id: 'default', initialized: true, managed_families: ['codex'], version: 1, checksum: 'sha', updated_at: AT },
  cli_accounts: { record_id: 'codex__default', family_id: 'codex', account_id: 'default', executor_id: 'codex', profile_name: '工作账号', requires_reauth: false, updated_at: AT },
  cli_operations: { op_id: 'op_1', kind: 'attach', family_id: 'codex', generation: 1, stage: 'pending', input_digest: 'd', expected_revision: 0, created_at: AT, updated_at: AT },
  model_recommend_rules: { rule_id: 'mrec_1', executor_id: 'codex', model_id: 'gpt-6.2-astra', recommendable: false, updated_at: AT },
}

/** design §3 与 system-design §3 列出的全部可选字段：必须仍是 optional。 */
const OPTIONAL: Record<(typeof CORE_TABLES)[number], readonly string[]> = {
  tasks: ['key', 'project_id', 'title', 'closed_at', 'approval_tier', 'red_lines', 'goal_revision', 'archived_from', 'archived_at'],
  rooms: ['task_id', 'project_id', 'coordinator_combo_ref', 'ended_at', 'linked_at', 'end_reason'],
  participants: ['combo_ref', 'left_at'],
  messages: [],
  dispatches: [
    'workspace_path', 'reference_repo_ids',
    'task_id', 'source_message_id', 'submitted_at', 'settled_at', 'failure_code',
    // F004 T011（design §3）
    'mode', 'mode_source', 'context_policy', 'context_refs', 'independence', 'context_manual', 'subject_dispatch_id', 'paste_marks',
    // F005 T015（design §3）
    'parent_dispatch_id', 'recommendation', 'recommendation_outcome', 'not_before', 'collab_meta_snapshot_id', 'confirmed_at', 'schedule_check', 'postponed_from',
    // F018 T013（design §3）
    'approval_tier_snapshot',
    // F016（design §3）
    'track', 'behavior_bound_instance_id', 'node_outcome', 'finding_brief', 'target_defaulted',
  ],
  executions: ['started_at', 'ended_at', 'first_visible_event_at', 'answer_digest', 'context_provenance', 'rotated_from_session_id', 'host_tools_available', 'host_tools_unavailable_reason'],
  operations: ['phase', 'room_id', 'message_id', 'participant_id', 'dispatch_id', 'execution_id', 'intent', 'outcome', 'settled_at'],
  idempotency: ['project_id'],
  handoff_suggestions: ['lapsed_at', 'proposed_dispatch_id', 'declared_outputs'],
  combo_tiers: [],
  collab_meta_snapshots: [],
  coordinator_calls: ['task_id', 'group_id', 'subject_dispatch_id', 'sealed_session_ref', 'recommend_args', 'failure_reason', 'recommended_dispatch_id', 'duration_ms'],
  approval_rules: ['dispatch_id', 'source_operation_id', 'revoked_at'],
  // F015 T008（design §3）
  workspace_snapshots: ['task_id', 'repo_key', 'workdir_rel', 'worktree_root', 'skip_reason', 'before_tree', 'after_tree', 'before_at', 'after_at', 'window_start', 'failure', 'declared_results', 'declared_settled_at'],
  outputs: ['room_id', 'dispatch_id', 'execution_id', 'source_path'],
  facets: ['summary'],
  acceptance_reports: ['note'],
  task_goals: [],
  lifecycle_events: ['task_id', 'room_id'],
  projects: ['description'],
  repo_refs: ['removed_at'],
  cli_lifecycle: ['active_op_id', 'previous_state'],
  cli_manifest: ['migrated_at'],
  cli_accounts: ['deployment', 'binding_dir', 'binding_stamp', 'reauth_generation', 'reauth_evidence_ref', 'retired', 'exiting'],
  cli_operations: ['account_id', 'previous_family_state', 'previous_account_reauth', 'target_bindings', 'namespace_plans', 'cleanup_results', 'result_summary', 'error'],
  model_recommend_rules: ['config_id'],
}

test('落盘标识锁死：单元名 orkest_core（逻辑名 orkest-core），满足 UNIT_NAME_RE', () => {
  assert.equal(CORE_DOMAIN_NAME, 'orkest-core')
  assert.equal(CORE_DOMAIN_UNIT, 'orkest_core')
  assert.equal(CORE_DOMAIN_SPEC.name, 'orkest_core')
  assert.match(CORE_DOMAIN_SPEC.name, /^[a-z][a-z0-9_]*$/)
})

test('design §3：version 1、per-record 布局、backup-and-skip、首个 schema 无兼容版本', () => {
  assert.equal(CORE_DOMAIN_SPEC.version, 1)
  assert.equal(CORE_DOMAIN_SPEC.layout, 'per-record')
  assert.equal(CORE_DOMAIN_SPEC.invalidRecords, 'backup-and-skip')
  assert.deepEqual(CORE_DOMAIN_SPEC.compatibleVersions ?? [], [])
})

test('二十六张表的表名锁死（F005/F018/F015/F016/F011/F012/F055：锁定扩大，不是放宽）', () => {
  const expected = [
    'tasks', 'rooms', 'participants', 'messages', 'dispatches', 'executions', 'operations', 'idempotency',
    'handoff_suggestions', 'combo_tiers', 'collab_meta_snapshots', 'coordinator_calls', 'approval_rules',
    'workspace_snapshots', 'outputs', 'facets', 'acceptance_reports', 'task_goals', 'lifecycle_events', 'projects', 'repo_refs',
    'cli_lifecycle', 'cli_manifest', 'cli_accounts', 'cli_operations', 'model_recommend_rules',
  ]
  assert.deepEqual([...CORE_TABLES], expected)
  assert.deepEqual(Object.keys(CORE_DOMAIN_SPEC.tables).sort(), [...expected].sort())
  const tables: Record<string, { valueSchema: unknown } | undefined> = CORE_DOMAIN_SPEC.tables
  for (const name of expected) assert.equal(tables[name]?.valueSchema, recordSchemas[name as keyof typeof recordSchemas])
})

test('只含必填字段的记录可以通过：没有字段被意外写成 required', () => {
  for (const table of CORE_TABLES) {
    const parsed = recordSchemas[table].safeParse(MINIMAL[table])
    assert.ok(parsed.success, `${table}: ${parsed.success ? '' : parsed.error.message}`)
  }
})

test('每个必填字段缺失都被拒；可选字段缺失不被拒', () => {
  for (const table of CORE_TABLES) {
    for (const field of Object.keys(MINIMAL[table])) {
      const { [field]: _dropped, ...rest } = MINIMAL[table]
      assert.equal(recordSchemas[table].safeParse(rest).success, false, `${table}.${field} 应为必填`)
    }
    for (const field of OPTIONAL[table]) {
      assert.ok(recordSchemas[table].safeParse(MINIMAL[table]).success, `${table}.${field} 缺失时仍应通过`)
    }
  }
})

test('枚举字段拒绝词表外的值', () => {
  const bad: [(typeof CORE_TABLES)[number], string, unknown][] = [
    ['tasks', 'lifecycle', 'deleted'],
    // F005 T011 起 proposed 是合法状态（推荐派工）；这里换一个词表外的值，负例仍有效。
    ['dispatches', 'state', 'queued'],
    ['dispatches', 'adoption', 'maybe'],
    ['executions', 'observed_state', 'idle'],
    ['operations', 'kind', 'delete'],
    ['participants', 'kind', 'coordinator'],
    // F018 T013
    ['tasks', 'approval_tier', 'loose'],
    ['dispatches', 'approval_tier_snapshot', 'none'],
    ['approval_rules', 'lifetime', 'session'],
  ]
  for (const [table, field, value] of bad) {
    assert.equal(recordSchemas[table].safeParse({ ...MINIMAL[table], [field]: value }).success, false, `${table}.${field}=${String(value)}`)
  }
})

test('完整记录（含全部可选字段）可以通过，且可选字段原样保留', () => {
  const full = {
    ...MINIMAL.executions, started_at: AT, ended_at: AT, first_visible_event_at: AT, answer_digest: 'a',
    context_provenance: 'incomplete', rotated_from_session_id: 'old',
  }
  assert.deepEqual(recordSchemas.executions.parse(full), full)
})

test('T004：dsh-storage-domain 以 peer 精确版本声明，等于根 orkest.dsh.version（ADR-0004；F052 起不再写死版本）', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { peerDependencies?: Record<string, string> }
  const pinned = (JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as { orkest: { dsh: { version: string } } }).orkest.dsh.version
  assert.equal(manifest.peerDependencies?.['@deepseek-ai/dsh-storage-domain'], pinned)
})

void typeAlignment
void keyAlignment

test('序号约束：messages.seq 为非负整数，executions.sequence 为正整数（补测：变异存活项）', () => {
  for (const seq of [-1, 1.5]) assert.equal(recordSchemas.messages.safeParse({ ...MINIMAL.messages, seq }).success, false, `seq=${seq}`)
  for (const sequence of [0, 1.5]) assert.equal(recordSchemas.executions.safeParse({ ...MINIMAL.executions, sequence }).success, false, `sequence=${sequence}`)
})
