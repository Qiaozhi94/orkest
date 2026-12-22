/**
 * F055（FR-004 / §5「停用、二次确认和清除」/ §7；F055-DOC-001 / 003 / 005 / 006 / 011 / 019）：
 * 二次确认移除预览、draining 等待结算、取消与清除互斥竞态、唯一清理权与逐账号肯定退出核验。
 */

import { createHash } from 'node:crypto'

import type { CredentialCleanupEntryView, CredentialVerifyResult, DrainingBlockerView } from '@qiaozhi/orkest-contracts'
import type { CliAccountRecord, CliLifecycleRecord, CliOperationRecord, CoreStore } from '@qiaozhi/orkest-core-storage'

import type { CliAdmissionService } from './cli-admission.ts'
import { syncCliManifest } from './cli-manifest.ts'
import { buildActionMatrix } from './cli-permissions.ts'
import type { RuntimeAccessMode } from './cli-permissions.ts'
import { executeCleanupInQueue } from './cli-remove-cleanup.ts'

export interface CredentialCleanerPort {
  /** 读取当前非敏感绑定戳（不含凭据正文），用于清除前复核目标是否换绑。 */
  readBindingStamp?(account: CliAccountRecord): Promise<string | undefined>
  /** 定向撤销并做肯定退出核验（返回六态之一）。 */
  revokeAndVerify(account: CliAccountRecord, context: { readonly familyId: string; readonly opId: string; readonly generation: number; readonly expectedStamp?: string }): Promise<CredentialVerifyResult>
  /** F055-CODE-009 / 003：只读复查目标账号是否仍处于肯定已退出态（不执行副作用删除或登出命令）。 */
  verifySignedOutOnly?(account: CliAccountRecord, context: { readonly familyId: string; readonly opId: string; readonly generation: number; readonly expectedStamp?: string }): Promise<CredentialVerifyResult>
}

export interface RemovePreviewResult {
  readonly ok: boolean
  readonly code?: string
  readonly reason?: string
  readonly preview?: {
    readonly runtimeId: string
    readonly familyId: string
    readonly expectedRevision: number
    readonly previewDigest: string
    readonly accounts: readonly { readonly accountId: string; readonly executorId: string; readonly profileName: string; readonly bindingStamp?: string; readonly retired: boolean }[]
    readonly blockers: readonly DrainingBlockerView[]
    readonly preservedData: readonly string[]
  }
}

export interface RemoveFlowDeps {
  readonly store: CoreStore
  readonly now: () => string
  readonly runtimeId: string
  readonly admission: CliAdmissionService
  readonly isCorrupted: () => boolean
  readonly cleaner?: CredentialCleanerPort
}

export interface RemoveActionResult {
  readonly ok: boolean
  readonly code?: string
  readonly reason?: string
  readonly family?: CliLifecycleRecord
  readonly op?: CliOperationRecord
  readonly blockers?: readonly DrainingBlockerView[]
  readonly cleanupResults?: readonly CredentialCleanupEntryView[]
}

function previewDigestOf(
  familyId: string,
  revision: number,
  generation: number,
  bindings: readonly { account_id: string; executor_id: string; binding_stamp?: string }[],
  blockers: readonly DrainingBlockerView[],
): string {
  const bPart = [...bindings].sort((a, b) => a.account_id.localeCompare(b.account_id)).map(b => `${b.account_id}:${b.executor_id}:${b.binding_stamp ?? ''}`).join('|')
  const kPart = [...blockers].map(b => `${b.id}:${b.kind}:${b.executorId}:${b.accountId}`).sort().join('|')
  return `rmprev_${createHash('sha256').update(`${familyId}|g${generation}|r${revision}|${bPart}#${kPart}`).digest('hex').slice(0, 24)}`
}

function hasTargetChangedInOp(store: CoreStore, family: CliLifecycleRecord | undefined): boolean {
  if (family?.state !== 'cleaning_credentials' || family.active_op_id === undefined) return false
  const op = store.get('cli_operations', family.active_op_id)
  return op?.cleanup_results?.some(r => r.outcome === 'target_changed') === true
}

