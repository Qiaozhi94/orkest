/**
 * F055（DR-001 / IR-001 / FR-001..FR-007）：CLI 生命周期、账号资料、凭据撤销核验与模型级推荐参与纯契约。
 * 本模块仅含类型、词表与确定性纯函数（无存储、无服务、无副作用）。
 */

export const CLI_LIFECYCLE_STATES = ['attached', 'disabled', 'draining', 'cleaning_credentials', 'removed'] as const
export type CliLifecycleState = typeof CLI_LIFECYCLE_STATES[number]

export const CREDENTIAL_CLEANUP_OUTCOMES = [
  'verified_signed_out',
  'signed_in',
  'unknown',
  'failed',
  'manual_required',
  'target_changed',
] as const
export type CredentialCleanupOutcome = typeof CREDENTIAL_CLEANUP_OUTCOMES[number]

export const RUNTIME_ACTION_NAMES = [
  'view',
  'recheck',
  'add_cli',
  'edit_path',
  'toggle_family',
  'remove_family',
  'cancel_remove',
  'retry_remove',
  'manage_accounts',
  'login_account',
  'override_tier',
  'set_model_recommend',
  'stop_execution',
] as const
export type RuntimeActionName = typeof RUNTIME_ACTION_NAMES[number]

export type RuntimePermissionCode =
  | 'readonly'
  | 'config_locked'
  | 'native_unsupported'
  | 'phase_blocked'
  | 'corrupted_state'
  | 'unsupported'

export interface RuntimeActionPermission {
  readonly allowed: boolean
  readonly code?: RuntimePermissionCode
  readonly reason?: string
}

export type RuntimeActionMatrix = Readonly<Record<RuntimeActionName, RuntimeActionPermission>>

export type AccountDeploymentKind = 'cloud' | 'local'

export interface CliAccountProfileView {
  readonly familyId: string
  readonly accountId: string
  readonly executorId: string
  readonly profileName: string
  readonly deployment: AccountDeploymentKind
  readonly email?: string
  readonly endpointUrl?: string
  readonly bindingDir?: string
  readonly requiresReauth: boolean
  readonly reauthGeneration?: number
  readonly retired: boolean
  readonly exiting: boolean
  readonly updatedAt: string
}

export type DrainingBlockerKind =
  | 'execution'
  | 'waiting_approval'
  | 'waiting_input'
  | 'handing_off'
  | 'unknown'
  | 'direct_turn'
  | 'account_exiting'

export interface DrainingBlockerView {
  readonly id: string
  readonly kind: DrainingBlockerKind
  readonly familyId: string
  readonly accountId: string
  readonly executorId: string
  readonly executionId?: string
  readonly dispatchId?: string
  readonly sessionId?: string
  readonly roomId?: string
  readonly requestId?: string
  readonly title?: string
  readonly stoppable: boolean
  readonly waitReason?: string
}

export interface CredentialCleanupEntryView {
  readonly accountId: string
  readonly executorId: string
  readonly profileName: string
  readonly outcome: CredentialCleanupOutcome
  readonly reason: string
  readonly manualSteps?: string
  readonly checkedAt: string
}

export interface CliSkillObservationView {
  readonly name: string
  readonly scope: 'host' | 'project'
  readonly sourceLabel: string
  readonly projectId?: string
  readonly loaded: boolean
}

export interface CliFamilyManagementView {
  readonly familyId: string
  readonly state: CliLifecycleState
  readonly generation: number
  readonly revision: number
  readonly activeOpId?: string
  readonly previousState?: CliLifecycleState
  readonly accounts: readonly CliAccountProfileView[]
  readonly actions: RuntimeActionMatrix
  readonly blockers: readonly DrainingBlockerView[]
  readonly cleanupResults: readonly CredentialCleanupEntryView[]
  readonly skills?: readonly CliSkillObservationView[]
  readonly updatedAt: string
}

export interface RuntimeManagementView {
  readonly runtimeId: string
  readonly manifestStatus: 'ready' | 'uninitialized' | 'corrupted'
  readonly manifestError?: string
  readonly accessMode: 'full' | 'config_locked' | 'readonly'
  readonly families: readonly CliFamilyManagementView[]
  readonly modelRecommendRules: readonly ModelRecommendRuleView[]
}

export interface ModelRecommendRuleView {
  readonly ruleId: string
  readonly executorId: string
  readonly configId?: string
  readonly modelId: string
  readonly recommendable: boolean
  readonly updatedAt: string
}

export interface PathVerificationInput {
  readonly runtimeId: string
  readonly familyId: string
  readonly mode: 'auto' | 'manual'
  readonly path?: string
  readonly profileName?: string
  readonly configRevisions?: Readonly<Record<string, number>>
}

export interface PathVerificationResult {
  readonly ok: boolean
  readonly mode: 'auto' | 'manual'
  readonly familyId: string
  readonly resolvedPath?: string
  readonly canonicalPath?: string
  readonly fileIdentity?: string
  readonly version?: string
  readonly conflictSource?: string
  readonly reason?: string
  readonly code?: 'not_found' | 'not_executable' | 'invalid_binary' | 'priority_conflict' | 'plugin_missing' | 'duplicate_family' | 'unsupported' | 'readonly' | 'config_locked' | 'corrupted_state'
  readonly configRevisions?: Readonly<Record<string, number>>
  readonly token?: string
  readonly verifiedAt: string
}

export interface CredentialVerifyResult {
  readonly outcome: CredentialCleanupOutcome
  readonly reason: string
  readonly externalEnvNames?: readonly string[]
  readonly manualSteps?: string
  readonly bindingStamp?: string
  readonly checkedAt: string
}

/** 根据执行器 ID 推导所属 CLI 家族 ID（兼容 `codex-*` / `agy-*` 与标准家族名）。 */
export function cliFamilyOfExecutor(executorId: string): string {
  if (executorId === 'codex' || executorId.startsWith('codex-')) return 'codex'
  if (executorId === 'agy' || executorId.startsWith('agy-')) return 'agy'
  return executorId
}

/** 构造 path-safe 的账号资料存储主键（`familyId + accountId`）。 */
export function cliAccountRecordIdOf(familyId: string, accountId: string): string {
  return `${safeKeyPart(familyId)}__${safeKeyPart(accountId)}`
}

/** 规范化模型 ID（去首尾空白与大小写差异，保留 provider/model 结构）。 */
export function normalizeRecommendModelId(modelId: string): string {
  return modelId.trim().toLowerCase()
}

/**
 * 构造 path-safe 的模型级推荐参与规则主键（覆盖该账号下该模型的所有思考深度，F055 DR-001 / FR-007）。
 * 键仅包含 `executorId + configId? + normalizedModelId`，绝不含 effort。
 */
export function modelRecommendRuleIdOf(executorId: string, modelId: string, configId?: string): string {
  const parts = [executorId.trim(), configId?.trim() ?? '', normalizeRecommendModelId(modelId)]
  return `mrec_${parts.map(encodeHexSafe).join('_')}`
}

/** 校验并清理账号 Profile 显示名：允许中文与同名，去首尾空白后须非空。 */
export function sanitizeProfileName(raw: string): string | undefined {
  const trimmed = raw.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function safeKeyPart(raw: string): string {
  if (/^[a-zA-Z0-9_-]+$/.test(raw)) return raw
  return `h${encodeHexSafe(raw)}`
}

function encodeHexSafe(value: string): string {
  let out = ''
  for (let i = 0; i < value.length; i++) out += value.charCodeAt(i).toString(16).padStart(4, '0')
  return out || '0'
}
