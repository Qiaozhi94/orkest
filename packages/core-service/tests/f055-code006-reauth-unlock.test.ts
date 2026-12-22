/**
 * F055-CODE-006 回归测试：
 * 全家族加回并重启后，双账号分别验证：
 * 1. 旧代次 / 早于本轮重登时间的迟到授权回执被拒（stale_auth_evidence）；
 * 2. 实际绑定戳不符的授权回执被拒（binding_mismatch）；
 * 3. 本轮有效授权经服务端实时核验后逐账号解锁（仅解锁目标账号，另一账号保持 requires_reauth）。
 */

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import type { ExecutorService, RuntimeInfo } from '@qiaozhi/orkest-contracts'
import { createCliLifecycleService } from '../src/cli-lifecycle-service.ts'
import { syncCliManifest } from '../src/cli-manifest.ts'
import type { CredentialCleanerPort } from '../src/cli-remove-flow.ts'
import { initCliManagement, runCodexLoginWithReauth } from '../src/cli-wiring.ts'
import { useCodexPath } from './support/codex-path.ts'
import { coreFixture } from './support/core.ts'

describe('F055-CODE-006：加回后重启双账号逐账号认证核验解锁', () => {
  it('重启后拒绝迟到授权与绑定不符，仅对通过本轮实时认证核验的目标账号逐个解锁', async () => {
    const f = await coreFixture()
    try {
      let currentTime = '2026-12-20T15:00:00.000Z'
      const now = () => currentTime
      const cleaner: CredentialCleanerPort = {
        async readBindingStamp(acc) { return `stamp:${acc.account_id}` },
        async revokeAndVerify() { return { outcome: 'verified_signed_out', reason: '已退出', checkedAt: now() } },
        async verifySignedOutOnly() { return { outcome: 'verified_signed_out', reason: '仍未登录', checkedAt: now() } },
      }

      const svc1 = createCliLifecycleService({
        store: f.store,
        now,
        runtimeId: 'local',
        initialFamilies: ['codex'],
        initialAccounts: [
          { familyId: 'codex', accountId: 'acc-1', executorId: 'codex-1', profileName: '账号1', bindingStamp: 'stamp:acc-1' },
          { familyId: 'codex', accountId: 'acc-2', executorId: 'codex-2', profileName: '账号2', bindingStamp: 'stamp:acc-2' },
        ],
        cleaner,
      })
      await svc1.bootstrap()

      // 1. 完整移除 codex
      const prev = await svc1.previewRemoveFamily({ familyId: 'codex' })
      assert.equal(prev.ok, true)
      const rm = await svc1.confirmRemoveFamily({
        opId: 'op-rm-codex',
        familyId: 'codex',
        expectedRevision: prev.preview!.expectedRevision,
        previewDigest: prev.preview!.previewDigest,
      })
      assert.equal(rm.ok, true)
      assert.equal(rm.family?.state, 'removed')

      // 2. 在 15:05:00 显式加回 codex（generation 升至 2）
      currentTime = '2026-12-20T15:05:00.000Z'
      const verified = await svc1.verifyPath({ runtimeId: 'local', familyId: 'codex', mode: 'manual', path: '/usr/bin/codex', profileName: '账号1' })
      const reattach = await svc1.attachFamily({
        opId: 'op-reattach-codex',
        runtimeId: 'local',
        familyId: 'codex',
        mode: 'manual',
        path: '/usr/bin/codex',
        fileIdentity: verified.fileIdentity,
        profileName: '账号1',
        verificationToken: verified.token!,
      })
      assert.equal(reattach.ok, true)
      assert.equal(reattach.family?.generation, 2)

      // 3. 模拟进程重启，装配实时认证核验探针
      let probeResponse: { readonly signedIn: boolean; readonly observedAt: string; readonly authIssuedAt?: string; readonly bindingStamp?: string; readonly evidenceRef?: string } = {
        signedIn: true,
        observedAt: '2026-12-20T15:04:00.000Z', // 早于 15:05:00 加回时刻（迟到旧授权！）
        bindingStamp: 'stamp:acc-1',
        evidenceRef: 'old-auth',
      }
      const svc2 = createCliLifecycleService({
        store: f.store,
        now,
        runtimeId: 'local',
        cleaner,
        verifyAccountAuth: async () => probeResponse,
      })
      const boot = await svc2.bootstrap()
      assert.equal(boot.status, 'ready')
      assert.equal(svc2.admission.checkSync('codex-1').allowed, false)
      assert.equal(svc2.admission.checkSync('codex-2').allowed, false)

      // 3a. 早于本轮加回时刻的迟到授权观测 → 拒绝
      const lateTime = await svc2.verifyAndUnlockAccountReauth({ familyId: 'codex', accountId: 'acc-1', generation: 2 })
      assert.equal(lateTime.ok, false)
      assert.equal(lateTime.code, 'stale_auth_evidence')
      assert.equal(svc2.admission.checkSync('codex-1').allowed, false)

      // 3b. 旧代次（generation: 1）→ 拒绝
      probeResponse = { signedIn: true, observedAt: '2026-12-20T15:06:00.000Z', bindingStamp: 'stamp:acc-1', evidenceRef: 'gen1-auth' }
      const staleGen = await svc2.verifyAndUnlockAccountReauth({ familyId: 'codex', accountId: 'acc-1', generation: 1 })
      assert.equal(staleGen.ok, false)
      assert.equal(staleGen.code, 'stale_auth_evidence')

      // 3c. 绑定戳不符 → 拒绝
      probeResponse = { signedIn: true, observedAt: '2026-12-20T15:06:00.000Z', bindingStamp: 'stamp:wrong', evidenceRef: 'wrong-bind' }
      const wrongBind = await svc2.verifyAndUnlockAccountReauth({ familyId: 'codex', accountId: 'acc-1', generation: 2 })
      assert.equal(wrongBind.ok, false)
      assert.equal(wrongBind.code, 'binding_mismatch')

      // 3d. 账号 1 提供本轮有效授权（含适配器新授权签发时间） → 仅账号 1 解锁，账号 2 仍保持拒派
      probeResponse = { signedIn: true, observedAt: '2026-12-20T15:06:00.000Z', authIssuedAt: '2026-12-20T15:05:45.000Z', bindingStamp: 'stamp:acc-1', evidenceRef: 'auth-g2-acc1' }
      const ok1 = await svc2.verifyAndUnlockAccountReauth({ familyId: 'codex', accountId: 'acc-1', generation: 2 })
      assert.equal(ok1.ok, true)
      assert.equal(svc2.admission.checkSync('codex-1').allowed, true, '账号 1 解锁后应可恢复派工')
      assert.equal(svc2.admission.checkSync('codex-2').allowed, false, '账号 2 未登录前必须继续拒派')
      assert.equal(svc2.admission.checkSync('codex-2').code, 'account_reauth_required')

      // 3e. 账号 2 提供本轮有效授权 → 账号 2 解锁
      probeResponse = { signedIn: true, observedAt: '2026-12-20T15:07:00.000Z', authIssuedAt: '2026-12-20T15:06:45.000Z', bindingStamp: 'stamp:acc-2', evidenceRef: 'auth-g2-acc2' }
      const ok2 = await svc2.verifyAndUnlockAccountReauth({ familyId: 'codex', accountId: 'acc-2', generation: 2 })
      assert.equal(ok2.ok, true)
      assert.equal(svc2.admission.checkSync('codex-2').allowed, true)
    } finally {
      await f.close()
    }
  })

  it('F055-CODE-006 R3：仅修改普通文件时间、保持同一授权修订或无受管目录仅重探均不得解锁，仅授权修订推进/新授权凭证解锁目标账号', async t => {
    const f = await coreFixture()
    const dir = mkdtempSync(join(tmpdir(), 'orkest-code006-r3-'))
    try {
      const codexPath = useCodexPath(t, f.root)
      const workDir = join(dir, 'codex-work')
      const { mkdirSync } = await import('node:fs')
      mkdirSync(workDir, { recursive: true })
      const reqIso = '2026-12-20T15:05:00.000Z'
      const reqMs = Date.parse(reqIso)
      const afterMs = reqMs + 30_000

      // 目录中只有普通配置文件 preferences.json
      const prefFile = join(workDir, 'preferences.json')
      writeFileSync(prefFile, '{"theme":"dark"}', 'utf8')
      utimesSync(prefFile, new Date(afterMs), new Date(afterMs))

      let curNow = '2026-12-20T15:00:00.000Z'
      let probeObservedAtMs = afterMs
      let workAuthRev = 7
      let homeAuthRev = 7

      const fakeExecutors = {
        list: async () => [
          { descriptor: { id: 'codex-work', displayName: '工作号' }, registration: 1 },
          { descriptor: { id: 'codex-home', displayName: '个人号' }, registration: 1 },
        ],
      } as unknown as ExecutorService
      const fakeRuntimes = {
        local: async (): Promise<RuntimeInfo> => ({
          runtimeId: 'local',
          hostname: 'test-host',
          kind: 'local',
          state: 'online',
          observedAt: probeObservedAtMs,
          adapters: [
            {
              executorId: 'codex-work',
              runtimeId: 'local',
              state: 'online',
              observedAt: probeObservedAtMs,
              codexAuthRevision: workAuthRev,
              auth: { mode: 'cli_login', state: 'signed_in', email: 'same@example.com' },
              effectiveConfig: [{ label: '私有目录', value: workDir }],
            } as unknown as RuntimeInfo['adapters'][number],
            {
              executorId: 'codex-home',
              runtimeId: 'local',
              state: 'online',
              observedAt: probeObservedAtMs,
              codexAuthRevision: homeAuthRev,
              auth: { mode: 'cli_login', state: 'signed_in', email: 'home@example.com' },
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
        displayNames: new Map([['codex-work', '工作号'], ['codex-home', '个人号']]),
      })
      try {
        // 模拟真实移除并加回（应自动捕获加回基线 reauth_baseline_auth_rev = 7）
        await f.store.put('cli_lifecycle', { family_id: 'codex', state: 'removed', generation: 1, revision: 2, updated_at: curNow })
        await syncCliManifest(f.store, () => curNow)
        curNow = reqIso
        const vp = await init.cliLifecycle.verifyPath({ runtimeId: 'local', familyId: 'codex', mode: 'auto', profileName: '工作号' })
        assert.equal(vp.ok, true, vp.reason)
        assert.equal(vp.resolvedPath, codexPath)
        const readd = await init.cliLifecycle.attachFamily({
          opId: 'op-readd-code006-r3',
          runtimeId: 'local',
          familyId: 'codex',
          mode: 'auto',
          ...(vp.resolvedPath === undefined ? {} : { path: vp.resolvedPath }),
          ...(vp.fileIdentity === undefined ? {} : { fileIdentity: vp.fileIdentity }),
          profileName: '工作号',
          verificationToken: vp.token!,
        })
        assert.equal(readd.ok, true, `readd 失败：${readd.code ?? ''} ${readd.reason ?? ''}`)
        assert.equal(f.store.get('cli_accounts', 'codex__work')?.reauth_baseline_auth_rev, 7, '加回必须落盘授权修订基线')

        curNow = '2026-12-20T15:05:30.000Z'

        // 1) 保持修订 7，仅修改普通文件 preferences.json 的 mtime 晚于重登要求 → 绝不可解锁！
        const prefSpoof = await init.cliLifecycle.verifyAndUnlockAccountReauth({ familyId: 'codex', accountId: 'work', generation: 2 })
        assert.equal(prefSpoof.ok, false, '仅普通配置文件时间变化且授权修订未推进绝不可解锁旧登录')
        assert.equal(prefSpoof.code, 'stale_auth_evidence')

        // 2) 无目录（codex-home）且没有推进授权修订、仅做新探测 → 绝不可解锁！
        const noDirProbeOnly = await init.cliLifecycle.verifyAndUnlockAccountReauth({ familyId: 'codex', accountId: 'home', generation: 2 })
        assert.equal(noDirProbeOnly.ok, false, '无受管目录且无新授权证据时，仅重新探测绝不可解锁')
        assert.equal(noDirProbeOnly.code, 'stale_auth_evidence')

        // 3) 模拟登录准备失败导致适配器进程内 codexAuthRevision 从 7 递增到 8：独立核验同一旧登录绝不可解锁！
        workAuthRev = 8
        const afterFailedLogin = await init.cliLifecycle.verifyAndUnlockAccountReauth({ familyId: 'codex', accountId: 'work', generation: 2 })
        assert.equal(afterFailedLogin.ok, false, '单独的进程内 codexAuthRevision 递增（如登录失败触发）绝不可解锁旧登录')
        assert.equal(afterFailedLogin.code, 'stale_auth_evidence')
        assert.equal(init.cliLifecycle.admission.checkSync('codex-work').allowed, false)

        // 4) 模拟适配器重启后进程内 codexAuthRevision 归零重计数（0 -> 1，小于持久化基线 7），但通过本轮受管登录（begin -> status complete）→ 必须正常解锁 work 且 home 仍拒派！
        workAuthRev = 1
        const loginExecutors = {
          ...fakeExecutors,
          codexLogin: async (req: { readonly kind: string; readonly attemptId?: string }) => {
            if (req.kind === 'begin') {
              return { kind: 'challenge' as const, attemptId: 'att-g2-fresh', verificationUrl: 'https://auth.openai.com/device', userCode: 'ABCD-1234', expiresAt: Date.now() + 60_000 }
            }
            if (req.kind === 'status' && req.attemptId === 'att-g2-fresh') return { kind: 'complete' as const }
            return { kind: 'failed' as const, reason: 'unknown' }
          },
        } as unknown as ExecutorService
        const challenge = await runCodexLoginWithReauth(init.cliLifecycle, loginExecutors, { executorId: 'codex-work', kind: 'begin' }, 'user-1')
        assert.equal(challenge.kind, 'challenge')
        const loginReply = await runCodexLoginWithReauth(init.cliLifecycle, loginExecutors, { executorId: 'codex-work', kind: 'status', attemptId: 'att-g2-fresh' }, 'user-1')
        assert.equal(loginReply.kind, 'complete')
        assert.equal(init.cliLifecycle.admission.checkSync('codex-work').allowed, true, '重启后真实成功登录回执应不受进程内修订归零影响而解锁目标账号')
        assert.equal(init.cliLifecycle.admission.checkSync('codex-home').allowed, false)
        assert.equal(init.cliLifecycle.admission.checkSync('codex-home').code, 'account_reauth_required')
      } finally {
        init.detach()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
      await f.close()
    }
  })

  it('F055-CODE-006 R5：旧代次已完成的 attemptId 重复查询 status 返回 complete 时，绝不可解除新一代重登限制', async t => {
    const f = await coreFixture()
    try {
      const codexPath = useCodexPath(t, f.root)
      let curNow = '2026-12-21T00:00:00.000Z'
      let probeSignedIn = true
      let attemptSeq = 0
      const completedAttempts = new Map<string, { readonly owner: string; readonly executorId: string }>()

      // 模拟真实 CodexPrivateLogin 行为：status 可多次重复返回同一已完成 attemptId 的 { kind: 'complete' }
      const fakeExecutors = {
        list: async () => [{ descriptor: { id: 'codex-work', displayName: '工作号' }, registration: 1 }],
        codexLogin: async (req: { readonly kind: string; readonly executorId: string; readonly attemptId?: string }, owner: string) => {
          if (req.kind === 'begin') {
            attemptSeq += 1
            const attemptId = `attempt-${attemptSeq}`
            completedAttempts.set(attemptId, { owner, executorId: req.executorId })
            return { kind: 'challenge' as const, attemptId, verificationUrl: 'https://auth.openai.com/device', userCode: 'CODE-0001', expiresAt: Date.now() + 60_000 }
          }
          if (req.kind === 'status' && req.attemptId !== undefined) {
            const rec = completedAttempts.get(req.attemptId)
            if (rec !== undefined && rec.owner === owner && rec.executorId === req.executorId) {
              return { kind: 'complete' as const }
            }
          }
          return { kind: 'failed' as const, reason: 'invalid attempt' }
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
              auth: { mode: 'cli_login', state: probeSignedIn ? 'signed_in' : 'signed_out', email: 'work@example.com' },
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
        // 1) 代次 1 完成一次受管设备登录并查到 complete
        const ch1 = await runCodexLoginWithReauth(init.cliLifecycle, fakeExecutors, { kind: 'begin', executorId: 'codex-work' }, 'peer-1')
        assert.equal(ch1.kind, 'challenge')
        const st1 = await runCodexLoginWithReauth(init.cliLifecycle, fakeExecutors, { kind: 'status', executorId: 'codex-work', attemptId: ch1.attemptId }, 'peer-1')
        assert.equal(st1.kind, 'complete')

        // 2) 移除并加回进入代次 2（模拟加回前外部已有登录，加回后为 account_reauth_required）
        await f.store.put('cli_lifecycle', { family_id: 'codex', state: 'removed', generation: 1, revision: 2, updated_at: curNow })
        await syncCliManifest(f.store, () => curNow)
        curNow = '2026-12-21T00:05:00.000Z'
        probeSignedIn = true
        const vp = await init.cliLifecycle.verifyPath({ runtimeId: 'local', familyId: 'codex', mode: 'auto', profileName: '工作号' })
        assert.equal(vp.ok, true, vp.reason)
        assert.equal(vp.resolvedPath, codexPath)
        const readd = await init.cliLifecycle.attachFamily({
          opId: 'op-readd-r5-gen2',
          runtimeId: 'local',
          familyId: 'codex',
          mode: 'auto',
          ...(vp.resolvedPath === undefined ? {} : { path: vp.resolvedPath }),
          ...(vp.fileIdentity === undefined ? {} : { fileIdentity: vp.fileIdentity }),
          profileName: '工作号',
          verificationToken: vp.token!,
        })
        assert.equal(readd.ok, true)
        assert.equal(readd.family?.generation, 2)
        assert.equal(init.cliLifecycle.admission.checkSync('codex-work').allowed, false)
        assert.equal(init.cliLifecycle.admission.checkSync('codex-work').code, 'account_reauth_required')

        // 3) 同一请求方仅重查旧 attemptId，未发起本轮登录 → 虽然设备登录返回 complete，但绝不可解锁代次 2！
        curNow = '2026-12-21T00:06:00.000Z'
        const replay = await runCodexLoginWithReauth(init.cliLifecycle, fakeExecutors, { kind: 'status', executorId: 'codex-work', attemptId: ch1.attemptId }, 'peer-1')
        assert.equal(replay.kind, 'complete')
        assert.equal(
          init.cliLifecycle.admission.checkSync('codex-work').allowed,
          false,
          '重查旧代次已完成的 attemptId 绝不可解除新代次重登限制',
        )
        assert.equal(init.cliLifecycle.admission.checkSync('codex-work').code, 'account_reauth_required')

        // 4) 在代次 2 发起全新受管登录（begin -> status complete）→ 允许解锁代次 2
        const ch2 = await runCodexLoginWithReauth(init.cliLifecycle, fakeExecutors, { kind: 'begin', executorId: 'codex-work' }, 'peer-1')
        assert.equal(ch2.kind, 'challenge')
        const st2 = await runCodexLoginWithReauth(init.cliLifecycle, fakeExecutors, { kind: 'status', executorId: 'codex-work', attemptId: ch2.attemptId }, 'peer-1')
        assert.equal(st2.kind, 'complete')
        assert.equal(init.cliLifecycle.admission.checkSync('codex-work').allowed, true, '本轮代次 2 发起并完成的新登录必须解锁')
      } finally {
        init.detach()
      }
    } finally {
      await f.close()
    }
  })

  it('F055-CODE-006 R5：无签发时间 CLI（如 OpenCode）通过受管重登会话证实 signed_out->signed_in 跃迁解锁，且旧残留登录与会话重放均拒绝', async () => {
    const f = await coreFixture()
    try {
      let curNow = '2026-12-21T00:10:00.000Z'
      // 模拟 OpenCode CLI 认证状态（无 authenticatedAt 签发时间）
      let opencodeSignedIn = true

      const fakeExecutors = {
        list: async () => [{ descriptor: { id: 'opencode', displayName: 'OpenCode' }, registration: 1 }],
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
              executorId: 'opencode',
              runtimeId: 'local',
              state: 'online',
              cliPath: process.execPath,
              observedAt: Date.parse(curNow),
              auth: { mode: 'cli_login', state: opencodeSignedIn ? 'signed_in' : 'signed_out' },
            } as unknown as RuntimeInfo['adapters'][number],
          ],
        }),
      }
      const fakeSubprocess = {
        spawn: () => ({
          stdout: {
            on(ev: string, fn: (chunk: Uint8Array) => void) {
              if (ev === 'data') queueMicrotask(() => fn(Buffer.from('opencode 2.2.5\n')))
            },
            once(ev: string, fn: () => void) {
              if (ev === 'end') queueMicrotask(fn)
            },
          },
          done: Promise.resolve({ exitCode: 0 }),
          terminate() {},
        }),
      }

      const init = await initCliManagement({
        store: f.store,
        executors: fakeExecutors,
        runtimes: fakeRuntimes,
        cliHost: { getSubprocess: () => fakeSubprocess as never },
        now: () => curNow,
        runtimeId: 'local',
        displayNames: new Map([['opencode', 'OpenCode']]),
      })
      try {
        // 移除并加回进入 generation 2
        await f.store.put('cli_lifecycle', { family_id: 'opencode', state: 'removed', generation: 1, revision: 2, updated_at: curNow })
        await syncCliManifest(f.store, () => curNow)
        curNow = '2026-12-21T00:11:00.000Z'
        const vp = await init.cliLifecycle.verifyPath({ runtimeId: 'local', familyId: 'opencode', mode: 'manual', path: process.execPath, profileName: '主号' })
        assert.equal(vp.ok, true)
        const readd = await init.cliLifecycle.attachFamily({
          opId: 'op-readd-opencode-r5',
          runtimeId: 'local',
          familyId: 'opencode',
          mode: 'manual',
          path: process.execPath,
          ...(vp.fileIdentity === undefined ? {} : { fileIdentity: vp.fileIdentity }),
          profileName: '主号',
          verificationToken: vp.token!,
        })
        assert.equal(readd.ok, true)
        assert.equal(init.cliLifecycle.admission.checkSync('opencode').allowed, false)

        // 1) 外部已有旧登录（一直 signed_in，无跃迁且无签发时间）：即使发起受管会话也不得自动解锁
        curNow = '2026-12-21T00:12:00.000Z'
        const sessExisting = await init.cliLifecycle.beginAccountReauth({ familyId: 'opencode', accountId: 'default' })
        assert.equal(sessExisting.ok, true)
        assert.equal(sessExisting.initialSignedIn, true)
        const autoBlocked = await init.cliLifecycle.verifyAndUnlockAccountReauth({
          familyId: 'opencode',
          accountId: 'default',
          generation: 2,
          reauthSessionId: sessExisting.sessionId!,
        })
        assert.equal(autoBlocked.ok, false, '始终已登录且无签发时间时自动重查必须继续拒返 stale_auth_evidence')
        assert.equal(autoBlocked.code, 'stale_auth_evidence')
        assert.equal(init.cliLifecycle.admission.checkSync('opencode').allowed, false)

        // 2) 正常终端登录路径：退出后（signed_out）发起受管重登会话 -> 终端完成登录变为 signed_in -> 带 sessionId 核验自动解锁
        opencodeSignedIn = false
        const sessFresh = await init.cliLifecycle.beginAccountReauth({ familyId: 'opencode', accountId: 'default' })
        assert.equal(sessFresh.ok, true)
        assert.equal(sessFresh.initialSignedIn, false)

        curNow = '2026-12-21T00:13:00.000Z'
        opencodeSignedIn = true
        const unlocked = await init.cliLifecycle.verifyAndUnlockAccountReauth({
          familyId: 'opencode',
          accountId: 'default',
          generation: 2,
          reauthSessionId: sessFresh.sessionId!,
        })
        assert.equal(unlocked.ok, true, '经受管重登会话证实从 signed_out 跃迁至 signed_in 必须成功解锁')
        assert.equal(init.cliLifecycle.admission.checkSync('opencode').allowed, true)

        // 3) 再次移除并加回进入 generation 3：重放已消费的旧 sessionId 必须被拒；新代次显式人工续办确认可解锁
        await f.store.put('cli_lifecycle', { family_id: 'opencode', state: 'removed', generation: 2, revision: 4, updated_at: curNow })
        await syncCliManifest(f.store, () => curNow)
        curNow = '2026-12-21T00:14:00.000Z'
        const vp3 = await init.cliLifecycle.verifyPath({ runtimeId: 'local', familyId: 'opencode', mode: 'manual', path: process.execPath, profileName: '主号' })
        assert.equal(vp3.ok, true)
        const readd3 = await init.cliLifecycle.attachFamily({
          opId: 'op-readd-opencode-r5-g3',
          runtimeId: 'local',
          familyId: 'opencode',
          mode: 'manual',
          path: process.execPath,
          ...(vp3.fileIdentity === undefined ? {} : { fileIdentity: vp3.fileIdentity }),
          profileName: '主号',
          verificationToken: vp3.token!,
        })
        assert.equal(readd3.ok, true)
        const replaySess = await init.cliLifecycle.verifyAndUnlockAccountReauth({
          familyId: 'opencode',
          accountId: 'default',
          generation: 3,
          reauthSessionId: sessFresh.sessionId!,
        })
        assert.equal(replaySess.ok, false, '已消费的旧代次 reauthSessionId 绝不可重用')
        assert.equal(replaySess.code, 'stale_auth_evidence')
        assert.equal(init.cliLifecycle.admission.checkSync('opencode').allowed, false)

        const sessG3 = await init.cliLifecycle.beginAccountReauth({ familyId: 'opencode', accountId: 'default' })
        assert.equal(sessG3.ok, true)
        const manualOk = await init.cliLifecycle.verifyAndUnlockAccountReauth({
          familyId: 'opencode',
          accountId: 'default',
          generation: 3,
          reauthSessionId: sessG3.sessionId!,
          manualConfirm: true,
        })
        assert.equal(manualOk.ok, true, '无签发时间 CLI 在本代次受管会话下经显式人工续办确认应可解锁')
        assert.equal(init.cliLifecycle.admission.checkSync('opencode').allowed, true)
      } finally {
        init.detach()
      }
    } finally {
      await f.close()
    }
  })

  it('F055-CODE-006 R6：发起重登时初次探测抛错、目标缺失或 unknown，探测恢复后同一旧登录绝不可自动解锁', async () => {
    const f = await coreFixture()
    try {
      let curNow = '2026-12-21T01:00:00.000Z'
      let probeMode: 'signed_in' | 'signed_out' | 'unknown' | 'throw' | 'missing' = 'signed_in'

      const fakeExecutors = {
        list: async () => [{ descriptor: { id: 'opencode', displayName: 'OpenCode' }, registration: 1 }],
      } as unknown as ExecutorService
      const fakeRuntimes = {
        local: async (): Promise<RuntimeInfo> => {
          if (probeMode === 'throw') throw new Error('transient probe failure')
          if (probeMode === 'missing') {
            return { runtimeId: 'local', hostname: 'test-host', kind: 'local', state: 'online', observedAt: Date.parse(curNow), adapters: [] }
          }
          return {
            runtimeId: 'local',
            hostname: 'test-host',
            kind: 'local',
            state: 'online',
            observedAt: Date.parse(curNow),
            adapters: [
              {
                executorId: 'opencode',
                runtimeId: 'local',
                state: 'online',
                cliPath: process.execPath,
                observedAt: Date.parse(curNow),
                auth: { mode: 'cli_login', state: probeMode },
              } as unknown as RuntimeInfo['adapters'][number],
            ],
          }
        },
      }
      const fakeSubprocess = {
        spawn: () => ({
          stdout: {
            on(ev: string, fn: (chunk: Uint8Array) => void) {
              if (ev === 'data') queueMicrotask(() => fn(Buffer.from('opencode 2.2.5\n')))
            },
            once(ev: string, fn: () => void) {
              if (ev === 'end') queueMicrotask(fn)
            },
          },
          done: Promise.resolve({ exitCode: 0 }),
          terminate() {},
        }),
      }

      const init = await initCliManagement({
        store: f.store,
        executors: fakeExecutors,
        runtimes: fakeRuntimes,
        cliHost: { getSubprocess: () => fakeSubprocess as never },
        now: () => curNow,
        runtimeId: 'local',
        displayNames: new Map([['opencode', 'OpenCode']]),
      })
      try {
        await f.store.put('cli_lifecycle', { family_id: 'opencode', state: 'removed', generation: 1, revision: 2, updated_at: curNow })
        await syncCliManifest(f.store, () => curNow)
        curNow = '2026-12-21T01:01:00.000Z'
        const vp = await init.cliLifecycle.verifyPath({ runtimeId: 'local', familyId: 'opencode', mode: 'manual', path: process.execPath, profileName: '主号' })
        const readd = await init.cliLifecycle.attachFamily({
          opId: 'op-readd-opencode-r6',
          runtimeId: 'local',
          familyId: 'opencode',
          mode: 'manual',
          path: process.execPath,
          ...(vp.fileIdentity === undefined ? {} : { fileIdentity: vp.fileIdentity }),
          profileName: '主号',
          verificationToken: vp.token!,
        })
        assert.equal(readd.ok, true)
        assert.equal(init.cliLifecycle.admission.checkSync('opencode').allowed, false)

        // 依次模拟初始探测抛错、目标缺失、auth.state === 'unknown'，随后探测恢复为同一旧登录 signed_in
        for (const badInitial of ['throw', 'missing', 'unknown'] as const) {
          probeMode = badInitial
          const started = await init.cliLifecycle.beginAccountReauth({ familyId: 'opencode', accountId: 'default' })
          assert.equal(started.ok, true)
          assert.equal(started.initialAuthState, 'unknown', `${badInitial} 时必须记录 initialAuthState=unknown，绝不可当成 signed_out`)

          curNow = '2026-12-21T01:02:00.000Z'
          probeMode = 'signed_in'
          const blocked = await init.cliLifecycle.verifyAndUnlockAccountReauth({
            familyId: 'opencode',
            accountId: 'default',
            generation: 2,
            reauthSessionId: started.sessionId!,
          })
          assert.equal(blocked.ok, false, `初始探测为 ${badInitial} 后恢复旧登录，绝不可自动解锁`)
          assert.equal(blocked.code, 'stale_auth_evidence')
          assert.equal(init.cliLifecycle.admission.checkSync('opencode').allowed, false)
        }

        // 对照：重新探测证实明确 signed_out -> 终端登录后变为 signed_in -> 正常解锁
        probeMode = 'signed_out'
        const clearStart = await init.cliLifecycle.beginAccountReauth({ familyId: 'opencode', accountId: 'default' })
        assert.equal(clearStart.ok, true)
        assert.equal(clearStart.initialAuthState, 'signed_out')

        curNow = '2026-12-21T01:03:00.000Z'
        probeMode = 'signed_in'
        const ok = await init.cliLifecycle.verifyAndUnlockAccountReauth({
          familyId: 'opencode',
          accountId: 'default',
          generation: 2,
          reauthSessionId: clearStart.sessionId!,
        })
        assert.equal(ok.ok, true, '明确 signed_out -> signed_in 跃迁必须正常解锁')
        assert.equal(init.cliLifecycle.admission.checkSync('opencode').allowed, true)
      } finally {
        init.detach()
      }
    } finally {
      await f.close()
    }
  })
})