function targetAccountsOf(store: CoreStore, familyId: string): readonly CliAccountRecord[] {
  // §5：家族退役预览纳入当前登记账号以及仍有受管登录目录的已撤销单账号
  return store.list('cli_accounts').filter(a => a.family_id === familyId && (a.retired !== true || a.binding_dir !== undefined || a.exiting === true))
}

export async function previewRemoveFamily(
  deps: RemoveFlowDeps,
  input: { readonly familyId: string; readonly accessMode?: RuntimeAccessMode },
): Promise<RemovePreviewResult> {
  const family = deps.store.get('cli_lifecycle', input.familyId)
  const state = family?.state ?? 'removed'
  const matrix = buildActionMatrix({ familyId: input.familyId, state, accessMode: input.accessMode ?? 'full', manifestCorrupted: deps.isCorrupted(), hasTargetChanged: hasTargetChangedInOp(deps.store, family) })
  if (!matrix.remove_family.allowed) {
    return { ok: false, code: matrix.remove_family.code ?? 'phase_blocked', reason: matrix.remove_family.reason ?? '当前不允许移除该 CLI' }
  }
  const accounts = targetAccountsOf(deps.store, input.familyId)
  const bindings: { account_id: string; executor_id: string; profile_name: string; binding_stamp?: string; retired: boolean }[] = []
  for (const acc of accounts) {
    const liveStamp = deps.cleaner?.readBindingStamp === undefined ? acc.binding_stamp : (await deps.cleaner.readBindingStamp(acc)) ?? acc.binding_stamp
    bindings.push({
      account_id: acc.account_id,
      executor_id: acc.executor_id,
      profile_name: acc.profile_name,
      ...(liveStamp === undefined ? {} : { binding_stamp: liveStamp }),
      retired: acc.retired === true,
    })
  }
  const blockers = deps.admission.blockersOf(input.familyId)
  const rev = family!.revision
  return {
    ok: true,
    preview: {
      runtimeId: deps.runtimeId,
      familyId: input.familyId,
      expectedRevision: rev,
      previewDigest: previewDigestOf(input.familyId, rev, family!.generation, bindings, blockers),
      accounts: bindings.map(b => ({ accountId: b.account_id, executorId: b.executor_id, profileName: b.profile_name, ...(b.binding_stamp === undefined ? {} : { bindingStamp: b.binding_stamp }), retired: b.retired })),
      blockers,
      preservedData: ['主机 CLI 程序文件', 'dsh 执行器插件包', '全部任务、Room 与历史会话记录'],
    },
  }
}

