/**
 * F055-CODE-018：账号页受管终端登录与重新授权核验协调器。
 *
 * - 发起终端登录前调用 `beginAccountReauth` 锁定发起时的三态登录态与一次性 `reauthSessionId`；
 * - 订阅 `LoginSession.state`，在 `starting` / `awaiting-user` / `verifying` 期间绝不提前核验；
 * - 仅当登录终端正常完成且探测确认已登录（`done, ok: true`）后，携带原 `reauthSessionId` 恰好核验一次；
 * - 登录失败（`done, ok: false` / `failed`）或用户取消（`cancel()`）时立即清理监听，绝不解锁；
 * - 统一提取带错误码的业务失败 `reason` 与网关 `Rejection.message`，并在 `manualConfirmAllowed` 时暴露人工续办入口。
 */

import type { LoginPhase, LoginSession } from '../../login-session.ts'
import type { OrRejection } from '../../data/api.ts'
import type { RuntimeManagementApi } from '../../data/runtime-api.ts'

export interface ManagedReauthAccountRef {
  readonly familyId: string
  readonly accountId: string
  readonly executorId: string
  readonly profileName: string
  readonly requiresReauth: boolean
  readonly reauthGeneration?: number
}

export interface ManualReauthPrompt {
  readonly account: ManagedReauthAccountRef
  readonly reauthSessionId: string
  readonly reason: string
}

type VerifyResponse = OrRejection<{ readonly ok: boolean; readonly code?: string; readonly reason?: string }>

/** F055-CODE-018：从业务失败（`{ ok: false, code, reason }`）或网关拒绝（`{ ok: false, code, message }`）统一提取可读错误原因。 */
export function reauthErrorMessageOf(res: VerifyResponse | undefined): string | undefined {
  if (res === undefined || res.ok) return undefined
  if ('reason' in res && typeof res.reason === 'string' && res.reason.trim().length > 0) return res.reason
  if ('message' in res && typeof res.message === 'string' && res.message.trim().length > 0) return res.message
  return '重新授权核验未通过，请重试'
}

export async function startManagedTerminalLogin(params: {
  readonly account: ManagedReauthAccountRef
  readonly command: string
  readonly runtimeApi: Pick<RuntimeManagementApi, 'beginAccountReauth' | 'verifyAccountReauth'> | undefined
  readonly startLogin: (executorId: string, command: string) => Promise<LoginSession>
  readonly onVerified: () => void
  readonly onError: (message: string) => void
  readonly onManualConfirmAvailable?: (prompt: ManualReauthPrompt) => void
}): Promise<LoginSession> {
  const { account, command, runtimeApi, startLogin, onVerified, onError, onManualConfirmAvailable } = params
  let reauthSessionId: string | undefined
  let manualConfirmAllowed = false
  let generation = account.reauthGeneration

  if (account.requiresReauth && runtimeApi?.beginAccountReauth !== undefined) {
    const started = await runtimeApi.beginAccountReauth({ familyId: account.familyId, accountId: account.accountId }).catch(() => undefined)
    if (started !== undefined && started.ok) {
      reauthSessionId = started.sessionId
      manualConfirmAllowed = started.manualConfirmAllowed === true
      if (started.generation !== undefined) generation = started.generation
    }
  }

  const rawSession = await startLogin(account.executorId, command)
  let settled = false
  let off: (() => void) | undefined

  const cleanup = (): void => {
    if (settled) return
    settled = true
    off?.()
    off = undefined
  }

  const handlePhase = (phase: LoginPhase): void => {
    if (settled) return
    if (phase.kind === 'failed') {
      cleanup()
      onError(phase.detail ?? '登录终端启动失败')
      return
    }
    if (phase.kind !== 'done') return
    cleanup()
    if (!phase.ok) {
      onError(phase.reason ?? '登录未完成，请重试')
      return
    }
    if (!account.requiresReauth || runtimeApi === undefined) {
      onVerified()
      return
    }
    void runtimeApi.verifyAccountReauth({
      familyId: account.familyId,
      accountId: account.accountId,
      ...(generation === undefined ? {} : { generation }),
      ...(reauthSessionId === undefined ? {} : { reauthSessionId }),
    }).then(res => {
      if (res.ok) {
        onVerified()
        return
      }
      const message = reauthErrorMessageOf(res) ?? '重新授权核验未通过'
      onError(message)
      const code = 'code' in res ? res.code : undefined
      if (code === 'stale_auth_evidence' && manualConfirmAllowed && reauthSessionId !== undefined) {
        onManualConfirmAvailable?.({ account, reauthSessionId, reason: message })
      }
    }, (err: unknown) => {
      onError(err instanceof Error ? err.message : '重新授权核验失败')
    })
  }

  off = rawSession.state.subscribe(() => { handlePhase(rawSession.state.getSnapshot()) })
  handlePhase(rawSession.state.getSnapshot())

  return {
    state: rawSession.state,
    submitCode: code => rawSession.submitCode(code),
    cancel() {
      cleanup()
      return rawSession.cancel()
    },
  }
}

export async function confirmManualAccountReauth(params: {
  readonly account: ManagedReauthAccountRef
  readonly reauthSessionId: string
  readonly runtimeApi: Pick<RuntimeManagementApi, 'verifyAccountReauth'>
}): Promise<{ readonly ok: boolean; readonly error?: string }> {
  const res = await params.runtimeApi.verifyAccountReauth({
    familyId: params.account.familyId,
    accountId: params.account.accountId,
    ...(params.account.reauthGeneration === undefined ? {} : { generation: params.account.reauthGeneration }),
    reauthSessionId: params.reauthSessionId,
    manualConfirm: true,
  })
  if (res.ok) return { ok: true }
  return { ok: false, error: reauthErrorMessageOf(res) ?? '人工续办确认失败' }
}
