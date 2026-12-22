/**
 * F055（DR-001 / FR-004 / FR-005 / FR-007）：CLI 生命周期、初始化清单、账号资料、未完成操作与模型级推荐参与规则五张新表。
 * 全部为全新表，不改写历史记录，不影响旧表的 per-record 落盘目录；主键均要求 path-safe。
 */
import { z } from 'zod'

const id = z.string().min(1)
const at = z.string().min(1)

export const F055_LIFECYCLE_STATES = ['attached', 'disabled', 'draining', 'cleaning_credentials', 'removed'] as const
export const F055_CLEANUP_OUTCOMES = ['verified_signed_out', 'signed_in', 'unknown', 'failed', 'manual_required', 'target_changed'] as const
export const F055_OP_KINDS = ['attach', 'edit_path', 'disable', 'enable', 'remove_family', 'remove_account', 'restore_account'] as const
export const F055_OP_STAGES = ['pending', 'verifying', 'writing_settings', 'committing', 'draining', 'cleaning', 'completed', 'cancelled', 'failed', 'manual_required'] as const

const namespacePlan = z.object({
  namespace: z.string().min(1),
  field: z.string().min(1).optional(),
  baseline_revision: z.number().int().min(0).optional(),
  planned_digest: z.string().min(1),
  planned_value_json: z.string().optional(),
  previous_value_json: z.string().optional(),
  written_revision: z.number().int().min(0).optional(),
  verified: z.boolean(),
})

const cleanupEntry = z.object({
  account_id: id,
  executor_id: id,
  profile_name: z.string().min(1),
  outcome: z.enum(F055_CLEANUP_OUTCOMES),
  reason: z.string(),
  manual_steps: z.string().optional(),
  binding_stamp: z.string().optional(),
  ever_verified_signed_out: z.boolean().optional(),
  checked_at: at,
})

const targetBinding = z.object({
  account_id: id,
  executor_id: id,
  profile_name: z.string().min(1),
  binding_stamp: z.string().optional(),
  shared_scope: z.string().optional(),
})

export const cliLifecycle = z.object({
  family_id: id,
  state: z.enum(F055_LIFECYCLE_STATES),
  generation: z.number().int().min(1),
  revision: z.number().int().min(1),
  active_op_id: id.optional(),
  previous_state: z.enum(F055_LIFECYCLE_STATES).optional(),
  updated_at: at,
})

const restrictedFamilyEntry = z.object({
  family_id: id,
  state: z.enum(F055_LIFECYCLE_STATES),
  generation: z.number().int().min(1),
})

const reauthAccountEntry = z.object({
  record_id: id,
  family_id: id,
  account_id: id,
  executor_id: id,
  generation: z.number().int().min(1),
})

export const cliManifest = z.object({
  manifest_id: id,
  initialized: z.boolean(),
  managed_families: z.array(id).readonly(),
  managed_accounts: z.array(id).readonly().optional(),
  restricted_families: z.array(restrictedFamilyEntry).readonly().optional(),
  reauth_accounts: z.array(reauthAccountEntry).readonly().optional(),
  migrated_at: at.optional(),
  version: z.number().int().min(1),
  checksum: z.string().min(1),
  updated_at: at,
})

export const cliAccounts = z.object({
  record_id: id,
  family_id: id,
  account_id: id,
  executor_id: id,
  profile_name: z.string().min(1),
  deployment: z.enum(['cloud', 'local']).optional(),
  binding_dir: z.string().min(1).optional(),
  binding_stamp: z.string().min(1).optional(),
  requires_reauth: z.boolean(),
  reauth_generation: z.number().int().min(1).optional(),
  reauth_required_at: at.optional(),
  reauth_baseline_auth_rev: z.number().int().optional(),
  reauth_evidence_ref: z.string().min(1).optional(),
  retired: z.boolean().optional(),
  exiting: z.boolean().optional(),
  updated_at: at,
})

const plannedAccount = z.object({
  account_id: id,
  executor_id: id,
  profile_name: z.string().min(1),
  deployment: z.enum(['cloud', 'local']).optional(),
})

export const cliOperations = z.object({
  op_id: id,
  kind: z.enum(F055_OP_KINDS),
  family_id: id,
  account_id: id.optional(),
  generation: z.number().int().min(1),
  stage: z.enum(F055_OP_STAGES),
  input_digest: z.string().min(1),
  expected_revision: z.number().int().min(0),
  previous_family_state: z.enum(F055_LIFECYCLE_STATES).optional(),
  previous_account_reauth: z.record(z.string(), z.boolean()).optional(),
  is_reattach: z.boolean().optional(),
  planned_account: plannedAccount.optional(),
  result_family_snapshot: cliLifecycle.optional(),
  target_bindings: z.array(targetBinding).readonly().optional(),
  namespace_plans: z.array(namespacePlan).readonly().optional(),
  cleanup_results: z.array(cleanupEntry).readonly().optional(),
  result_summary: z.string().optional(),
  error: z.string().optional(),
  created_at: at,
  updated_at: at,
})

export const modelRecommendRules = z.object({
  rule_id: id,
  executor_id: id,
  config_id: z.string().min(1).optional(),
  model_id: z.string().min(1),
  recommendable: z.boolean(),
  updated_at: at,
})

export type CliLifecycleRecord = z.infer<typeof cliLifecycle>
export type CliManifestRecord = z.infer<typeof cliManifest>
export type CliAccountRecord = z.infer<typeof cliAccounts>
export type CliOperationRecord = z.infer<typeof cliOperations>
export type ModelRecommendRuleRecord = z.infer<typeof modelRecommendRules>
