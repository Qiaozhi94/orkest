/**
 * F055-CODE-020 回归测试：
 * 1. Codex 当前代次完成设备登录后，首次 status 核验遇认证探针短暂失败时，不得提前消费有效回执；
 * 2. 探针恢复后，同一请求方在同一代次再次查询 status（或重查核验），应可成功完成核验解锁并消费回执；
 * 3. 成功消费后进入下一代次（generation 3），再次重查同一 attemptId 仍必须拒绝，绝不跨代重放。
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { ExecutorService, RuntimeInfo, RuntimeService } from '@qiaozhi/orkest-contracts'
import type { CoreStore } from '@qiaozhi/orkest-core-storage'

import { createCliLifecycleService } from '../src/cli-lifecycle-service.ts'
import { syncCliManifest } from '../src/cli-manifest.ts'
import { initCliManagement, runCodexLoginWithReauth } from '../src/cli-wiring.ts'
import { useCodexPath } from './support/codex-path.ts'
import { coreFixture } from './support/core.ts'

describe('F055-CODE-020：Codex 有效登录回执核验成功落盘后才消费，短暂探测失败同代次可重试且绝不跨代重放', () => {
  it('当前代次登录成功后首次探测失败，探针恢复后同代次重查 status 解锁并消费，跨代重放仍拒绝', async t => {
    const f = await coreFixture()
    try {
      const codexPath = useCodexPath(t, f.root)
      let curNow = '2026-12-21T01:20:00.000Z'
      let failProbe = false
      let attemptSeq = 0
      const activeAttempts = new Map<string, { readonly owner: string; readonly executorId: string }>()

      const fakeExecutors = {
        list: async () => [{ descriptor: { id: 'codex-work', displayName: '工作号' }, registration: 1 }],
        codexLogin: async (req: { readonly kind: string; readonly executorId: string; readonly attemptId?: string }, owner: string) => {
          if (req.kind === 'begin') {
            attemptSeq += 1
            const attemptId = `att-r6-${attemptSeq}`
            activeAttempts.set(attemptId, { owner, executorId: req.executorId })
            return { kind: 'challenge' as const, attemptId, verificationUrl: 'https://auth.openai.com/device', userCode: 'CODE-2020', expiresAt: Date.now() + 60_000 }
          }
          if (req.kind === 'status' && req.attemptId !== undefined && activeAttempts.has(req.attemptId)) {
            return { kind: 'complete' as const }
          }
          return { kind: 'failed' as const, reason: 'invalid attempt' }
        },
      } as unknown as ExecutorService

      const fakeRuntimes = {
        local: async (): Promise<RuntimeInfo> => {
          if (failProbe) throw new Error('transient auth probe timeout')
          return {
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
          }
        },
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
        // 移除并加回进入代次 2
        await f.store.put('cli_lifecycle', { family_id: 'codex', state: 'removed', generation: 1, revision: 2, updated_at: curNow })
        await syncCliManifest(f.store, () => curNow)
        curNow = '2026-12-21T01:21:00.000Z'
        const vp = await init.cliLifecycle.verifyPath({ runtimeId: 'local', familyId: 'codex', mode: 'auto', profileName: '工作号' })
        assert.equal(vp.ok, true, vp.reason)
        assert.equal(vp.resolvedPath, codexPath)
        const readd = await init.cliLifecycle.attachFamily({
          opId: 'op-readd-code020-g2',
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

        // 发起代次 2 的新设备登录
        curNow = '2026-12-21T01:22:00.000Z'
        const ch = await runCodexLoginWithReauth(init.cliLifecycle, fakeExecutors, { kind: 'begin', executorId: 'codex-work' }, 'peer-1')
        assert.equal(ch.kind, 'challenge')

        // 首次查询 status 返回 complete，但认证探针短暂失败：此时仍拒派，但不得提前消费有效回执！
        failProbe = true
        const st1 = await runCodexLoginWithReauth(init.cliLifecycle, fakeExecutors, { kind: 'status', executorId: 'codex-work', attemptId: ch.attemptId }, 'peer-1')
        assert.equal(st1.kind, 'complete')
        assert.equal(init.cliLifecycle.admission.checkSync('codex-work').allowed, false, '探针失败时仍应保持拒派')

        // 探针恢复后，同一请求方在同一代次再次查询 status：必须重用未消费的本代次有效回执成功解锁！
        failProbe = false
        curNow = '2026-12-21T01:23:00.000Z'
        const st2 = await runCodexLoginWithReauth(init.cliLifecycle, fakeExecutors, { kind: 'status', executorId: 'codex-work', attemptId: ch.attemptId }, 'peer-1')
        assert.equal(st2.kind, 'complete')
        assert.equal(
          init.cliLifecycle.admission.checkSync('codex-work').allowed,
          true,
          '短暂探针失败恢复后，同一代次重查 status 必须能够重试核验并解锁派工',
        )

        // 再次移除并加回进入代次 3：已成功消费的旧代次 attemptId 绝不可跨代重放！
        await f.store.put('cli_lifecycle', { family_id: 'codex', state: 'removed', generation: 2, revision: 4, updated_at: curNow })
        await syncCliManifest(f.store, () => curNow)
        curNow = '2026-12-21T01:24:00.000Z'
        const vp3 = await init.cliLifecycle.verifyPath({ runtimeId: 'local', familyId: 'codex', mode: 'auto', profileName: '工作号' })
        assert.equal(vp3.ok, true, vp3.reason)
        assert.equal(vp3.resolvedPath, codexPath)
        const readd3 = await init.cliLifecycle.attachFamily({
          opId: 'op-readd-code020-g3',
          runtimeId: 'local',
          familyId: 'codex',
          mode: 'auto',
          ...(vp3.resolvedPath === undefined ? {} : { path: vp3.resolvedPath }),
          ...(vp3.fileIdentity === undefined ? {} : { fileIdentity: vp3.fileIdentity }),
          profileName: '工作号',
          verificationToken: vp3.token!,
        })
        assert.equal(readd3.ok, true)
        assert.equal(init.cliLifecycle.admission.checkSync('codex-work').allowed, false)

        const replay = await runCodexLoginWithReauth(init.cliLifecycle, fakeExecutors, { kind: 'status', executorId: 'codex-work', attemptId: ch.attemptId }, 'peer-1')
        assert.equal(replay.kind, 'complete')
        assert.equal(init.cliLifecycle.admission.checkSync('codex-work').allowed, false, '成功消费后的旧代次 attemptId 绝不可跨代重放')

        // 在代次 3 再次测试：首次 status 探测失败后，探针恢复时直接调用独立核验 verifyAndUnlockAccountReauth 也应能完成重试解锁并消费
        curNow = '2026-12-21T01:25:00.000Z'
        const ch3 = await runCodexLoginWithReauth(init.cliLifecycle, fakeExecutors, { kind: 'begin', executorId: 'codex-work' }, 'peer-1')
        assert.equal(ch3.kind, 'challenge')
        failProbe = true
        const st3a = await runCodexLoginWithReauth(init.cliLifecycle, fakeExecutors, { kind: 'status', executorId: 'codex-work', attemptId: ch3.attemptId }, 'peer-1')
        assert.equal(st3a.kind, 'complete')
        assert.equal(init.cliLifecycle.admission.checkSync('codex-work').allowed, false)

        failProbe = false
        curNow = '2026-12-21T01:26:00.000Z'
        const retryVerify = await init.cliLifecycle.verifyAndUnlockAccountReauth({ familyId: 'codex', accountId: 'work', generation: 3 })
        assert.equal(retryVerify.ok, true, '探针恢复后直接重试同代次独立核验也应凭借未消费的本代次回执解锁并消费')
        assert.equal(init.cliLifecycle.admission.checkSync('codex-work').allowed, true)
      } finally {
        init.detach()
      }
    } finally {
      await f.close()
    }
  })

  it('F055-CODE-020 R7：原终端会话可重试，解锁过程中仍拒派且并发清单同步不会回写旧限制', async () => {
    const f = await coreFixture()
    try {
      const seed = { familyId: 'opencode', accountId: 'default', executorId: 'opencode', profileName: '默认' }
      let notifyPending!: () => void
      let resume!: () => void
      const pending = new Promise<void>(resolve => { notifyPending = resolve })
      const resumed = new Promise<void>(resolve => { resume = resolve })
      let writes = 0
      const store: CoreStore = {
        ...f.store,
        async put(name, record) {
          if (name === 'cli_accounts' && ++writes === 1) throw new Error('首次保存失败')
          if (name === 'cli_accounts' && writes === 2) {
            notifyPending()
            await resumed
          }
          await f.store.put(name, record)
        },
      }
      await createCliLifecycleService({ store: f.store, now: f.now, runtimeId: 'local', initialAccounts: [seed] }).bootstrap()
      const row = f.store.get('cli_accounts', 'opencode__default')!
      await f.store.put('cli_accounts', { ...row, requires_reauth: true, reauth_generation: 1, reauth_required_at: f.now() })
      await syncCliManifest(f.store, f.now)
      const cli = createCliLifecycleService({
        store, now: f.now, runtimeId: 'local',
        verifyAccountAuth: async () => ({ signedIn: true, observedAt: f.now() }),
      })
      await cli.bootstrap()
      const begin = await cli.beginAccountReauth(seed)
      assert.ok(begin.sessionId)
      const input = { ...seed, generation: 1, manualConfirm: true, reauthSessionId: begin.sessionId }
      assert.equal((await cli.verifyAndUnlockAccountReauth(input)).code, 'reauth_persist_failed')
      const retry = cli.verifyAndUnlockAccountReauth(input)
      await pending
      assert.equal(cli.admission.checkSync(seed.executorId).code, 'account_reauth_required')
      const concurrent = syncCliManifest(store, f.now)
      resume()
      assert.equal((await retry).ok, true)
      assert.deepEqual((await concurrent).reauth_accounts, [])
      assert.equal((await cli.bootstrap()).status, 'ready')
      assert.equal(cli.admission.checkSync(seed.executorId).allowed, true)
    } finally { await f.close() }
  })

  for (const failTable of ['cli_accounts', 'cli_manifest'] as const) {
    it(`F055-CODE-020 R7：${failTable} 写入失败时保持拒派，存储恢复后原回执可重试且重启一致`, async () => {
      const f = await coreFixture()
      let failOnce = true
      try {
        const seed = { familyId: 'codex', accountId: 'work', executorId: 'codex-work', profileName: '工作号' }
        const bootstrap = createCliLifecycleService({ store: f.store, now: f.now, runtimeId: 'local', initialAccounts: [seed] })
        await bootstrap.bootstrap()
        const row = f.store.get('cli_accounts', 'codex__work')!
        await f.store.put('cli_accounts', { ...row, requires_reauth: true, reauth_generation: 1, reauth_required_at: f.now() })
        await syncCliManifest(f.store, f.now)

        const store: CoreStore = {
          ...f.store,
          async put(name, record) {
            if (name === failTable && failOnce) {
              failOnce = false
              throw new Error('测试注入一次写入失败')
            }
            return f.store.put(name, record)
          },
        }
        const executors = {
          list: async () => [{ descriptor: { id: seed.executorId } }],
          codexLogin: async (req: { kind: string }) => req.kind === 'begin'
            ? { kind: 'challenge', attemptId: 'retry-write', verificationUrl: 'https://example.invalid', userCode: 'TEST', expiresAt: Date.now() + 60_000 }
            : { kind: 'complete' },
        } as unknown as ExecutorService
        const runtimes = {
          local: async () => ({
            observedAt: Date.parse(f.now()),
            adapters: [{ executorId: seed.executorId, auth: { state: 'signed_in', mode: 'cli_login' } }],
          }),
        } as unknown as RuntimeService
        const init = await initCliManagement({ store, now: f.now, executors, runtimes, displayNames: new Map() })
        try {
          const cli = init.cliLifecycle
          await runCodexLoginWithReauth(cli, executors, { kind: 'begin', executorId: seed.executorId }, 'owner')
          const status = { kind: 'status' as const, executorId: seed.executorId, attemptId: 'retry-write' }
          await runCodexLoginWithReauth(cli, executors, status, 'owner')
          assert.equal(failOnce, false)
          assert.equal(cli.admission.checkSync(seed.executorId).code, 'account_reauth_required')
          assert.equal(store.get('cli_accounts', row.record_id)?.requires_reauth, true)
          assert.equal(store.get('cli_manifest', 'default')?.reauth_accounts?.length, 1)
          assert.equal((await cli.bootstrap()).status, 'ready')
          await runCodexLoginWithReauth(cli, executors, status, 'owner')
          assert.equal(cli.admission.checkSync(seed.executorId).allowed, true)
          assert.deepEqual(store.get('cli_manifest', 'default')?.reauth_accounts, [])
          assert.equal((await cli.bootstrap()).status, 'ready')
        } finally { init.detach() }
      } finally { await f.close() }
    })
  }
})
