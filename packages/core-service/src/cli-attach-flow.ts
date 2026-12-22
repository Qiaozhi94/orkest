/**
 * F055（FR-003 / IR-001 / §5「接入与改路径」；F055-CODE-002 / 010）：
 * 严格路径核验、提交前实时复核、跨命名空间分阶段写入、回读核对、注册校验与条件 CAS 补偿。
 */

import { createHash } from 'node:crypto'

import { sanitizeProfileName } from '@qiaozhi/orkest-contracts'
import type { PathVerificationInput, PathVerificationResult } from '@qiaozhi/orkest-contracts'
import type { CliAccountRecord, CliLifecycleRecord, CliOperationRecord, CoreStore } from '@qiaozhi/orkest-core-storage'

import { commitAttachOperation, compensateWrites, recoverPendingAttachOps, recoverSingleManualAttachOp, verifyOrCompensateFailedWrite } from './cli-attach-recovery.ts'
import { readFieldPath, readRelevantConfigRevisions, resolveDefaultNamespaceWrites } from './cli-host-bridge.ts'
import type { RuntimeAccessMode } from './cli-permissions.ts'
import { buildActionMatrix } from './cli-permissions.ts'

export { recoverPendingAttachOps, recoverSingleManualAttachOp }

export interface NamespaceWriteSpec {
  readonly namespace: string
  readonly field: string
  readonly value: unknown
  readonly baselineRevision?: number
}

export interface SettingsBridgePort {
  readRevision(namespace: string): Promise<{ readonly revision: number; readonly values: Readonly<Record<string, unknown>> }>
  writeField(namespace: string, field: string, value: unknown, expectedRevision?: number): Promise<{ readonly ok: true; readonly revision: number } | { readonly ok: false; readonly code: string; readonly reason: string }>
}

export interface PathVerifierPort {
  verify(input: PathVerificationInput): Promise<Omit<PathVerificationResult, 'token' | 'verifiedAt'>>
}

export type RegistrationVerifier = (
  familyId: string,
  expected?: { readonly expectedPath?: string },
) => Promise<{ readonly ok: boolean; readonly code?: string; readonly reason?: string }>

export interface AttachOrEditInput {
  readonly opId: string
  readonly kind: 'attach' | 'edit_path'
  readonly runtimeId: string
  readonly familyId: string
  readonly mode: 'auto' | 'manual'
  readonly path?: string
  readonly fileIdentity?: string
  readonly profileName?: string
  readonly accountId?: string
  readonly executorId?: string
  readonly deployment?: 'cloud' | 'local'
  readonly verificationToken: string
  readonly configRevisions?: Readonly<Record<string, number>>
  readonly expectedRevision?: number
  readonly namespaceWrites?: readonly NamespaceWriteSpec[]
  readonly accessMode?: RuntimeAccessMode
}

export interface AttachFlowResult {
  readonly ok: boolean
  readonly code?: string
  readonly reason?: string
  readonly family?: CliLifecycleRecord
  readonly op?: CliOperationRecord
  readonly replayed?: boolean
}

export function verificationTokenOf(input: {
  readonly runtimeId: string
  readonly familyId: string
  readonly mode: 'auto' | 'manual'
  readonly path?: string
  readonly fileIdentity?: string
  readonly profileName?: string
  readonly configRevisions?: Readonly<Record<string, number>>
}): string {
  const revPart = Object.entries(input.configRevisions ?? {}).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join(',')
  const payload = [input.runtimeId, input.familyId, input.mode, input.path ?? '', input.fileIdentity ?? '', input.profileName?.trim() ?? '', revPart].join('|')
  return `vtok_${createHash('sha256').update(payload).digest('hex').slice(0, 24)}`
}