export async function confirmRemoveFamily(
  deps: RemoveFlowDeps,
  input: { readonly opId: string; readonly familyId: string; readonly expectedRevision: number; readonly previewDigest: string; readonly accessMode?: RuntimeAccessMode },
): Promise<RemoveActionResult> {
  return deps.admission.runInFamilyQueue(input.familyId, async () => {
    const family = deps.store.get('cli_lifecycle', input.familyId)
    if (family === undefined) return { ok: false, code: 'not_found', reason: `未找到受管 CLI 家族：${input.familyId}` }
    const isReconfirm = hasTargetChangedInOp(deps.store, family)
    const matrix = buildActionMatrix({ familyId: input.familyId, state: family.state, accessMode: input.accessMode ?? 'full', manifestCorrupted: deps.isCorrupted(), hasTargetChanged: isReconfirm })
    if (!matrix.remove_family.allowed) return { ok: false, code: matrix.remove_family.code ?? 'phase_blocked', reason: matrix.remove_family.reason }
    if (family.revision !== input.expectedRevision) return { ok: false, code: 'scope_changed', reason: 'CLI 状态已变化，请重新预览影响范围后再确认移除' }

    const accounts = targetAccountsOf(deps.store, input.familyId)
    const targetBindings: { account_id: string; executor_id: string; profile_name: string; binding_stamp?: string }[] = []
    const prevReauth: Record<string, boolean> = {}
    for (const acc of accounts) {
      const liveStamp = deps.cleaner?.readBindingStamp === undefined ? acc.binding_stamp : (await deps.cleaner.readBindingStamp(acc)) ?? acc.binding_stamp
      targetBindings.push({ account_id: acc.account_id, executor_id: acc.executor_id, profile_name: acc.profile_name, ...(liveStamp === undefined ? {} : { binding_stamp: liveStamp }) })
      prevReauth[acc.account_id] = acc.requires_reauth
    }
    const blockers = deps.admission.blockersOf(input.familyId)
    const currentDigest = previewDigestOf(input.familyId, family.revision, family.generation, targetBindings, blockers)
    if (currentDigest !== input.previewDigest) {
      return { ok: false, code: 'scope_changed', reason: '在途执行集合、待撤销账号或登录绑定已变化，请重新预览后再确认' }
    }

    const at = deps.now()
    const priorOp = isReconfirm && family.active_op_id !== undefined ? deps.store.get('cli_operations', family.active_op_id) : undefined
    const op: CliOperationRecord = {
      op_id: input.opId,
      kind: 'remove_family',
      family_id: input.familyId,
      generation: family.generation,
      stage: isReconfirm && blockers.length === 0 ? 'cleaning' : 'draining',
      input_digest: currentDigest,
      expected_revision: input.expectedRevision,
      previous_family_state: priorOp?.previous_family_state ?? family.previous_state ?? family.state,
      previous_account_reauth: priorOp?.previous_account_reauth ?? prevReauth,
      target_bindings: targetBindings,
      created_at: at,
      updated_at: at,
    }
    await deps.store.put('cli_operations', op)

    const nextFamily: CliLifecycleRecord = {
      ...family,
      state: isReconfirm && blockers.length === 0 ? 'cleaning_credentials' : 'draining',
      active_op_id: input.opId,
      previous_state: family.previous_state ?? family.state,
      revision: family.revision + 1,
      updated_at: at,
    }
    await deps.store.put('cli_lifecycle', nextFamily)
    await syncCliManifest(deps.store, deps.now)

    if (blockers.length > 0) {
      return { ok: true, family: nextFamily, op, blockers }
    }
    return executeCleanupInQueue(deps, nextFamily, op)
  })
}

export async function cancelRemoveFamily(
  deps: RemoveFlowDeps,
  input: { readonly familyId: string; readonly accessMode?: RuntimeAccessMode },
): Promise<RemoveActionResult> {
  return deps.admission.runInFamilyQueue(input.familyId, async () => {
    const family = deps.store.get('cli_lifecycle', input.familyId)
    if (family === undefined) return { ok: false, code: 'not_found', reason: `未找到家族：${input.familyId}` }
    const matrix = buildActionMatrix({ familyId: input.familyId, state: family.state, accessMode: input.accessMode ?? 'full', manifestCorrupted: deps.isCorrupted() })
    if (!matrix.cancel_remove.allowed) return { ok: false, code: matrix.cancel_remove.code ?? 'phase_blocked', reason: matrix.cancel_remove.reason }

    const op = family.active_op_id === undefined ? undefined : deps.store.get('cli_operations', family.active_op_id)
    const restoreState = family.previous_state ?? op?.previous_family_state ?? 'attached'
    const at = deps.now()
    if (op !== undefined) {
      await deps.store.put('cli_operations', { ...op, stage: 'cancelled', updated_at: at })
      for (const acc of deps.store.list('cli_accounts').filter(a => a.family_id === input.familyId)) {
        const prev = op.previous_account_reauth?.[acc.account_id]
        if (prev !== undefined && prev !== acc.requires_reauth) {
          await deps.store.put('cli_accounts', { ...acc, requires_reauth: prev, updated_at: at })
        }
      }
    }
    const restored: CliLifecycleRecord = {
      family_id: family.family_id,
      state: restoreState,
      generation: family.generation,
      revision: family.revision + 1,
      updated_at: at,
    }
    await deps.store.put('cli_lifecycle', restored)
    await syncCliManifest(deps.store, deps.now)
    return { ok: true, family: restored }
  })
}

