/**
 * F055（DR-001 / IR-001 / FR-003..FR-005）：Core CLI 生命周期管理主服务。
 * 统一协调初始化清单、统一准入、接入/改路径、停启用、二次确认移除与单账号管理。
 */

import { cliFamilyOfExecutor } from '@qiaozhi/orkest-contracts'
import type {
  ModelRecommendRuleView,
  PathVerificationInput,
  PathVerificationResult,
  RuntimeManagementView,
} from '@qiaozhi/orkest-contracts'
import type { CliAccountRecord, CliLifecycleRecord, CoreStore } from '@qiaozhi/orkest-core-storage'

import type { AccountHostPort } from './cli-account-host.ts'
import { createCliAccountOps } from './cli-account-ops.ts'
import type { AccountAuthVerification, CliAccountOps } from './cli-account-ops.ts'
import { CliAdmissionService } from './cli-admission.ts'
import { recoverPendingAttachOps, recoverSingleManualAttachOp, runAttachOrEdit, runVerifyPath } from './cli-attach-flow.ts'
import type { AttachFlowResult, AttachOrEditInput, PathVerifierPort, RegistrationVerifier, SettingsBridgePort } from './cli-attach-flow.ts'
import { bootstrapCliManifest, MANIFEST_ID, manifestChecksumOf, recoverCliManifest, syncCliManifest, verifyManifestIntegrity } from './cli-manifest.ts'
import type { InitialAccountSeed, ManifestStatusResult } from './cli-manifest.ts'
import type { CliObservationsPort } from './cli-observations.ts'
import { buildActionMatrix, restrictAccessMode } from './cli-permissions.ts'
import type { RuntimeAccessMode } from './cli-permissions.ts'
import { advanceDrainingOnly, cancelRemoveFamily, confirmRemoveFamily, previewRemoveFamily, retryRemoveCleanup } from './cli-remove-flow.ts'
import type { CredentialCleanerPort, RemoveActionResult, RemovePreviewResult } from './cli-remove-flow.ts'
import { buildRuntimeManagementSnapshot } from './cli-snapshot.ts'
import type { ModelRecommendService, SetModelRecommendInput } from './model-recommend-service.ts'

export type { AccountAuthVerification }

export interface CliLifecycleServiceDeps {
  readonly store: CoreStore
  readonly now: () => string
  readonly runtimeId: string
  readonly initialFamilies?: readonly string[]
  readonly initialAccounts?: readonly InitialAccountSeed[]
  readonly settings?: SettingsBridgePort
  readonly pathVerifier?: PathVerifierPort
  readonly verifyRegistered?: RegistrationVerifier
  readonly cleaner?: CredentialCleanerPort
  readonly accountHost?: AccountHostPort
  readonly verifyAccountAuth?: (account: CliAccountRecord) => Promise<AccountAuthVerification>
  readonly supportsManagedAuthReceipt?: (account: CliAccountRecord) => boolean
  readonly readAuthBaselineRev?: (account: CliAccountRecord) => number | undefined
  readonly observations?: CliObservationsPort
  readonly modelRecommend?: ModelRecommendService
  /** F055-CODE-001：由服务端从宿主身份与设置能力派生的权限上限，请求方声明不得越权。 */
  readonly resolveAccessMode?: () => RuntimeAccessMode
}

export interface CliLifecycleService extends CliAccountOps {
  readonly admission: CliAdmissionService
  bootstrap(): Promise<ManifestStatusResult>
  recoverManifest(accessMode?: RuntimeAccessMode): Promise<ManifestStatusResult>
  snapshot(accessMode?: RuntimeAccessMode): RuntimeManagementView
  verifyPath(input: PathVerificationInput & { readonly accessMode?: RuntimeAccessMode }): Promise<PathVerificationResult>
  setModelRecommendable(input: SetModelRecommendInput & { readonly accessMode?: RuntimeAccessMode }): Promise<{ readonly ok: true; readonly rule: ModelRecommendRuleView } | { readonly ok: false; readonly code: string; readonly reason: string }>
  attachFamily(input: Omit<AttachOrEditInput, 'kind'>): Promise<AttachFlowResult>
  editPath(input: Omit<AttachOrEditInput, 'kind'>): Promise<AttachFlowResult>
  toggleFamily(input: { readonly familyId: string; readonly enabled: boolean; readonly expectedRevision?: number; readonly accessMode?: RuntimeAccessMode }): Promise<{ readonly ok: boolean; readonly code?: string; readonly reason?: string; readonly family?: CliLifecycleRecord }>
  previewRemoveFamily(input: { readonly familyId: string; readonly accessMode?: RuntimeAccessMode }): Promise<RemovePreviewResult>
  confirmRemoveFamily(input: { readonly opId: string; readonly familyId: string; readonly expectedRevision: number; readonly previewDigest: string; readonly accessMode?: RuntimeAccessMode }): Promise<RemoveActionResult>
  cancelRemoveFamily(input: { readonly familyId: string; readonly accessMode?: RuntimeAccessMode }): Promise<RemoveActionResult>
  advanceRemoveFamily(input: { readonly familyId: string; readonly accessMode?: RuntimeAccessMode }): Promise<RemoveActionResult>
  retryRemoveFamily(input: { readonly familyId: string; readonly accessMode?: RuntimeAccessMode }): Promise<RemoveActionResult>
  onExecutionSettled(executorId: string): Promise<void>
  resumePendingLifecycle(): Promise<void>
}

