/**
 * F055（FR-005 / F055-CODE-005 / 006）：受管 CLI 单账号增删改名、进程退出回执、原 ID 恢复与重新授权解锁操作。
 * 拆分自 `cli-lifecycle-service.ts` 以保持各模块职责单一且低于单文件行数上限。
 */

import { randomBytes } from 'node:crypto'

import { cliAccountRecordIdOf, isPrivateCodexExecutor, sanitizeProfileName } from '@qiaozhi/orkest-contracts'
import type { CliAccountRecord, CliLifecycleRecord, CoreStore } from '@qiaozhi/orkest-core-storage'

import type { AccountHostPort } from './cli-account-host.ts'
import type { CliAdmissionService } from './cli-admission.ts'
import { commitAccountReauth, syncCliManifest } from './cli-manifest.ts'
import { buildActionMatrix } from './cli-permissions.ts'
import type { RuntimeAccessMode } from './cli-permissions.ts'

export type AccountAuthState = 'signed_in' | 'signed_out' | 'unknown'

export interface AccountAuthVerification {
  readonly signedIn: boolean
  /** F055-CODE-006 R6：严格三态认证探测结果；探测抛错、适配器缺失或未决时必须为 unknown，绝不可当成 signed_out。 */
  readonly authState?: AccountAuthState
  readonly observedAt: number | string
  /** F055-CODE-006：适配器或登录回执出具的本次新授权签发时间（毫秒或 ISO），非普通文件 mtime。 */
  readonly authIssuedAt?: number | string
  /** F055-CODE-006：执行器上报的授权修订号（如 codexAuthRevision），须严格晚于加回基线修订。 */
  readonly authRevision?: number
  /** F055-CODE-006：本轮受管登录流程颁发的绑定账号与代次的新授权凭证引用。 */
  readonly freshAuthProof?: string
  readonly onProofConsumed?: () => void
  readonly bindingStamp?: string
  readonly evidenceRef?: string
  readonly reason?: string
}

function toEpochMs(value: number | string): number {
  return typeof value === 'number' ? value : Date.parse(value)
}

export interface CliAccountOpsDeps {
  readonly store: CoreStore
  readonly now: () => string
  readonly admission: CliAdmissionService
  readonly isCorrupted: () => boolean
  readonly effectiveMode: (requested?: RuntimeAccessMode) => RuntimeAccessMode
  readonly scheduleDrainAdvance: (familyId: string) => void
  readonly accountHost?: AccountHostPort
  readonly verifyAccountAuth?: (account: CliAccountRecord) => Promise<AccountAuthVerification>
  /** F055-CODE-019：判断目标账号是否支持受管授权回执（支持时禁止仅靠 manualConfirm 人工确认绕过）。 */
  readonly supportsManagedAuthReceipt?: (account: CliAccountRecord) => boolean
}

export interface BeginAccountReauthResult {
  readonly ok: boolean
  readonly code?: string
  readonly reason?: string
  readonly sessionId?: string
  readonly generation?: number
  readonly initialSignedIn?: boolean
  readonly initialAuthState?: AccountAuthState
  readonly manualConfirmAllowed?: boolean
  readonly bindingStamp?: string
}

