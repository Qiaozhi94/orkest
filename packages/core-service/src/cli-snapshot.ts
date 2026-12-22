/**
 * F055：CLI 运行时管理态快照投影构建（拆分自 `cli-lifecycle-service.ts` 以保持各模块职责清晰）。
 */

import type {
  CliAccountProfileView,
  CliFamilyManagementView,
  CredentialCleanupEntryView,
  RuntimeManagementView,
} from '@qiaozhi/orkest-contracts'
import type { CoreStore } from '@qiaozhi/orkest-core-storage'

import type { CliAdmissionService } from './cli-admission.ts'
import { applyAccessModeToSkills, sanitizeEndpointUrl } from './cli-observations.ts'
import type { CliObservationsPort } from './cli-observations.ts'
import { buildActionMatrix } from './cli-permissions.ts'
import type { RuntimeAccessMode } from './cli-permissions.ts'
import type { ModelRecommendService } from './model-recommend-service.ts'

export function buildRuntimeManagementSnapshot(deps: {
  readonly store: CoreStore
  readonly runtimeId: string
  readonly admission: CliAdmissionService
  readonly manifestStatus: 'uninitialized' | 'ready' | 'corrupted'
  readonly manifestError?: string
  readonly accessMode: RuntimeAccessMode
  readonly modelRecommend?: ModelRecommendService
  readonly observations?: CliObservationsPort
}): RuntimeManagementView {
  const { store, runtimeId, admission, manifestStatus, manifestError, accessMode, modelRecommend, observations } = deps
  const isCorrupted = manifestStatus === 'corrupted'
  const allAccounts = store.list('cli_accounts')
  const ops = new Map(store.list('cli_operations').map(o => [o.op_id, o]))
  const families: CliFamilyManagementView[] = store.list('cli_lifecycle')
    .slice()
    .sort((a, b) => a.family_id.localeCompare(b.family_id))
    .map(f => {
      const op = f.active_op_id === undefined ? undefined : ops.get(f.active_op_id)
      const cleanupResults: CredentialCleanupEntryView[] = (op?.cleanup_results ?? []).map(r => ({
        accountId: r.account_id, executorId: r.executor_id, profileName: r.profile_name, outcome: r.outcome,
        reason: r.reason, ...(r.manual_steps === undefined ? {} : { manualSteps: r.manual_steps }), checkedAt: r.checked_at,
      }))
      const accounts: CliAccountProfileView[] = allAccounts
        .filter(a => a.family_id === f.family_id)
        .map(a => {
          const obs = observations?.accountIdentityOf?.(a.executor_id)
          const safeEndpoint = sanitizeEndpointUrl(obs?.endpointUrl)
          return {
            familyId: a.family_id, accountId: a.account_id, executorId: a.executor_id, profileName: a.profile_name,
            deployment: a.deployment ?? 'cloud',
            ...(obs?.email === undefined ? {} : { email: obs.email }),
            ...(safeEndpoint === undefined ? {} : { endpointUrl: safeEndpoint }),
            // F055-CODE-001：只读连接裁剪私有目录等敏感主机路径
            ...(accessMode !== 'readonly' && a.binding_dir !== undefined ? { bindingDir: a.binding_dir } : {}),
            requiresReauth: a.requires_reauth, ...(a.reauth_generation === undefined ? {} : { reauthGeneration: a.reauth_generation }),
            retired: a.retired === true, exiting: a.exiting === true, updatedAt: a.updated_at,
          }
        })
      const rawSkills = observations?.skillsOf?.(f.family_id)
      const skills = rawSkills === undefined ? undefined : applyAccessModeToSkills(rawSkills, accessMode)
      return {
        familyId: f.family_id, state: f.state, generation: f.generation, revision: f.revision,
        ...(f.active_op_id === undefined ? {} : { activeOpId: f.active_op_id }),
        ...(f.previous_state === undefined ? {} : { previousState: f.previous_state }),
        accounts,
        actions: buildActionMatrix({ familyId: f.family_id, state: f.state, accessMode, manifestCorrupted: isCorrupted, hasTargetChanged: cleanupResults.some(r => r.outcome === 'target_changed') }),
        blockers: f.state === 'draining' || accounts.some(a => a.exiting) ? admission.blockersOf(f.family_id) : [],
        cleanupResults,
        ...(skills === undefined ? {} : { skills }),
        updatedAt: f.updated_at,
      }
    })
  return {
    runtimeId,
    manifestStatus,
    ...(manifestError === undefined ? {} : { manifestError }),
    accessMode,
    families,
    modelRecommendRules: modelRecommend?.list() ?? [],
  }
}