export function createCliLifecycleService(deps: CliLifecycleServiceDeps): CliLifecycleService {
  let manifestStatus: 'uninitialized' | 'ready' | 'corrupted' = 'uninitialized'
  let manifestError: string | undefined

  const isCorrupted = (): boolean => manifestStatus === 'corrupted'
  const effectiveMode = (requested?: RuntimeAccessMode): RuntimeAccessMode =>
    restrictAccessMode(deps.resolveAccessMode?.() ?? 'full', requested)

  const scheduleDrainAdvance = (familyId: string): void => {
    let expectedOpId: string | undefined
    let expectedGeneration: number | undefined
    try {
      const pre = deps.store.get('cli_lifecycle', familyId)
      if (pre?.state !== 'draining') return
      expectedOpId = pre.active_op_id
      expectedGeneration = pre.generation
    } catch {
      return
    }
    queueMicrotask(() => {
      try {
        if (effectiveMode() === 'readonly') return
        const fam = deps.store.get('cli_lifecycle', familyId)
        if (fam?.state !== 'draining') return
        if (admission.blockersOf(familyId).length > 0) return
        void advanceDrainingOnly(removeDeps, {
          familyId,
          ...(expectedOpId === undefined ? {} : { expectedOpId }),
          ...(expectedGeneration === undefined ? {} : { expectedGeneration }),
          accessMode: effectiveMode(),
        }).catch(() => undefined)
      } catch {
        // 存储已关闭时忽略迟到微任务
      }
    })
  }

  const admission = new CliAdmissionService({
    store: deps.store,
    now: deps.now,
    isManifestCorrupted: isCorrupted,
    onLeaseReleased: scheduleDrainAdvance,
  })

  const removeDeps = {
    store: deps.store, now: deps.now, runtimeId: deps.runtimeId, admission, isCorrupted,
    ...(deps.cleaner === undefined ? {} : { cleaner: deps.cleaner }),
  }

  const accountOps = createCliAccountOps({
    store: deps.store,
    now: deps.now,
    admission,
    isCorrupted,
    effectiveMode,
    scheduleDrainAdvance,
    ...(deps.accountHost === undefined ? {} : { accountHost: deps.accountHost }),
    ...(deps.verifyAccountAuth === undefined ? {} : { verifyAccountAuth: deps.verifyAccountAuth }),
    ...(deps.supportsManagedAuthReceipt === undefined ? {} : { supportsManagedAuthReceipt: deps.supportsManagedAuthReceipt }),
  })

  const bootstrap = async (): Promise<ManifestStatusResult> => {
    const preManifest = deps.store.get('cli_manifest', MANIFEST_ID)
    if (preManifest !== undefined && preManifest.initialized) {
      const expected = manifestChecksumOf(preManifest.managed_families, preManifest.version, {
        ...(preManifest.managed_accounts === undefined ? {} : { managedAccounts: preManifest.managed_accounts }),
        ...(preManifest.restricted_families === undefined ? {} : { restrictedFamilies: preManifest.restricted_families }),
        ...(preManifest.reauth_accounts === undefined ? {} : { reauthAccounts: preManifest.reauth_accounts }),
      })
      if (preManifest.checksum === expected) {
        await recoverPendingAttachOps(deps.store, deps.now, deps.settings, deps.readAuthBaselineRev)
      }
    }
    const res = await bootstrapCliManifest({
      store: deps.store, now: deps.now,
      ...(deps.initialFamilies === undefined ? {} : { initialFamilies: deps.initialFamilies }),
      ...(deps.initialAccounts === undefined ? {} : { initialAccounts: deps.initialAccounts }),
    })
    manifestStatus = res.status
    manifestError = res.status === 'corrupted' ? res.error : undefined
    return res
  }

  const recoverManifest = async (accessMode?: RuntimeAccessMode): Promise<ManifestStatusResult> => {
    const mode = effectiveMode(accessMode)
    if (mode === 'readonly') {
      return { status: 'corrupted', error: '当前为只读连接或缺少主机写权限，不允许恢复或改写 CLI 管理清单' }
    }
    const existingManifest = deps.store.get('cli_manifest', MANIFEST_ID)
    const preCheck = existingManifest === undefined
      ? undefined
      : verifyManifestIntegrity(existingManifest, deps.store.list('cli_lifecycle'), deps.store.list('cli_accounts'))
    const res = manifestStatus === 'corrupted' || preCheck === undefined || preCheck.status === 'corrupted'
      ? await recoverCliManifest(deps.store, deps.now)
      : preCheck
    if (res.status === 'ready') {
      // F055-CODE-017：在线恢复仅处理已落入 manual_required 的待补偿操作，经家族队列串行入队并重读阶段，绝不干扰活跃中的 writing_settings/committing
      const manualOps = deps.store.list('cli_operations')
        .filter(op => (op.kind === 'attach' || op.kind === 'edit_path') && op.stage === 'manual_required')
        .sort((a, b) => a.created_at.localeCompare(b.created_at))
      for (const op of manualOps) {
        await admission.runInFamilyQueue(op.family_id, () =>
          recoverSingleManualAttachOp(deps.store, op.op_id, deps.now, deps.settings),
        )
      }
    }
    manifestStatus = res.status
    manifestError = res.status === 'corrupted' ? res.error : undefined
    return res
  }

  const snapshot = (accessMode?: RuntimeAccessMode): RuntimeManagementView => buildRuntimeManagementSnapshot({
    store: deps.store,
    runtimeId: deps.runtimeId,
    admission,
    manifestStatus,
    ...(manifestError === undefined ? {} : { manifestError }),
    accessMode: effectiveMode(accessMode),
    ...(deps.modelRecommend === undefined ? {} : { modelRecommend: deps.modelRecommend }),
    ...(deps.observations === undefined ? {} : { observations: deps.observations }),
  })

  const toggleFamily: CliLifecycleService['toggleFamily'] = async input =>
    admission.runInFamilyQueue(input.familyId, async () => {
      const cur = deps.store.get('cli_lifecycle', input.familyId)
      if (cur === undefined) return { ok: false, code: 'not_found', reason: `未找到受管 CLI 家族：${input.familyId}` }
      const matrix = buildActionMatrix({ familyId: input.familyId, state: cur.state, accessMode: effectiveMode(input.accessMode), manifestCorrupted: isCorrupted() })
      if (!matrix.toggle_family.allowed) return { ok: false, code: matrix.toggle_family.code ?? 'phase_blocked', reason: matrix.toggle_family.reason }
      if (input.expectedRevision !== undefined && cur.revision !== input.expectedRevision) return { ok: false, code: 'revision_conflict', reason: '配置修订已变更，请刷新后重试' }
      const next: CliLifecycleRecord = { ...cur, state: input.enabled ? 'attached' : 'disabled', revision: cur.revision + 1, updated_at: deps.now() }
      await deps.store.put('cli_lifecycle', next)
      await syncCliManifest(deps.store, deps.now)
      return { ok: true, family: next }
    })

  const verifyPath: CliLifecycleService['verifyPath'] = async input => {
    const mode = effectiveMode(input.accessMode)
    const cur = deps.store.get('cli_lifecycle', input.familyId)
    const matrix = buildActionMatrix({ familyId: input.familyId, state: cur?.state ?? 'removed', accessMode: mode, manifestCorrupted: isCorrupted() })
    const needed = cur !== undefined && cur.state !== 'removed' ? matrix.edit_path : matrix.add_cli
    if (!needed.allowed) {
      const code = needed.code === 'readonly' || needed.code === 'config_locked' || needed.code === 'corrupted_state' ? needed.code : 'unsupported'
      return { ok: false, mode: input.mode, familyId: input.familyId, code, reason: needed.reason ?? '当前无权执行路径核验', verifiedAt: deps.now() }
    }
    return runVerifyPath({
      now: deps.now,
      ...(deps.pathVerifier === undefined ? {} : { verifier: deps.pathVerifier }),
      ...(deps.settings === undefined ? {} : { settings: deps.settings }),
    }, input)
  }

  const setModelRecommendable: CliLifecycleService['setModelRecommendable'] = async input => {
    const familyId = cliFamilyOfExecutor(input.executorId)
    const cur = deps.store.get('cli_lifecycle', familyId)
    const matrix = buildActionMatrix({ familyId, state: cur?.state ?? 'attached', accessMode: effectiveMode(input.accessMode), manifestCorrupted: isCorrupted() })
    if (!matrix.set_model_recommend.allowed) {
      return { ok: false, code: matrix.set_model_recommend.code ?? 'readonly', reason: matrix.set_model_recommend.reason ?? '当前不允许修改模型推荐规则' }
    }
    if (deps.modelRecommend === undefined) return { ok: false, code: 'unavailable', reason: '模型推荐规则服务未就绪' }
    const rule = await deps.modelRecommend.set(input)
    return { ok: true, rule }
  }

  const onExecutionSettled: CliLifecycleService['onExecutionSettled'] = async executorId => {
    if (effectiveMode() === 'readonly') return
    const familyId = cliFamilyOfExecutor(executorId)
    const family = deps.store.get('cli_lifecycle', familyId)
    if (family?.state !== 'draining') return
    if (admission.blockersOf(familyId).length === 0) {
      await advanceDrainingOnly(removeDeps, {
        familyId,
        ...(family.active_op_id === undefined ? {} : { expectedOpId: family.active_op_id }),
        expectedGeneration: family.generation,
        accessMode: effectiveMode(),
      }).catch(() => undefined)
    }
  }

  const resumePendingLifecycle: CliLifecycleService['resumePendingLifecycle'] = async () => {
    if (isCorrupted() || effectiveMode() === 'readonly') return
    for (const fam of deps.store.list('cli_lifecycle')) {
      if (fam.state === 'draining' && admission.blockersOf(fam.family_id).length === 0) {
        await advanceDrainingOnly(removeDeps, {
          familyId: fam.family_id,
          ...(fam.active_op_id === undefined ? {} : { expectedOpId: fam.active_op_id }),
          expectedGeneration: fam.generation,
          accessMode: effectiveMode(),
        }).catch(() => undefined)
      }
    }
  }

  const attachDeps = {
    store: deps.store, now: deps.now, isCorrupted,
    ...(deps.settings === undefined ? {} : { settings: deps.settings }),
    ...(deps.pathVerifier === undefined ? {} : { pathVerifier: deps.pathVerifier }),
    ...(deps.verifyRegistered === undefined ? {} : { verifyRegistered: deps.verifyRegistered }),
    ...(deps.readAuthBaselineRev === undefined ? {} : { readAuthBaselineRev: deps.readAuthBaselineRev }),
  }

  return {
    admission,
    bootstrap,
    recoverManifest,
    snapshot,
    verifyPath,
    setModelRecommendable,
    attachFamily: input => admission.runInFamilyQueue(input.familyId, () => runAttachOrEdit(attachDeps, { ...input, kind: 'attach', accessMode: effectiveMode(input.accessMode) })),
    editPath: input => admission.runInFamilyQueue(input.familyId, () => runAttachOrEdit(attachDeps, { ...input, kind: 'edit_path', accessMode: effectiveMode(input.accessMode) })),
    toggleFamily,
    previewRemoveFamily: input => previewRemoveFamily(removeDeps, { ...input, accessMode: effectiveMode(input.accessMode) }),
    confirmRemoveFamily: input => confirmRemoveFamily(removeDeps, { ...input, accessMode: effectiveMode(input.accessMode) }),
    cancelRemoveFamily: input => cancelRemoveFamily(removeDeps, { ...input, accessMode: effectiveMode(input.accessMode) }),
    advanceRemoveFamily: input => advanceDrainingOnly(removeDeps, { ...input, accessMode: effectiveMode(input.accessMode) }),
    retryRemoveFamily: input => retryRemoveCleanup(removeDeps, { ...input, accessMode: effectiveMode(input.accessMode) }),
    ...accountOps,
    onExecutionSettled,
    resumePendingLifecycle,
  }
}