export interface CliAccountOps {
  addAccount(input: { readonly familyId: string; readonly accountId: string; readonly executorId: string; readonly profileName: string; readonly deployment?: 'cloud' | 'local'; readonly bindingDir?: string; readonly bindingStamp?: string; readonly accessMode?: RuntimeAccessMode }): Promise<{ readonly ok: boolean; readonly code?: string; readonly reason?: string; readonly account?: CliAccountRecord }>
  renameAccount(input: { readonly familyId: string; readonly accountId: string; readonly profileName: string; readonly accessMode?: RuntimeAccessMode }): Promise<{ readonly ok: boolean; readonly code?: string; readonly reason?: string; readonly account?: CliAccountRecord }>
  removeAccount(input: { readonly familyId: string; readonly accountId: string; readonly waitProcessExit?: boolean; readonly accessMode?: RuntimeAccessMode }): Promise<{ readonly ok: boolean; readonly code?: string; readonly reason?: string; readonly account?: CliAccountRecord }>
  markAccountExited(input: { readonly familyId: string; readonly accountId: string }): Promise<{ readonly ok: boolean; readonly family?: CliLifecycleRecord }>
  restoreAccount(input: { readonly familyId: string; readonly accountId: string; readonly accessMode?: RuntimeAccessMode }): Promise<{ readonly ok: boolean; readonly code?: string; readonly reason?: string; readonly account?: CliAccountRecord }>
  confirmAccountReauth(input: { readonly familyId: string; readonly accountId: string; readonly generation: number; readonly evidenceRef: string; readonly expectedBindingStamp?: string }): Promise<{ readonly ok: boolean; readonly code?: string; readonly reason?: string; readonly account?: CliAccountRecord }>
  /** F055-CODE-006 R5：为终端登录（如 OpenCode/ZCode/Agy 等无签发时间 CLI）发起服务端受管重登会话，记录发起前的登录态与绑定戳。 */
  beginAccountReauth(input: { readonly familyId: string; readonly accountId: string; readonly accessMode?: RuntimeAccessMode }): Promise<BeginAccountReauthResult>
  verifyAndUnlockAccountReauth(input: { readonly familyId: string; readonly accountId: string; readonly generation?: number; readonly reauthSessionId?: string; readonly manualConfirm?: boolean; readonly expectedBindingStamp?: string; readonly freshAuthProof?: string; readonly freshAuthCompletedAt?: number | string; readonly accessMode?: RuntimeAccessMode }): Promise<{ readonly ok: boolean; readonly code?: string; readonly reason?: string; readonly account?: CliAccountRecord }>
}

interface ManagedReauthSession {
  readonly sessionId: string
  readonly familyId: string
  readonly accountId: string
  readonly generation: number
  readonly reauthRequiredAt?: string
  readonly bindingStamp?: string
  readonly initialAuthState: AccountAuthState
  readonly manualConfirmAllowed: boolean
}

function authStateOf(probe: AccountAuthVerification): AccountAuthState {
  if (probe.authState !== undefined) return probe.authState
  return probe.signedIn ? 'signed_in' : 'signed_out'
}

