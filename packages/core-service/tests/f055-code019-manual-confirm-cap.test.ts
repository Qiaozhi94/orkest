/**
 * F055-CODE-019 回归测试：
 * 具备受管登录回执能力的 Codex 账号（私有账号及具备 codexLogin 能力的默认账号）在加回重登阶段，
 * 绝不允许通过 manualConfirm: true 绕过本轮设备登录回执直接解锁旧登录；
 * 仅在完成本轮受管设备登录后放行。
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { ExecutorService, RuntimeInfo, RuntimeService } from '@qiaozhi/orkest-contracts'

import { createCliLifecycleService } from '../src/cli-lifecycle-service.ts'
import { syncCliManifest } from '../src/cli-manifest.ts'
import { initCliManagement, runCodexLoginWithReauth } from '../src/cli-wiring.ts'
import { useCodexPath } from './support/codex-path.ts'
import { coreFixture } from './support/core.ts'

describe('F055-CODE-019：按适配器能力限制人工续办，Codex 旧登录不得靠人工确认解除重登限制', () => {
  it('Codex 加回后已有旧登录，即使具备完整写权限传 manualConfirm=true 也必须拒绝，仅本轮受管设备登录后放行', async t => {
    const f = await coreFixture()
    try {
      const codexPath = useCodexPath(t, f.root)
      let curNow = '2026-12-21T01:10:00.000Z'
      let seq = 0
      const attempts = new Map<string, { readonly owner: string; readonly executorId: string }>()

      const fakeExecutors = {
        list: async () => [{ descriptor: { id: 'codex-work', displayName: '工作号' }, registration: 1 }],
        codexLogin: async (req: { readonly kind: string; readonly executorId: string; readonly attemptId?: string }, owner: string) => {
          if (req.kind === 'begin') {
            seq += 1
            const attemptId = `codex-att-${seq}`
            attempts.set(attemptId, { owner, executorId: req.executorId })
            return { kind: 'challenge' as const, attemptId, verificationUrl: 'https://auth.openai.com/device', userCode: 'CODE-1919', expiresAt: Date.now() + 60_000 }
          }
          if (req.kind === 'status' && req.attemptId !== undefined && attempts.has(req.attemptId)) {
            return { kind: 'complete' as const }
          }
          return { kind: 'failed' as const, reason: 'invalid' }
        },
      } as unknown as ExecutorService

      const fakeRuntimes = {
        local: async (): Promise<RuntimeInfo> => ({
          runtimeId: 'local',
          hostname: 'test-host',
          kind: 'local',
          state: 'online',
          observedAt: Date.parse(curNow),
          adapters: [
            {
              executorId: 'codex-work',
              runtimeId: 'local',
              state: 'online',
              observedAt: Date.parse(curNow),
              auth: { mode: 'cli_login', state: 'signed_in', email: 'work@example.com' },
            } as unknown as RuntimeInfo['adapters'][number],
          ],
        }),
      }

      const init = await initCliManagement({
        store: f.store,
        executors: fakeExecutors,
        runtimes: fakeRuntimes,
        now: () => curNow,
        runtimeId: 'local',
        displayNames: new Map([['codex-work', '工作号']]),
      })
      try {
        // 模拟移除并加回进入代次 2（外部已有旧登录）
        await f.store.put('cli_lifecycle', { family_id: 'codex', state: 'removed', generation: 1, revision: 2, updated_at: curNow })
        await syncCliManifest(f.store, () => curNow)
        curNow = '2026-12-21T01:11:00.000Z'
        const vp = await init.cliLifecycle.verifyPath({ runtimeId: 'local', familyId: 'codex', mode: 'auto', profileName: '工作号' })
        assert.equal(vp.ok, true, vp.reason)
        assert.equal(vp.resolvedPath, codexPath)
        const readd = await init.cliLifecycle.attachFamily({
          opId: 'op-readd-code019',
          runtimeId: 'local',
          familyId: 'codex',
          mode: 'auto',
          ...(vp.resolvedPath === undefined ? {} : { path: vp.resolvedPath }),
          ...(vp.fileIdentity === undefined ? {} : { fileIdentity: vp.fileIdentity }),
          profileName: '工作号',
          verificationToken: vp.token!,
        })
        assert.equal(readd.ok, true)
        assert.equal(init.cliLifecycle.admission.checkSync('codex-work').allowed, false)

        // 发起重登会话并尝试传 manualConfirm: true 绕过设备登录回执 → 必须拒绝！
        curNow = '2026-12-21T01:12:00.000Z'
        const sess = await init.cliLifecycle.beginAccountReauth({ familyId: 'codex', accountId: 'work' })
        assert.equal(sess.ok, true)
        assert.equal(sess.manualConfirmAllowed, false, '支持受管设备登录回执的 Codex 账号绝不可暴露人工续办允许标记')

        const manualDenied = await init.cliLifecycle.verifyAndUnlockAccountReauth({
          familyId: 'codex',
          accountId: 'work',
          generation: 2,
          reauthSessionId: sess.sessionId!,
          manualConfirm: true,
          accessMode: 'full',
        })
        assert.equal(manualDenied.ok, false, 'Codex 设备登录账号绝不可靠人工确认解除重登限制')
        assert.equal(manualDenied.code, 'manual_confirm_not_allowed')
        assert.equal(init.cliLifecycle.admission.checkSync('codex-work').allowed, false)

        // 只有完成本轮真实受管设备登录回执才放行
        const ch = await runCodexLoginWithReauth(init.cliLifecycle, fakeExecutors, { kind: 'begin', executorId: 'codex-work' }, 'peer-1')
        assert.equal(ch.kind, 'challenge')
        const st = await runCodexLoginWithReauth(init.cliLifecycle, fakeExecutors, { kind: 'status', executorId: 'codex-work', attemptId: ch.attemptId }, 'peer-1')
        assert.equal(st.kind, 'complete')
        assert.equal(init.cliLifecycle.admission.checkSync('codex-work').allowed, true, '完成本轮受管设备登录后必须放行')
      } finally {
        init.detach()
      }
    } finally {
      await f.close()
    }
  })

  it('F055-CODE-019 R7：公共门面有 codexLogin 时仍按默认账号实际能力选择续办方式', async () => {
    const f = await coreFixture()
    try {
      const bootstrap = createCliLifecycleService({
        store: f.store, now: f.now, runtimeId: 'local',
        initialAccounts: [{ familyId: 'codex', accountId: 'default', executorId: 'codex', profileName: '主号' }],
      })
      await bootstrap.bootstrap()
      const row = f.store.get('cli_accounts', 'codex__default')!
      await f.store.put('cli_accounts', { ...row, requires_reauth: true, reauth_generation: 1, reauth_required_at: f.now() })
      await syncCliManifest(f.store, f.now)

      let managed = false
      const executors = {
        list: async () => [{ descriptor: { id: 'codex' } }],
        codexLogin: async () => ({ kind: 'failed', reason: '默认适配器不提供设备登录' }),
        supportsManagedAuthReceipt: (id: string) => id === 'codex' && managed,
      } as unknown as ExecutorService
      const runtimes = {
        local: async () => ({
          observedAt: Date.parse(f.now()),
          adapters: [{ executorId: 'codex', auth: { state: 'signed_in', mode: 'cli_login' } }],
        }),
      } as unknown as RuntimeService
      const init = await initCliManagement({ store: f.store, now: f.now, executors, runtimes, displayNames: new Map() })
      try {
        const cli = init.cliLifecycle
        const target = { familyId: 'codex', accountId: 'default', generation: 1 }
        const begin = await cli.beginAccountReauth(target)
        assert.equal(begin.manualConfirmAllowed, true)
        const check = { ...target, reauthSessionId: begin.sessionId! }
        assert.equal((await cli.verifyAndUnlockAccountReauth(check)).code, 'stale_auth_evidence')
        managed = true
        assert.equal((await cli.verifyAndUnlockAccountReauth({ ...check, manualConfirm: true })).code, 'manual_confirm_not_allowed')
        managed = false
        assert.equal((await cli.verifyAndUnlockAccountReauth({ ...check, manualConfirm: true })).ok, true)
        assert.equal(cli.admission.checkSync('codex').allowed, true)
      } finally { init.detach() }
    } finally { await f.close() }
  })
})