export async function runVerifyPath(
  deps: { readonly now: () => string; readonly verifier?: PathVerifierPort; readonly settings?: SettingsBridgePort },
  input: PathVerificationInput,
): Promise<PathVerificationResult> {
  const verifiedAt = deps.now()
  if (input.familyId === 'dsh-native') {
    return { ok: false, mode: input.mode, familyId: input.familyId, code: 'unsupported', reason: 'DeepSeek Harness 属于宿主内建运行时，不支持自定义路径接入', verifiedAt }
  }
  if (input.mode === 'manual' && (input.path === undefined || input.path.trim().length === 0)) {
    return { ok: false, mode: input.mode, familyId: input.familyId, code: 'not_found', reason: '请填写执行主机上的可执行文件路径', verifiedAt }
  }
  const probe = deps.verifier === undefined
    ? { ok: true, mode: input.mode, familyId: input.familyId, ...(input.path === undefined ? {} : { resolvedPath: input.path, canonicalPath: input.path, fileIdentity: `path:${input.path}` }) }
    : await deps.verifier.verify(input)
  if (!probe.ok) return { ...probe, verifiedAt }
  const capturedRevisions = input.configRevisions !== undefined
    ? input.configRevisions
    : (deps.settings === undefined ? undefined : await readRelevantConfigRevisions(deps.settings, input.familyId))
  const hasRevisions = capturedRevisions !== undefined && Object.keys(capturedRevisions).length > 0
  const token = verificationTokenOf({
    runtimeId: input.runtimeId,
    familyId: input.familyId,
    mode: input.mode,
    ...(probe.resolvedPath === undefined ? (input.path === undefined ? {} : { path: input.path }) : { path: probe.resolvedPath }),
    ...(probe.fileIdentity === undefined ? {} : { fileIdentity: probe.fileIdentity }),
    ...(input.profileName === undefined ? {} : { profileName: input.profileName }),
    ...(hasRevisions ? { configRevisions: capturedRevisions } : {}),
  })
  return { ...probe, ...(hasRevisions ? { configRevisions: capturedRevisions } : {}), token, verifiedAt }
}

