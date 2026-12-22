/**
 * F055-CODE-009 回归测试：
 * 1. 预览后新增在途执行/占位，旧预览摘要确认必须返回 scope_changed；
 * 2. 清理第二个账号期间第一个账号重新登录（或换绑），完成前最终复检必须拦截，绝不可标 removed；
 * 3. cleaning_credentials 出现 target_changed 后，权限矩阵开放重新预览与重确认，并能以新范围完成移除。
 */

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { createCliCredentialCleaner } from '../src/cli-credential-cleaner.ts'
import { createCliLifecycleService } from '../src/cli-lifecycle-service.ts'
import type { CredentialCleanerPort } from '../src/cli-remove-flow.ts'
import { coreFixture } from './support/core.ts'

describe('F055-CODE-009：移除确认范围、完成前最终复检与换绑重确认', () => {
  it('预览时零在途、确认前新增在途占位，旧预览确认必须返回 scope_changed', async () => {
    const f = await coreFixture()
    try {
      const now = () => '2026-12-20T11:00:00.000Z'
      const svc = createCliLifecycleService({
        store: f.store,
        now,
        runtimeId: 'local',
        initialFamilies: ['opencode'],
        initialAccounts: [{ familyId: 'opencode', accountId: 'default', executorId: 'opencode', profileName: '主号', bindingStamp: 's1' }],
      })
      await svc.bootstrap()

      const prev = await svc.previewRemoveFamily({ familyId: 'opencode' })
      assert.equal(prev.ok, true)
      assert.equal(prev.preview?.blockers.length, 0)

      // 预览之后新增一条在途占位
      const acquired = await svc.admission.acquire({ executorId: 'opencode', familyId: 'opencode', kind: 'dispatch', executionId: 'exec-new' })
      assert.equal(acquired.ok, true)

      const confirmed = await svc.confirmRemoveFamily({
        opId: 'op-rm-stale-blockers',
        familyId: 'opencode',
        expectedRevision: prev.preview!.expectedRevision,
        previewDigest: prev.preview!.previewDigest,
      })
      assert.equal(confirmed.ok, false, '在途集合变化后旧确认绝不可被接收')
      assert.equal(confirmed.code, 'scope_changed')
      assert.equal(f.store.get('cli_lifecycle', 'opencode')?.state, 'attached')

      if (acquired.ok) acquired.lease.release()
    } finally {
      await f.close()
    }
  })

  it('清理第二个账号期间第一个账号重新登录，最终复检必须拦截且拒绝标 removed', async () => {
    const f = await coreFixture()
    try {
      const now = () => '2026-12-20T11:00:00.000Z'
      const signedInState = new Map<string, boolean>([['acc-1', true], ['acc-2', true]])
      let revokeCount = 0
      const cleaner: CredentialCleanerPort = {
        async readBindingStamp(acc) { return `stamp:${acc.account_id}` },
        async revokeAndVerify(acc) {
          revokeCount += 1
          signedInState.set(acc.account_id, false)
          // 模拟在清理第二个账号期间，第一个账号又被重新登录！
          if (acc.account_id === 'acc-2') {
            signedInState.set('acc-1', true)
          }
          return { outcome: 'verified_signed_out', reason: '已退出', checkedAt: now() }
        },
        async verifySignedOutOnly(acc) {
          return signedInState.get(acc.account_id)
            ? { outcome: 'signed_in', reason: '最终复检发现账号已重新登录', checkedAt: now() }
            : { outcome: 'verified_signed_out', reason: '仍处于未登录态', checkedAt: now() }
        },
      }

      const svc = createCliLifecycleService({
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
      await svc.bootstrap()

      const prev = await svc.previewRemoveFamily({ familyId: 'codex' })
      assert.equal(prev.ok, true)

      const res = await svc.confirmRemoveFamily({
        opId: 'op-rm-relogin-race',
        familyId: 'codex',
        expectedRevision: prev.preview!.expectedRevision,
        previewDigest: prev.preview!.previewDigest,
      })
      assert.equal(res.ok, false, '账号1在清理期间重新登录后绝不可标 removed')
      assert.equal(res.code, 'target_changed', '最终复检发现重新登录应判定为范围变化并使旧确认失效')
      assert.equal(f.store.get('cli_lifecycle', 'codex')?.state, 'cleaning_credentials')
      const acc1Result = res.cleanupResults?.find(r => r.accountId === 'acc-1')
      assert.equal(acc1Result?.outcome, 'target_changed')

      // F055-CODE-009 R2：原确认失效后应开放重新预览并禁用直接重试，点击重试必须被拒且撤销计数不得增加
      const codexActions = svc.snapshot().families.find(x => x.familyId === 'codex')?.actions
      assert.equal(codexActions?.remove_family.allowed, true)
      assert.equal(codexActions?.retry_remove.allowed, false)
      const countBeforeRetry = revokeCount
      const retryBlocked = await svc.retryRemoveFamily({ familyId: 'codex' })
      assert.equal(retryBlocked.ok, false)
      assert.equal(retryBlocked.code, 'target_changed')
      assert.equal(revokeCount, countBeforeRetry, '旧确认已失效，点击重试绝不可再次执行撤销')
    } finally {
      await f.close()
    }
  })

  it('cleaning_credentials 遇到 target_changed 后开放重新预览与重确认并可完成移除', async () => {
    const f = await coreFixture()
    try {
      const now = () => '2026-12-20T11:00:00.000Z'
      let stamp = 'stamp-v1'
      const cleaner: CredentialCleanerPort = {
        async readBindingStamp() { return stamp },
        async revokeAndVerify() { return { outcome: 'verified_signed_out', reason: '已退出', checkedAt: now() } },
        async verifySignedOutOnly() { return { outcome: 'verified_signed_out', reason: '仍未登录', checkedAt: now() } },
      }

      const svc = createCliLifecycleService({
        store: f.store,
        now,
        runtimeId: 'local',
        initialFamilies: ['opencode'],
        initialAccounts: [{ familyId: 'opencode', accountId: 'default', executorId: 'opencode', profileName: '主号', bindingStamp: 'stamp-v1' }],
        cleaner,
      })
      await svc.bootstrap()

      // 先预览拿 v1，但在 revoke 执行阶段 stamp 变成 v2
      const prev1 = await svc.previewRemoveFamily({ familyId: 'opencode' })
      assert.equal(prev1.ok, true)
      // 模拟确认通过但进入清除循环前 stamp 发生变化：先确认进 draining，再变 stamp 再推进
      const leaseRes = await svc.admission.acquire({ executorId: 'opencode', familyId: 'opencode', kind: 'dispatch' })
      assert.equal(leaseRes.ok, true)
      const prevWithBlocker = await svc.previewRemoveFamily({ familyId: 'opencode' })
      const confirm1 = await svc.confirmRemoveFamily({
        opId: 'op-rm-change-1',
        familyId: 'opencode',
        expectedRevision: prevWithBlocker.preview!.expectedRevision,
        previewDigest: prevWithBlocker.preview!.previewDigest,
      })
      assert.equal(confirm1.ok, true)
      assert.equal(confirm1.family?.state, 'draining')

      // 释放阻塞并在进入清理前发生换绑
      if (leaseRes.ok) leaseRes.lease.release()
      stamp = 'stamp-v2'
      const adv = await svc.advanceRemoveFamily({ familyId: 'opencode' })
      assert.equal(adv.ok, false)
      assert.equal(adv.code, 'target_changed')
      assert.equal(f.store.get('cli_lifecycle', 'opencode')?.state, 'cleaning_credentials')

      // 关键断言：此时 snapshot 应开放 remove_family 以便重新预览并确认
      const snap = svc.snapshot()
      const fam = snap.families.find(x => x.familyId === 'opencode')
      assert.equal(fam?.actions.remove_family.allowed, true, '出现 target_changed 时必须开放重新预览确认')

      const prev2 = await svc.previewRemoveFamily({ familyId: 'opencode' })
      assert.equal(prev2.ok, true)
      const confirm2 = await svc.confirmRemoveFamily({
        opId: 'op-rm-change-2',
        familyId: 'opencode',
        expectedRevision: prev2.preview!.expectedRevision,
        previewDigest: prev2.preview!.previewDigest,
      })
      assert.equal(confirm2.ok, true)
      assert.equal(confirm2.family?.state, 'removed')
    } finally {
      await f.close()
    }
  })

  it('F055-CODE-009 R3：多账号首轮 home 已退出、work 未知，home 重新登录后重试绝不可再撤销 home 且原确认失效', async () => {
    const f = await coreFixture()
    const root = mkdtempSync(join(tmpdir(), 'orkest-code009-r3-'))
    try {
      const homeDir = join(root, 'codex-home')
      const workDir = join(root, 'codex-work')
      mkdirSync(homeDir, { recursive: true })
      mkdirSync(workDir, { recursive: true })

      const now = () => '2026-12-20T11:30:00.000Z'
      const loggedIn = new Map<string, boolean>([[homeDir, true], [workDir, true]])
      let workStatusUnknown = true
      const commands: { readonly cmd: string; readonly dir?: string }[] = []

      const cleaner = createCliCredentialCleaner({
        now,
        env: {},
        resolveBinaryPath: () => '/opt/fake/codex',
        runCommand: async spec => {
          const dir = spec.env?.['CODEX_HOME']
          const cmd = spec.argv.slice(1).join(' ')
          commands.push({ cmd, ...(dir === undefined ? {} : { dir }) })
          if (cmd === 'logout' && dir !== undefined) {
            loggedIn.set(dir, false)
            return { exitCode: 0, stdout: 'ok', stderr: '' }
          }
          if (cmd === 'login status' && dir !== undefined) {
            if (dir === workDir && workStatusUnknown) {
              return { exitCode: 1, stdout: 'ambiguous status', stderr: '' }
            }
            return { exitCode: 0, stdout: loggedIn.get(dir) ? 'logged in as user' : 'not logged in', stderr: '' }
          }
          return { exitCode: 0, stdout: '', stderr: '' }
        },
      })

      const svc = createCliLifecycleService({
        store: f.store,
        now,
        runtimeId: 'local',
        initialFamilies: ['codex'],
        initialAccounts: [
          { familyId: 'codex', accountId: 'home', executorId: 'codex-home', profileName: '个人号', bindingDir: homeDir },
          { familyId: 'codex', accountId: 'work', executorId: 'codex-work', profileName: '工作号', bindingDir: workDir },
        ],
        cleaner,
      })
      await svc.bootstrap()

      const prev = await svc.previewRemoveFamily({ familyId: 'codex' })
      assert.equal(prev.ok, true)

      // 首轮确认：home -> verified_signed_out，work -> unknown（家族停在 cleaning_credentials）
      const first = await svc.confirmRemoveFamily({
        opId: 'op-rm-multi-retry',
        familyId: 'codex',
        expectedRevision: prev.preview!.expectedRevision,
        previewDigest: prev.preview!.previewDigest,
      })
      assert.equal(first.ok, false)
      assert.equal(first.code, 'cleanup_incomplete')
      assert.equal(first.cleanupResults?.find(r => r.accountId === 'home')?.outcome, 'verified_signed_out')
      assert.equal(first.cleanupResults?.find(r => r.accountId === 'work')?.outcome, 'unknown')
      const homeLogoutsAfterFirst = commands.filter(c => c.cmd === 'logout' && c.dir === homeDir).length
      assert.equal(homeLogoutsAfterFirst, 1)

      // 模拟用户在重试前于原目录重新登录了 home，同时 work 恢复可正常退出
      loggedIn.set(homeDir, true)
      workStatusUnknown = false

      const retry = await svc.retryRemoveFamily({ familyId: 'codex' })
      assert.equal(retry.ok, false, '已完成账号重新登录后重试绝不可标 removed')
      assert.equal(retry.code, 'target_changed', '已退出账号重新登录必须使原确认失效并返回 target_changed')
      const homeLogoutsAfterRetry = commands.filter(c => c.cmd === 'logout' && c.dir === homeDir).length
      assert.equal(homeLogoutsAfterRetry, 1, '重试绝不可再次对已退出后重登的 home 执行 logout')
      assert.equal(loggedIn.get(homeDir), true, 'home 的新登录必须保持完好，不得被误登出')
      assert.equal(f.store.get('cli_lifecycle', 'codex')?.state, 'cleaning_credentials')
      const actions = svc.snapshot().families.find(x => x.familyId === 'codex')?.actions
      assert.equal(actions?.retry_remove.allowed, false)
      assert.equal(actions?.remove_family.allowed, true)
    } finally {
      rmSync(root, { recursive: true, force: true })
      await f.close()
    }
  })

  it('F055-CODE-009 R4：已退出账号 home 重登后若复查超时，绝不可再次登出 home，且保留完成历史使后续重试依然只读复查', async () => {
    const f = await coreFixture()
    const root = mkdtempSync(join(tmpdir(), 'orkest-code009-r4-'))
    try {
      const homeDir = join(root, 'codex-home')
      const workDir = join(root, 'codex-work')
      mkdirSync(homeDir, { recursive: true })
      mkdirSync(workDir, { recursive: true })

      const now = () => '2026-12-20T11:45:00.000Z'
      const loggedIn = new Map<string, boolean>([[homeDir, true], [workDir, true]])
      let workStatusUnknown = true
      let homeStatusTimeout = false
      const commands: { readonly cmd: string; readonly dir?: string }[] = []

      const cleaner = createCliCredentialCleaner({
        now,
        env: {},
        resolveBinaryPath: () => '/opt/fake/codex',
        runCommand: async spec => {
          const dir = spec.env?.['CODEX_HOME']
          const cmd = spec.argv.slice(1).join(' ')
          commands.push({ cmd, ...(dir === undefined ? {} : { dir }) })
          if (cmd === 'logout' && dir !== undefined) {
            loggedIn.set(dir, false)
            return { exitCode: 0, stdout: 'ok', stderr: '' }
          }
          if (cmd === 'login status' && dir !== undefined) {
            if (dir === homeDir && homeStatusTimeout) {
              return { exitCode: null, timedOut: true, stdout: '', stderr: 'timeout' }
            }
            if (dir === workDir && workStatusUnknown) {
              return { exitCode: 1, stdout: 'ambiguous status', stderr: '' }
            }
            return { exitCode: 0, stdout: loggedIn.get(dir) ? 'logged in as user' : 'not logged in', stderr: '' }
          }
          return { exitCode: 0, stdout: '', stderr: '' }
        },
      })

      const svc = createCliLifecycleService({
        store: f.store,
        now,
        runtimeId: 'local',
        initialFamilies: ['codex'],
        initialAccounts: [
          { familyId: 'codex', accountId: 'home', executorId: 'codex-home', profileName: '个人号', bindingDir: homeDir },
          { familyId: 'codex', accountId: 'work', executorId: 'codex-work', profileName: '工作号', bindingDir: workDir },
        ],
        cleaner,
      })
      await svc.bootstrap()

      const prev = await svc.previewRemoveFamily({ familyId: 'codex' })
      assert.equal(prev.ok, true)

      // 首轮：home -> verified_signed_out，work -> unknown
      const first = await svc.confirmRemoveFamily({
        opId: 'op-rm-r4-timeout',
        familyId: 'codex',
        expectedRevision: prev.preview!.expectedRevision,
        previewDigest: prev.preview!.previewDigest,
      })
      assert.equal(first.ok, false)
      assert.equal(first.code, 'cleanup_incomplete')
      assert.equal(commands.filter(c => c.cmd === 'logout' && c.dir === homeDir).length, 1)

      // home 在同目录重新登录，且紧接着的第一次只读复查超时；work 恢复可正常退出
      loggedIn.set(homeDir, true)
      workStatusUnknown = false
      homeStatusTimeout = true

      const retry1 = await svc.retryRemoveFamily({ familyId: 'codex' })
      assert.equal(retry1.ok, false, '已退出账号复查超时时绝不可标 removed')
      assert.equal(commands.filter(c => c.cmd === 'logout' && c.dir === homeDir).length, 1, '复查超时绝不可再次对 home 执行 logout')
      assert.equal(loggedIn.get(homeDir), true, 'home 的新登录必须保持完好')

      // 第二次重试（复查不再超时）：仍必须记住 home 曾完成退出，只做只读复查并检出重登 -> target_changed，绝不 logout home！
      homeStatusTimeout = false
      const retry2 = await svc.retryRemoveFamily({ familyId: 'codex' })
      assert.equal(retry2.ok, false)
      assert.equal(retry2.code, 'target_changed', '第二次重试仍必须只读复查 home 并发现新登录返回 target_changed')
      assert.equal(commands.filter(c => c.cmd === 'logout' && c.dir === homeDir).length, 1, '后续重试绝不可再次登出 home')
      assert.equal(loggedIn.get(homeDir), true)
    } finally {
      rmSync(root, { recursive: true, force: true })
      await f.close()
    }
  })

  it('F055-CODE-009 R5：首次退出成功、最终复检超时后必须保留已退出历史，同目录重登并重启后重试绝不可二次撤销', async () => {
    const f = await coreFixture()
    const root = mkdtempSync(join(tmpdir(), 'orkest-code009-r5-'))
    try {
      const homeDir = join(root, 'codex-home')
      const workDir = join(root, 'codex-work')
      mkdirSync(homeDir, { recursive: true })
      mkdirSync(workDir, { recursive: true })

      const now = () => '2026-12-21T00:25:00.000Z'
      const loggedIn = new Map<string, boolean>([[homeDir, true], [workDir, true]])
      let homeStatusCount = 0
      const commands: { readonly cmd: string; readonly dir?: string }[] = []

      const makeCleaner = () => createCliCredentialCleaner({
        now,
        env: {},
        resolveBinaryPath: () => '/opt/fake/codex',
        runCommand: async spec => {
          const dir = spec.env?.['CODEX_HOME']
          const cmd = spec.argv.slice(1).join(' ')
          commands.push({ cmd, ...(dir === undefined ? {} : { dir }) })
          if (cmd === 'logout' && dir !== undefined) {
            loggedIn.set(dir, false)
            return { exitCode: 0, stdout: 'ok', stderr: '' }
          }
          if (cmd === 'login status' && dir !== undefined) {
            if (dir === homeDir) {
              homeStatusCount += 1
              // 第 2 次 login status 对应标 removed 前的最终复检：注入超时
              if (homeStatusCount === 2) {
                return { exitCode: null, timedOut: true, stdout: '', stderr: 'final recheck timeout' }
              }
            }
            return { exitCode: 0, stdout: loggedIn.get(dir) ? 'logged in as user' : 'not logged in', stderr: '' }
          }
          return { exitCode: 0, stdout: '', stderr: '' }
        },
      })

      const svc = createCliLifecycleService({
        store: f.store,
        now,
        runtimeId: 'local',
        initialFamilies: ['codex'],
        initialAccounts: [
          { familyId: 'codex', accountId: 'home', executorId: 'codex-home', profileName: '个人号', bindingDir: homeDir },
          { familyId: 'codex', accountId: 'work', executorId: 'codex-work', profileName: '工作号', bindingDir: workDir },
        ],
        cleaner: makeCleaner(),
      })
      await svc.bootstrap()

      const prev = await svc.previewRemoveFamily({ familyId: 'codex' })
      assert.equal(prev.ok, true)

      // 首轮：home 与 work 均明确退出，但在最终复检时 home 超时
      const first = await svc.confirmRemoveFamily({
        opId: 'op-rm-r5-final-timeout',
        familyId: 'codex',
        expectedRevision: prev.preview!.expectedRevision,
        previewDigest: prev.preview!.previewDigest,
      })
      assert.equal(first.ok, false)
      assert.equal(first.code, 'cleanup_incomplete')
      assert.equal(commands.filter(c => c.cmd === 'logout' && c.dir === homeDir).length, 1)

      const persistedHome = f.store.get('cli_operations', 'op-rm-r5-final-timeout')?.cleanup_results?.find(r => r.account_id === 'home')
      assert.equal(persistedHome?.ever_verified_signed_out, true, '最终复检超时落盘必须保留 ever_verified_signed_out: true')

      // 用户在原目录重新登录 home，并模拟重启后重试
      loggedIn.set(homeDir, true)
      const f2 = await f.reopen()
      try {
        const svc2 = createCliLifecycleService({ store: f2.store, now, runtimeId: 'local', cleaner: makeCleaner() })
        await svc2.bootstrap()

        const retry = await svc2.retryRemoveFamily({ familyId: 'codex' })
        assert.equal(retry.ok, false, '重登后重试绝不可标 removed')
        assert.equal(retry.code, 'target_changed', '保留退出历史后重启重试必须只读复查并检出重登返 target_changed')
        assert.equal(commands.filter(c => c.cmd === 'logout' && c.dir === homeDir).length, 1, '重试绝不可再次对 home 调用 logout')
        assert.equal(loggedIn.get(homeDir), true, 'home 新登录必须保持完好')
      } finally {
        await f2.close()
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
      await f.close()
    }
  })
})