export function createCliAccountOps(deps: CliAccountOpsDeps): CliAccountOps {
  const { store, now, admission, isCorrupted, effectiveMode, scheduleDrainAdvance } = deps
  const reauthSessions = new Map<string, ManagedReauthSession>()
  const consumedProofs = new Set<string>()
  const hasManagedAuthReceipt = (acc: CliAccountRecord): boolean =>
    deps.supportsManagedAuthReceipt?.(acc) ?? isPrivateCodexExecutor(acc.executor_id)

  return {
    async addAccount(input) {
      const family = store.get('cli_lifecycle', input.familyId)
      const matrix = buildActionMatrix({ familyId: input.familyId, state: family?.state ?? 'removed', accessMode: effectiveMode(input.accessMode), manifestCorrupted: isCorrupted() })
      if (!matrix.manage_accounts.allowed) return { ok: false, code: matrix.manage_accounts.code ?? 'phase_blocked', reason: matrix.manage_accounts.reason }
      const clean = sanitizeProfileName(input.profileName)
      if (clean === undefined) return { ok: false, code: 'invalid_input', reason: '账号 Profile 名称不能为空' }
      const recId = cliAccountRecordIdOf(input.familyId, input.accountId)
      if (store.get('cli_accounts', recId) !== undefined) return { ok: false, code: 'duplicate_account', reason: `账号 ID ${input.accountId} 已存在` }
      const rec: CliAccountRecord = {
        record_id: recId, family_id: input.familyId, account_id: input.accountId, executor_id: input.executorId, profile_name: clean,
        ...(input.deployment === undefined ? {} : { deployment: input.deployment }),
        ...(input.bindingDir === undefined ? {} : { binding_dir: input.bindingDir }),
        ...(input.bindingStamp === undefined ? {} : { binding_stamp: input.bindingStamp }),
        requires_reauth: false, updated_at: now(),
      }
      await store.put('cli_accounts', rec)
      await syncCliManifest(store, now)
      return { ok: true, account: rec }
    },

    async renameAccount(input) {
      const family = store.get('cli_lifecycle', input.familyId)
      const matrix = buildActionMatrix({ familyId: input.familyId, state: family?.state ?? 'removed', accessMode: effectiveMode(input.accessMode), manifestCorrupted: isCorrupted() })
      if (!matrix.manage_accounts.allowed) return { ok: false, code: matrix.manage_accounts.code ?? 'phase_blocked', reason: matrix.manage_accounts.reason }
      const clean = sanitizeProfileName(input.profileName)
      if (clean === undefined) return { ok: false, code: 'invalid_input', reason: '账号 Profile 名称不能为空' }
      const existing = store.get('cli_accounts', cliAccountRecordIdOf(input.familyId, input.accountId))
      if (existing === undefined) return { ok: false, code: 'not_found', reason: `未找到账号：${input.accountId}` }
      const next: CliAccountRecord = { ...existing, profile_name: clean, updated_at: now() }
      await store.put('cli_accounts', next)
      return { ok: true, account: next }
    },

    removeAccount: input =>
      admission.runInFamilyQueue(input.familyId, async () => {
        const family = store.get('cli_lifecycle', input.familyId)
        const matrix = buildActionMatrix({ familyId: input.familyId, state: family?.state ?? 'removed', accessMode: effectiveMode(input.accessMode), manifestCorrupted: isCorrupted() })
        if (!matrix.manage_accounts.allowed) return { ok: false, code: matrix.manage_accounts.code ?? 'phase_blocked', reason: matrix.manage_accounts.reason }
        const existing = store.get('cli_accounts', cliAccountRecordIdOf(input.familyId, input.accountId))
        if (existing === undefined) return { ok: false, code: 'not_found', reason: `未找到账号：${input.accountId}` }
        const pending: CliAccountRecord = { ...existing, retired: true, exiting: input.waitProcessExit === true, updated_at: now() }
        await store.put('cli_accounts', pending)
        if (deps.accountHost !== undefined) {
          const res = await deps.accountHost.unregisterAccount(existing)
          if (!res.ok) {
            await store.put('cli_accounts', existing)
            return { ok: false, code: 'account_unregister_failed', reason: res.reason ?? '注销目标账号失败' }
          }
          if (res.exited) {
            const settled: CliAccountRecord = { ...pending, exiting: false, updated_at: now() }
            await store.put('cli_accounts', settled)
            if (family?.state === 'draining' && admission.blockersOf(input.familyId).length === 0) scheduleDrainAdvance(input.familyId)
            return { ok: true, account: settled }
          }
        }
        return { ok: true, account: pending }
      }),

    markAccountExited: input =>
      admission.runInFamilyQueue(input.familyId, async () => {
        const existing = store.get('cli_accounts', cliAccountRecordIdOf(input.familyId, input.accountId))
        if (existing !== undefined && existing.exiting === true) {
          await store.put('cli_accounts', { ...existing, exiting: false, updated_at: now() })
        }
        const family = store.get('cli_lifecycle', input.familyId)
        if (family?.state === 'draining' && admission.blockersOf(input.familyId).length === 0) {
          scheduleDrainAdvance(input.familyId)
        }
        return { ok: true, ...(family === undefined ? {} : { family }) }
      }),

    restoreAccount: input =>
      admission.runInFamilyQueue(input.familyId, async () => {
        const family = store.get('cli_lifecycle', input.familyId)
        const matrix = buildActionMatrix({ familyId: input.familyId, state: family?.state ?? 'removed', accessMode: effectiveMode(input.accessMode), manifestCorrupted: isCorrupted() })
        if (!matrix.manage_accounts.allowed) return { ok: false, code: matrix.manage_accounts.code ?? 'phase_blocked', reason: matrix.manage_accounts.reason }
        const existing = store.get('cli_accounts', cliAccountRecordIdOf(input.familyId, input.accountId))
        if (existing === undefined || existing.retired !== true) return { ok: false, code: 'not_found', reason: `未找到可恢复的已移除账号：${input.accountId}` }
        if (existing.exiting === true) return { ok: false, code: 'account_exiting', reason: `账号 ${existing.profile_name}（${existing.account_id}）进程尚未退出，退出完成后才可恢复` }
        if (deps.accountHost !== undefined) {
          const res = await deps.accountHost.reregisterAccount(existing)
          if (!res.ok) return { ok: false, code: 'account_reregister_failed', reason: res.reason ?? '恢复账号登记失败' }
        }
        const next: CliAccountRecord = { ...existing, retired: false, exiting: false, updated_at: now() }
        await store.put('cli_accounts', next)
        await syncCliManifest(store, now)
        return { ok: true, account: next }
      }),

    confirmAccountReauth: input =>
      admission.runInFamilyQueue(input.familyId, async () => {
        const family = store.get('cli_lifecycle', input.familyId)
        if (family === undefined || family.state !== 'attached') return { ok: false, code: 'phase_blocked', reason: '家族当前不处于已接入状态，不能解除重新授权限制' }
        const existing = store.get('cli_accounts', cliAccountRecordIdOf(input.familyId, input.accountId))
        if (existing === undefined) return { ok: false, code: 'not_found', reason: `未找到账号：${input.accountId}` }
        if (existing.reauth_generation !== undefined && input.generation !== existing.reauth_generation) {
          return { ok: false, code: 'stale_auth_evidence', reason: '该授权证据属于旧的生命周期代次，不能解锁当前重登要求' }
        }
        if (input.expectedBindingStamp !== undefined && existing.binding_stamp !== undefined && input.expectedBindingStamp !== existing.binding_stamp) {
          return { ok: false, code: 'binding_mismatch', reason: '授权绑定身份不匹配，拒绝解锁' }
        }
        const next = await commitAccountReauth(store, now, existing, input.evidenceRef)
        return { ok: true, account: next }
      }),

    beginAccountReauth: input =>
      admission.runInFamilyQueue(input.familyId, async () => {
        const family = store.get('cli_lifecycle', input.familyId)
        const matrix = buildActionMatrix({ familyId: input.familyId, state: family?.state ?? 'removed', accessMode: effectiveMode(input.accessMode), manifestCorrupted: isCorrupted() })
        if (!matrix.login_account.allowed) return { ok: false, code: matrix.login_account.code ?? 'phase_blocked', reason: matrix.login_account.reason }
        if (family === undefined || family.state !== 'attached') return { ok: false, code: 'phase_blocked', reason: '家族当前不处于已接入状态，不能发起重新授权会话' }
        const existing = store.get('cli_accounts', cliAccountRecordIdOf(input.familyId, input.accountId))
        if (existing === undefined) return { ok: false, code: 'not_found', reason: `未找到账号：${input.accountId}` }
        if (deps.verifyAccountAuth === undefined) {
          return { ok: false, code: 'auth_probe_unavailable', reason: '服务端认证核验探针未就绪，无法发起受管重登会话' }
        }
        const probe = await deps.verifyAccountAuth(existing)
        const initialAuthState = authStateOf(probe)
        const manualConfirmAllowed = !hasManagedAuthReceipt(existing)
        const generation = existing.reauth_generation ?? family.generation
        const bindingStamp = probe.bindingStamp ?? existing.binding_stamp
        const sessionId = `reauth_${randomBytes(12).toString('hex')}`
        reauthSessions.set(sessionId, {
          sessionId, familyId: input.familyId, accountId: input.accountId, generation,
          ...(existing.reauth_required_at === undefined ? {} : { reauthRequiredAt: existing.reauth_required_at }),
          ...(bindingStamp === undefined ? {} : { bindingStamp }),
          initialAuthState, manualConfirmAllowed,
        })
        return {
          ok: true, sessionId, generation, initialSignedIn: initialAuthState === 'signed_in',
          initialAuthState, manualConfirmAllowed, ...(bindingStamp === undefined ? {} : { bindingStamp }),
        }
      }),

    verifyAndUnlockAccountReauth: input =>
      admission.runInFamilyQueue(input.familyId, async () => {
        const family = store.get('cli_lifecycle', input.familyId)
        const mode = effectiveMode(input.accessMode)
        const matrix = buildActionMatrix({ familyId: input.familyId, state: family?.state ?? 'removed', accessMode: mode, manifestCorrupted: isCorrupted() })
        if (!matrix.login_account.allowed) return { ok: false, code: matrix.login_account.code ?? 'phase_blocked', reason: matrix.login_account.reason }
        if (family === undefined || family.state !== 'attached') return { ok: false, code: 'phase_blocked', reason: '家族当前不处于已接入状态，不能解除重新授权限制' }
        const existing = store.get('cli_accounts', cliAccountRecordIdOf(input.familyId, input.accountId))
        if (existing === undefined) return { ok: false, code: 'not_found', reason: `未找到账号：${input.accountId}` }
        if (!existing.requires_reauth) return { ok: true, account: existing }
        const requiredGen = existing.reauth_generation ?? family.generation
        if (input.generation !== undefined && input.generation !== requiredGen) {
          return { ok: false, code: 'stale_auth_evidence', reason: '该授权回执属于旧生命周期代次，拒绝解锁' }
        }
        if (deps.verifyAccountAuth === undefined) {
          return { ok: false, code: 'auth_probe_unavailable', reason: '服务端认证核验探针未就绪，无法确认本轮登录状态' }
        }
        if (input.manualConfirm === true && hasManagedAuthReceipt(existing)) {
          return { ok: false, code: 'manual_confirm_not_allowed', reason: '该账号支持受管登录回执，不允许仅通过人工确认解除重登限制，请完成本轮受管登录' }
        }
        const probe = await deps.verifyAccountAuth(existing)
        const endAuthState = authStateOf(probe)
        if (endAuthState !== 'signed_in') {
          return { ok: false, code: 'auth_not_verified', reason: probe.reason ?? '服务端实时核验未检测到已登录态，请完成登录后重试' }
        }
        if (existing.binding_stamp !== undefined && probe.bindingStamp !== undefined && probe.bindingStamp !== existing.binding_stamp) {
          return { ok: false, code: 'binding_mismatch', reason: '实时账号绑定身份与受管目标不匹配，拒绝解锁' }
        }
        if (input.expectedBindingStamp !== undefined && probe.bindingStamp !== undefined && probe.bindingStamp !== input.expectedBindingStamp) {
          return { ok: false, code: 'binding_mismatch', reason: '发起登录时的绑定身份与当前目标不匹配，拒绝解锁' }
        }
        const reqMs = existing.reauth_required_at === undefined ? undefined : Date.parse(existing.reauth_required_at)
        if (reqMs !== undefined && Number.isFinite(reqMs)) {
          const obsMs = toEpochMs(probe.observedAt)
          if (!Number.isFinite(obsMs) || obsMs < reqMs) {
            return { ok: false, code: 'stale_auth_evidence', reason: '授权观测时间早于本轮加回重登要求，拒绝解锁' }
          }
        }
        if (probe.authIssuedAt !== undefined) {
          const issuedMs = toEpochMs(probe.authIssuedAt)
          if (!Number.isFinite(issuedMs) || (reqMs !== undefined && Number.isFinite(reqMs) && issuedMs < reqMs)) {
            return { ok: false, code: 'stale_auth_evidence', reason: '新授权签发时间早于本轮加回重登要求，拒绝解锁旧登录' }
          }
        }
        // F055-CODE-006 R4/R5：绝不把单独的进程内修订计数变化视为新授权；且严格禁止旧回执/旧会话跨代重用：
        // 1) 适配器持久化签发时间 authIssuedAt >= reqMs；
        // 2) 服务端本代次一次性受管登录回执 freshAuthProof（校验完成时间且绝不重用）；
        // 3) 服务端受管重登会话 reauthSessionId（证实 signed_out -> signed_in 跃迁，或无签发时间 CLI 在写权限下的显式人工续办确认）。
        const issuedFresh = probe.authIssuedAt !== undefined
          && Number.isFinite(toEpochMs(probe.authIssuedAt))
          && (reqMs === undefined || !Number.isFinite(reqMs) || toEpochMs(probe.authIssuedAt) >= reqMs)
        const rawProof = input.freshAuthProof ?? probe.freshAuthProof
        const proofCompletedOk = input.freshAuthCompletedAt === undefined
          || reqMs === undefined
          || !Number.isFinite(reqMs)
          || (Number.isFinite(toEpochMs(input.freshAuthCompletedAt)) && toEpochMs(input.freshAuthCompletedAt) >= reqMs)
        const hasFreshProof = typeof rawProof === 'string'
          && rawProof.trim().length > 0
          && !consumedProofs.has(rawProof)
          && existing.reauth_evidence_ref !== rawProof
          && proofCompletedOk

        let sessionRef: string | undefined
        if (input.reauthSessionId !== undefined) {
          const sess = reauthSessions.get(input.reauthSessionId)
          if (
            sess !== undefined
            && sess.familyId === input.familyId
            && sess.accountId === input.accountId
            && sess.generation === requiredGen
            && sess.reauthRequiredAt === existing.reauth_required_at
            && (sess.bindingStamp === undefined || probe.bindingStamp === undefined || sess.bindingStamp === probe.bindingStamp)
          ) {
            // F055-CODE-006 R6 / 019：自动跃迁仅接受明确 signed_out -> signed_in；人工续办仅限无受管登录回执能力的终端 CLI
            if (sess.initialAuthState === 'signed_out') {
              sessionRef = `reauth-session:${sess.sessionId}:transition:g${requiredGen}`
            } else if (input.manualConfirm === true && mode === 'full' && sess.manualConfirmAllowed && !hasManagedAuthReceipt(existing)) {
              sessionRef = `reauth-session:${sess.sessionId}:manual:g${requiredGen}`
            }
          }
        }

        if (!issuedFresh && !hasFreshProof && sessionRef === undefined) {
          return {
            ok: false,
            code: 'stale_auth_evidence',
            reason: '缺少可证明发生在本轮加回之后的成功授权回执或未观测到退出后重新登录跃迁，请先退出重登或经受管续办确认后重试',
          }
        }
        const evidence = (hasFreshProof ? rawProof : undefined) ?? sessionRef ?? probe.evidenceRef ?? `reauth:g${requiredGen}:${probe.observedAt}`
        let next: CliAccountRecord
        try {
          next = await commitAccountReauth(store, now, existing, evidence)
        } catch {
          return { ok: false, code: 'reauth_persist_failed', reason: '重新授权结果保存失败，请重试核验' }
        }
        if (sessionRef !== undefined && input.reauthSessionId !== undefined) reauthSessions.delete(input.reauthSessionId)
        if (hasFreshProof && rawProof === evidence) {
          consumedProofs.add(evidence)
          if (probe.freshAuthProof === evidence) probe.onProofConsumed?.()
        }
        return { ok: true, account: next }
      }),
  }
}