export async function runAttachOrEdit(
  deps: {
    readonly store: CoreStore
    readonly now: () => string
    readonly isCorrupted: () => boolean
    readonly settings?: SettingsBridgePort
    readonly pathVerifier?: PathVerifierPort
    readonly verifyRegistered?: RegistrationVerifier
    readonly readAuthBaselineRev?: (account: CliAccountRecord) => number | undefined
  },
  input: AttachOrEditInput,
): Promise<AttachFlowResult> {
  const cur = deps.store.get('cli_lifecycle', input.familyId)
  const cleanProfile = input.profileName === undefined ? undefined : sanitizeProfileName(input.profileName)
  if (input.kind === 'attach' && cleanProfile === undefined) {
    return { ok: false, code: 'invalid_input', reason: '账号 Profile 名称不能为空' }
  }

  const expectedToken = verificationTokenOf({
    runtimeId: input.runtimeId,
    familyId: input.familyId,
    mode: input.mode,
    ...(input.path === undefined ? {} : { path: input.path }),
    ...(input.fileIdentity === undefined ? {} : { fileIdentity: input.fileIdentity }),
    ...(cleanProfile === undefined ? {} : { profileName: cleanProfile }),
    ...(input.configRevisions === undefined ? {} : { configRevisions: input.configRevisions }),
  })
  if (input.verificationToken !== expectedToken) {
    return { ok: false, code: 'verification_stale', reason: '路径、文件身份、Profile 名称或配置修订已变化，请重新核验后再提交' }
  }

  const existingOp = deps.store.get('cli_operations', input.opId)
  if (existingOp !== undefined) {
    if (existingOp.input_digest !== expectedToken) {
      return { ok: false, code: 'idempotency_conflict', reason: '同一操作 ID 携带了不同输入参数，已拒绝' }
    }
    if (existingOp.stage === 'completed') {
      return { ok: true, family: existingOp.result_family_snapshot ?? deps.store.get('cli_lifecycle', input.familyId), op: existingOp, replayed: true }
    }
  }

  const state = cur?.state ?? 'removed'
  const action = input.kind === 'attach' ? 'add_cli' : 'edit_path'
  const matrix = buildActionMatrix({ familyId: input.familyId, state, accessMode: input.accessMode ?? 'full', manifestCorrupted: deps.isCorrupted() })
  if (!matrix[action].allowed) {
    return { ok: false, code: matrix[action].code ?? 'phase_blocked', reason: matrix[action].reason ?? '当前不允许执行该操作' }
  }
  if (input.kind === 'attach' && cur !== undefined && cur.state !== 'removed') {
    return { ok: false, code: 'duplicate_family', reason: `${input.familyId} 已接入，请前往该 CLI 管理详情或账号入口操作` }
  }
  if (input.expectedRevision !== undefined && cur !== undefined && cur.revision !== input.expectedRevision) {
    return { ok: false, code: 'revision_conflict', reason: '家族配置修订已变更，请刷新后重试' }
  }

  // F055-CODE-002：提交前实时复核目标可执行文件与 fileIdentity，核验后被删除或替换一律拒绝
  if (deps.pathVerifier !== undefined) {
    const live = await deps.pathVerifier.verify({
      runtimeId: input.runtimeId,
      familyId: input.familyId,
      mode: input.mode,
      ...(input.path === undefined ? {} : { path: input.path }),
      ...(cleanProfile === undefined ? {} : { profileName: cleanProfile }),
      ...(input.configRevisions === undefined ? {} : { configRevisions: input.configRevisions }),
    })
    if (!live.ok) {
      return { ok: false, code: 'verification_stale', reason: live.reason ?? '提交前复核可执行文件未通过，请重新核验' }
    }
    if (input.fileIdentity !== undefined && live.fileIdentity !== input.fileIdentity) {
      return { ok: false, code: 'verification_stale', reason: '目标可执行文件在核验后已变化，请重新核验后再提交' }
    }
  }

  // F055-CODE-002：若核验阶段捕获了宿主设置修订，提交前必须核对未发生并发配置修改
  if (deps.settings !== undefined && input.configRevisions !== undefined && Object.keys(input.configRevisions).length > 0) {
    const liveRevs = await readRelevantConfigRevisions(deps.settings, input.familyId)
    for (const [ns, expectedRev] of Object.entries(input.configRevisions)) {
      if (liveRevs[ns] !== expectedRev) {
        return { ok: false, code: 'verification_stale', reason: `宿主设置 ${ns} 自路径核验后已发生并发修改，请重新核验后再提交` }
      }
    }
  }

  let writes: readonly NamespaceWriteSpec[]
  if (input.namespaceWrites !== undefined) {
    writes = input.namespaceWrites
  } else if (deps.settings === undefined) {
    writes = []
  } else {
    const resolved = await resolveDefaultNamespaceWrites(input, deps.settings, input.configRevisions)
    if (!resolved.ok) {
      return { ok: false, code: resolved.code, reason: resolved.reason }
    }
    writes = resolved.writes
  }

  const at = deps.now()
  const isReattach = input.kind === 'attach' && cur?.state === 'removed'
  const nextGeneration = isReattach ? cur.generation + 1 : (cur?.generation ?? 1)
  const plans: NonNullable<CliOperationRecord['namespace_plans']>[number][] = writes.map(w => ({
    namespace: w.namespace,
    field: w.field,
    ...(w.baselineRevision === undefined ? {} : { baseline_revision: w.baselineRevision }),
    planned_digest: createHash('sha256').update(JSON.stringify({ field: w.field, value: w.value })).digest('hex').slice(0, 16),
    ...(w.value === undefined ? {} : { planned_value_json: JSON.stringify(w.value) }),
    verified: false,
  }))
  const plannedAccount = input.kind === 'attach' && !isReattach && cleanProfile !== undefined
    ? {
      account_id: input.accountId ?? 'default',
      executor_id: input.executorId ?? input.familyId,
      profile_name: cleanProfile,
      ...(input.deployment === undefined ? {} : { deployment: input.deployment }),
    }
    : undefined

  let op: CliOperationRecord = {
    op_id: input.opId,
    kind: input.kind,
    family_id: input.familyId,
    ...(input.accountId === undefined ? {} : { account_id: input.accountId }),
    generation: nextGeneration,
    stage: 'writing_settings',
    input_digest: expectedToken,
    expected_revision: input.expectedRevision ?? cur?.revision ?? 0,
    ...(cur?.state === undefined ? {} : { previous_family_state: cur.state }),
    ...(isReattach ? { is_reattach: true } : {}),
    ...(plannedAccount === undefined ? {} : { planned_account: plannedAccount }),
    namespace_plans: plans,
    created_at: existingOp?.created_at ?? at,
    updated_at: at,
  }
  await deps.store.put('cli_operations', op)

  const applied: { readonly spec: NamespaceWriteSpec; readonly prevValue: unknown; readonly writtenRev: number }[] = []
  if (deps.settings !== undefined && writes.length > 0) {
    const updatedPlans = [...plans]
    for (let i = 0; i < writes.length; i++) {
      const spec = writes[i]!
      const before = await deps.settings.readRevision(spec.namespace)
      const prevValue = readFieldPath(before.values, spec.field)
      const expectedRev = spec.baselineRevision ?? before.revision
      // F055-CODE-010：在真正写入宿主设置前先落盘原值与基线修订，确保回执前崩溃重启时可按修订回读与安全补偿
      updatedPlans[i] = {
        ...updatedPlans[i]!,
        baseline_revision: expectedRev,
        ...(prevValue === undefined ? {} : { previous_value_json: JSON.stringify(prevValue) }),
      }
      op = { ...op, namespace_plans: updatedPlans, updated_at: deps.now() }
      await deps.store.put('cli_operations', op)

      const res = await deps.settings.writeField(spec.namespace, spec.field, spec.value, expectedRev)
      if (!res.ok) {
        const currentSafe = await verifyOrCompensateFailedWrite(deps.settings, spec, prevValue, expectedRev, res.code)
        const priorSafe = await compensateWrites(deps.settings, applied)
        const restored = currentSafe && priorSafe
        op = {
          ...op,
          stage: restored ? 'failed' : 'manual_required',
          error: restored ? `${spec.namespace}: ${res.reason}` : `${spec.namespace}: ${res.reason}（写入结果未知或回滚补偿未获证实，已保持拒派）`,
          namespace_plans: updatedPlans,
          updated_at: deps.now(),
        }
        await deps.store.put('cli_operations', op)
        return { ok: false, code: restored ? res.code : 'rollback_unverified', reason: op.error, op }
      }
      const after = await deps.settings.readRevision(spec.namespace).catch(() => undefined)
      const actualAfter = after === undefined ? undefined : readFieldPath(after.values, spec.field)
      const expectedWrittenRev = expectedRev + 1
      if (
        res.revision !== expectedWrittenRev
        || after === undefined
        || after.revision !== expectedWrittenRev
        || JSON.stringify(actualAfter) !== JSON.stringify(spec.value)
      ) {
        applied.push({ spec, prevValue, writtenRev: expectedWrittenRev })
        updatedPlans[i] = { ...updatedPlans[i]!, written_revision: expectedWrittenRev }
        const restored = await compensateWrites(deps.settings, applied)
        op = {
          ...op,
          stage: restored ? 'failed' : 'manual_required',
          error: restored ? `${spec.namespace}: 回读校验不匹配，已回滚本操作写入` : `${spec.namespace}: 回读校验不匹配且回滚未获证实（可能已被并发改写），已保持拒派`,
          namespace_plans: updatedPlans,
          updated_at: deps.now(),
        }
        await deps.store.put('cli_operations', op)
        return { ok: false, code: restored ? 'write_unverified' : 'rollback_unverified', reason: op.error, op }
      }
      applied.push({ spec, prevValue, writtenRev: res.revision })
      updatedPlans[i] = { ...updatedPlans[i]!, written_revision: res.revision, verified: true }
      op = { ...op, namespace_plans: updatedPlans, updated_at: deps.now() }
      await deps.store.put('cli_operations', op)
    }
  }

  // F055-CODE-002 / 010：核实目标家族已在执行器注册表实际注册并校验路径与版本，失败时须证实回滚还原原值，否则落 manual_required 持续拒派
  if (deps.verifyRegistered !== undefined) {
    const expectedPath = input.mode === 'manual' && input.path !== undefined && input.path.trim().length > 0 ? input.path : undefined
    const reg = await deps.verifyRegistered(input.familyId, expectedPath === undefined ? undefined : { expectedPath })
    if (!reg.ok) {
      const restored = applied.length === 0 || (deps.settings !== undefined && await compensateWrites(deps.settings, applied))
      const baseReason = reg.reason ?? `执行器 ${input.familyId} 未在注册表启用`
      op = {
        ...op,
        stage: restored ? 'failed' : 'manual_required',
        error: restored ? baseReason : `${baseReason}（设置回滚未获证实，已保持拒派，请核实宿主配置并执行定向恢复）`,
        updated_at: deps.now(),
      }
      await deps.store.put('cli_operations', op)
      return { ok: false, code: restored ? (reg.code ?? 'plugin_missing') : 'rollback_unverified', reason: op.error, op }
    }
  }

  op = { ...op, stage: 'committing', updated_at: deps.now() }
  await deps.store.put('cli_operations', op)

  const committed = await commitAttachOperation(deps.store, op, deps.now, deps.readAuthBaselineRev)
  return { ok: true, family: committed.family, op: committed.op }
}
