/**
 * F055-CODE-018 回归测试：
 * 1. 使用真实 startLoginSession + 延迟完成的测试终端：在 starting/运行期间绝不提前核验，
 *    终端成功退出（done, ok=true）后携带发起时原 reauthSessionId 恰好核验一次并解锁；
 * 2. 登录失败（done, ok=false）与中途取消（cancel()）时绝不调用 verifyAccountReauth，且清理会话；
 * 3. 带错误码的业务失败响应（如 stale_auth_evidence）必须透出 reason 提示（不被 isRejection 吞掉），
 *    且仅在 manualConfirmAllowed=true 时暴露人工续办入口。
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { startLoginSession } from '../src/client/login-session.ts'
import type { LoginPhase, LoginSession } from '../src/client/login-session.ts'
import { confirmManualAccountReauth, reauthErrorMessageOf, startManagedTerminalLogin } from '../src/client/views/runtime-v2/reauth-login.ts'
import { createLoginWorld } from './login-support.ts'

function createControllableSession(): {
  readonly session: LoginSession
  readonly emit: (next: LoginPhase) => void
  readonly cancelled: () => boolean
} {
  let phase: LoginPhase = { kind: 'starting' }
  const listeners = new Set<() => void>()
  let isCancelled = false
  return {
    emit(next) {
      phase = next
      for (const l of listeners) l()
    },
    cancelled: () => isCancelled,
    session: {
      state: {
        getSnapshot: () => phase,
        subscribe: l => {
          listeners.add(l)
          return () => { listeners.delete(l) }
        },
      },
      submitCode: () => 'not-waiting',
      cancel() { isCancelled = true },
    },
  }
}

describe('F055-CODE-018：账号页受管终端登录须在终端成功结束后核验，失败/取消不解锁，正确展示错误与人工续办', () => {
  it('使用真实 startLoginSession 延迟完成终端登录：starting 期间零核验，成功后携带原 reauthSessionId 核验一次', async () => {
    let signedIn = false
    const world = createLoginWorld({
      login: {
        readyAt: 5,
        afterExec: [{ at: 10, data: 'OpenCode login ready\r\n' }],
      },
    })

    const verifyCalls: { readonly familyId: string; readonly accountId: string; readonly generation?: number; readonly reauthSessionId?: string; readonly manualConfirm?: boolean }[] = []
    let verifiedCount = 0
    const errors: string[] = []

    const runtimeApi = {
      beginAccountReauth: async () => ({
        ok: true,
        sessionId: 'reauth_sess_opencode_1',
        generation: 2,
        initialSignedIn: false,
        initialAuthState: 'signed_out' as const,
        manualConfirmAllowed: true,
      }),
      verifyAccountReauth: async (input: { readonly familyId: string; readonly accountId: string; readonly generation?: number; readonly reauthSessionId?: string; readonly manualConfirm?: boolean }) => {
        verifyCalls.push(input)
        return signedIn
          ? { ok: true }
          : { ok: false, code: 'auth_not_verified', reason: '尚未登录' }
      },
    }

    const session = await startManagedTerminalLogin({
      account: { familyId: 'opencode', accountId: 'default', executorId: 'opencode', profileName: '主号', requiresReauth: true, reauthGeneration: 2 },
      command: 'opencode auth login',
      runtimeApi,
      startLogin: async (executorId, command) => startLoginSession({
        executorId,
        command,
        deps: {
          ...world.deps,
          timing: { quietMs: 5, outputCapMs: 25, pollMs: 5, urlTimeoutMs: 5_000 },
          recheck: async () => ({ signedIn }),
        },
      }),
      onVerified: () => { verifiedCount += 1 },
      onError: msg => { errors.push(msg) },
    })

    // 启动瞬间（starting）与登录命令刚发出后绝不能提前核验！
    assert.equal(session.state.getSnapshot().kind, 'starting')
    await new Promise(r => setTimeout(r, 60))
    assert.equal(verifyCalls.length, 0, '登录终端尚未退出前绝不可提前调用 verifyAccountReauth')
    const term = world.terminals[0]
    assert.ok(term !== undefined, '应已创建登录终端')
    assert.ok(term.writes.some(w => w.includes('opencode auth login')), '终端应已收到登录命令')

    // 模拟用户在终端完成登录并退出
    signedIn = true
    term.exit()
    await new Promise(r => setTimeout(r, 50))

    assert.equal(session.state.getSnapshot().kind, 'done')
    assert.equal(verifyCalls.length, 1, '终端成功结束后必须恰好调用一次 verifyAccountReauth')
    assert.deepEqual(verifyCalls[0], {
      familyId: 'opencode',
      accountId: 'default',
      generation: 2,
      reauthSessionId: 'reauth_sess_opencode_1',
    })
    assert.equal(verifiedCount, 1)
    assert.deepEqual(errors, [])
  })

  it('终端登录失败或中途取消时绝不调用核验，且清理会话监听', async () => {
    const verifyCalls: unknown[] = []
    const errors: string[] = []
    const runtimeApi = {
      beginAccountReauth: async () => ({ ok: true, sessionId: 'reauth_fail_1', generation: 2, initialAuthState: 'signed_out' as const, manualConfirmAllowed: true }),
      verifyAccountReauth: async (input: unknown) => { verifyCalls.push(input); return { ok: true } },
    }

    // 场景 A：登录失败（done, ok=false）
    const ctrlFail = createControllableSession()
    await startManagedTerminalLogin({
      account: { familyId: 'opencode', accountId: 'default', executorId: 'opencode', profileName: '主号', requiresReauth: true, reauthGeneration: 2 },
      command: 'opencode auth login',
      runtimeApi,
      startLogin: async () => ctrlFail.session,
      onVerified: () => {},
      onError: msg => { errors.push(msg) },
    })
    ctrlFail.emit({ kind: 'done', ok: false, reason: '登录失败' })
    await new Promise(r => setTimeout(r, 10))
    assert.equal(verifyCalls.length, 0, '登录失败绝不可触发核验解锁')
    assert.equal(errors.length, 1)

    // 场景 B：用户中途取消后即使迟到发射 done=true 也绝不可核验解锁
    const ctrlCancel = createControllableSession()
    const managed = await startManagedTerminalLogin({
      account: { familyId: 'opencode', accountId: 'default', executorId: 'opencode', profileName: '主号', requiresReauth: true, reauthGeneration: 2 },
      command: 'opencode auth login',
      runtimeApi,
      startLogin: async () => ctrlCancel.session,
      onVerified: () => {},
      onError: () => {},
    })
    await managed.cancel()
    assert.equal(ctrlCancel.cancelled(), true)
    ctrlCancel.emit({ kind: 'done', ok: true })
    await new Promise(r => setTimeout(r, 10))
    assert.equal(verifyCalls.length, 0, '用户取消后绝不可触发核验解锁')
  })

  it('带错误码的业务失败透出原始 reason，且仅在 manualConfirmAllowed=true 时触发人工续办入口', async () => {
    assert.equal(
      reauthErrorMessageOf({ ok: false, code: 'stale_auth_evidence', reason: '未观测到退出后重登跃迁' }),
      '未观测到退出后重登跃迁',
    )
    assert.equal(
      reauthErrorMessageOf({ ok: false, code: 'not_ready', message: 'Core 未就绪' }),
      'Core 未就绪',
    )

    const errors: string[] = []
    const manualPrompts: { readonly reauthSessionId: string; readonly reason: string }[] = []
    const ctrl = createControllableSession()

    await startManagedTerminalLogin({
      account: { familyId: 'opencode', accountId: 'default', executorId: 'opencode', profileName: '主号', requiresReauth: true, reauthGeneration: 2 },
      command: 'opencode auth login',
      runtimeApi: {
        beginAccountReauth: async () => ({
          ok: true, sessionId: 'reauth_manual_1', generation: 2,
          initialAuthState: 'signed_in' as const, manualConfirmAllowed: true,
        }),
        verifyAccountReauth: async () => ({ ok: false, code: 'stale_auth_evidence', reason: '未观测到退出后重新登录跃迁' }),
      },
      startLogin: async () => ctrl.session,
      onVerified: () => {},
      onError: msg => { errors.push(msg) },
      onManualConfirmAvailable: info => { manualPrompts.push({ reauthSessionId: info.reauthSessionId, reason: info.reason }) },
    })

    ctrl.emit({ kind: 'done', ok: true })
    await new Promise(r => setTimeout(r, 10))

    assert.deepEqual(errors, ['未观测到退出后重新登录跃迁'], '业务失败 reason 必须展示，绝不可被 isRejection 吞掉')
    assert.equal(manualPrompts.length, 1, 'manualConfirmAllowed=true 时必须暴露人工续办入口')
    assert.equal(manualPrompts[0]?.reauthSessionId, 'reauth_manual_1')

    // 显式人工续办提交：携带原 reauthSessionId 与 manualConfirm: true
    const manualCalls: unknown[] = []
    const ok = await confirmManualAccountReauth({
      account: { familyId: 'opencode', accountId: 'default', executorId: 'opencode', profileName: '主号', requiresReauth: true, reauthGeneration: 2 },
      reauthSessionId: manualPrompts[0]!.reauthSessionId,
      runtimeApi: {
        verifyAccountReauth: async input => { manualCalls.push(input); return { ok: true } },
      },
    })
    assert.equal(ok.ok, true)
    assert.deepEqual(manualCalls, [{
      familyId: 'opencode',
      accountId: 'default',
      generation: 2,
      reauthSessionId: 'reauth_manual_1',
      manualConfirm: true,
    }])
  })
})