/** F055-CODE-004：严格仅推进 draining 阶段（校验原操作 ID、代次与等待阶段），已进入 cleaning_credentials 绝不重复自动清理。 */
export async function advanceDrainingOnly(
  deps: RemoveFlowDeps,
  input: { readonly familyId: string; readonly expectedOpId?: string; readonly expectedGeneration?: number; readonly accessMode?: RuntimeAccessMode },
): Promise<RemoveActionResult> {
  return deps.admission.runInFamilyQueue(input.familyId, async () => {
    const mode = input.accessMode ?? 'full'
    if (mode === 'readonly') {
      return { ok: false, code: 'readonly', reason: '当前为只读连接或缺少主机写权限，不允许推进凭据清理' }
    }
    if (deps.isCorrupted()) {
      return { ok: false, code: 'corrupted_state', reason: 'CLI 管理记录损坏，禁止推进清理' }
    }
    const family = deps.store.get('cli_lifecycle', input.familyId)
    if (family === undefined) return { ok: false, code: 'not_found', reason: `未找到家族：${input.familyId}` }
    if (family.state !== 'draining') {
      return { ok: false, code: 'phase_blocked', reason: '家族已离开退役等待阶段，不再执行自动推进', family }
    }
    if (input.expectedGeneration !== undefined && family.generation !== input.expectedGeneration) {
      return { ok: false, code: 'stale_operation', reason: '家族生命周期代次已变化，忽略过期推进通知', family }
    }
    if (input.expectedOpId !== undefined && family.active_op_id !== input.expectedOpId) {
      return { ok: false, code: 'stale_operation', reason: '当前活跃移除操作已变化，忽略过期推进通知', family }
    }
    const blockers = deps.admission.blockersOf(input.familyId)
    const op = family.active_op_id === undefined ? undefined : deps.store.get('cli_operations', family.active_op_id)
    if (blockers.length > 0 || op === undefined) return { ok: true, family, ...(op === undefined ? {} : { op }), blockers }
    return executeCleanupInQueue(deps, family, op)
  })
}

/** F055-CODE-001 / 004：仅服务用户在 cleaning_credentials 阶段的显式重试续办，不得误推进 draining。 */
export async function retryRemoveCleanup(
  deps: RemoveFlowDeps,
  input: { readonly familyId: string; readonly accessMode?: RuntimeAccessMode },
): Promise<RemoveActionResult> {
  return deps.admission.runInFamilyQueue(input.familyId, async () => {
    const mode = input.accessMode ?? 'full'
    if (mode === 'readonly') {
      return { ok: false, code: 'readonly', reason: '当前为只读连接或缺少主机写权限，不允许重试凭据清理' }
    }
    if (deps.isCorrupted()) {
      return { ok: false, code: 'corrupted_state', reason: 'CLI 管理记录损坏，禁止重试清理' }
    }
    const family = deps.store.get('cli_lifecycle', input.familyId)
    if (family === undefined) return { ok: false, code: 'not_found', reason: `未找到家族：${input.familyId}` }
    if (family.state !== 'cleaning_credentials') {
      return { ok: false, code: 'phase_blocked', reason: '当前家族不在凭据清除待续办阶段', family }
    }
    if (hasTargetChangedInOp(deps.store, family)) {
      return { ok: false, code: 'target_changed', reason: '目标范围或登录态已变化，原确认已失效，请重新预览并确认', family }
    }
    const matrix = buildActionMatrix({ familyId: input.familyId, state: family.state, accessMode: mode, manifestCorrupted: deps.isCorrupted(), hasTargetChanged: false })
    if (!matrix.retry_remove.allowed) return { ok: false, code: matrix.retry_remove.code ?? 'phase_blocked', reason: matrix.retry_remove.reason }
    const op = family.active_op_id === undefined ? undefined : deps.store.get('cli_operations', family.active_op_id)
    if (op === undefined) return { ok: false, code: 'corrupted_state', reason: '缺少对应移除操作记录，无法续办' }
    return executeCleanupInQueue(deps, family, op)
  })
}

/** 保持兼容导出：按当前阶段委派至 draining 推进或 cleaning 重试。 */
export async function advanceOrRetryRemove(
  deps: RemoveFlowDeps,
  input: { readonly familyId: string; readonly accessMode?: RuntimeAccessMode },
): Promise<RemoveActionResult> {
  const fam = deps.store.get('cli_lifecycle', input.familyId)
  return fam?.state === 'cleaning_credentials' ? retryRemoveCleanup(deps, input) : advanceDrainingOnly(deps, input)
}
