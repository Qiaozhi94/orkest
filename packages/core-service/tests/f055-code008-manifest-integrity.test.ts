/**
 * F055-CODE-008 回归测试：删除已停用家族记录或待重登账号记录后，重启与清单恢复均不得抹除受管限制，准入必须继续拒绝派工。
 */

import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import type { ExecutorService, RuntimeInfo, RuntimeService } from '@qiaozhi/orkest-contracts'
import { createCliLifecycleService } from '../src/logic.ts'
import { initCliManagement } from '../src/cli-wiring.ts'
import { coreFixture } from './support/core.ts'

test('F055-CODE-008：删除停用家族记录后重启检测损坏，清单恢复不得抹除停用限制，恢复后仍拒绝派工', async () => {
  const f = await coreFixture()
  try {
    const svc = createCliLifecycleService({
      store: f.store,
      now: f.now,
      runtimeId: 'local',
      initialFamilies: ['codex', 'agy'],
      initialAccounts: [
        { familyId: 'codex', accountId: 'default', executorId: 'codex', profileName: '主号' },
        { familyId: 'agy', accountId: 'default', executorId: 'agy', profileName: '主号' },
      ],
    })
    assert.equal((await svc.bootstrap()).status, 'ready')
    assert.equal((await svc.toggleFamily({ familyId: 'codex', enabled: false })).ok, true)
    assert.equal(svc.admission.checkSync('codex').allowed, false)

    // 模拟底层存储丢失已停用家族 codex 的行文件
    rmSync(join(f.root, 'orkest_core', 'cli_lifecycle', 'codex.json'), { force: true })

    const f2 = await f.reopen()
    try {
      const svc2 = createCliLifecycleService({ store: f2.store, now: f2.now, runtimeId: 'local' })
      const boot = await svc2.bootstrap()
      assert.equal(boot.status, 'corrupted', '停用家族记录丢失必须触发清单损坏冻结')
      assert.equal(svc2.admission.checkSync('codex').allowed, false)

      // 执行清单恢复后，codex 的停用限制不得被抹除，必须继续拒绝派工
      const rec = await svc2.recoverManifest()
      assert.equal(rec.status, 'ready')
      const checkAfter = svc2.admission.checkSync('codex')
      assert.equal(checkAfter.allowed, false, '清单恢复后缺失的停用家族必须保持 fail-closed 拒派，不得按未受管放行')
      assert.equal(f2.store.get('cli_lifecycle', 'codex')?.state, 'disabled')
    } finally {
      await f2.close()
    }
  } finally {
    await f.close()
  }
})

test('F055-CODE-008：删除待重登账号记录后重启检测损坏，清单恢复后仍保持待重登拒派', async () => {
  const f = await coreFixture()
  try {
    const svc = createCliLifecycleService({
      store: f.store,
      now: f.now,
      runtimeId: 'local',
      initialFamilies: ['codex'],
      initialAccounts: [{ familyId: 'codex', accountId: 'work', executorId: 'codex-work', profileName: '工作号' }],
      cleaner: { revokeAndVerify: async () => ({ outcome: 'verified_signed_out', reason: 'ok', checkedAt: f.now() }) },
    })
    assert.equal((await svc.bootstrap()).status, 'ready')
    const prev = await svc.previewRemoveFamily({ familyId: 'codex' })
    assert.equal(prev.ok, true)
    assert.equal((await svc.confirmRemoveFamily({ opId: 'rm1', familyId: 'codex', expectedRevision: prev.preview!.expectedRevision, previewDigest: prev.preview!.previewDigest })).ok, true)
    const vp = await svc.verifyPath({ runtimeId: 'local', familyId: 'codex', mode: 'manual', path: '/bin/codex', profileName: '工作号' })
    assert.equal(vp.ok, true)
    assert.equal((await svc.attachFamily({ opId: 'att2', runtimeId: 'local', familyId: 'codex', mode: 'manual', path: '/bin/codex', fileIdentity: vp.fileIdentity!, profileName: '工作号', verificationToken: vp.token! })).ok, true)
    assert.equal(svc.admission.checkSync('codex-work').code, 'account_reauth_required')

    // 删除该待重登账号记录文件
    rmSync(join(f.root, 'orkest_core', 'cli_accounts', 'codex__work.json'), { force: true })

    const f2 = await f.reopen()
    try {
      const svc2 = createCliLifecycleService({ store: f2.store, now: f2.now, runtimeId: 'local' })
      const boot = await svc2.bootstrap()
      assert.equal(boot.status, 'corrupted', '待重登账号记录丢失必须触发清单损坏冻结')
      assert.equal(svc2.admission.checkSync('codex-work').allowed, false)

      const rec = await svc2.recoverManifest()
      assert.equal(rec.status, 'ready')
      const checkAfter = svc2.admission.checkSync('codex-work')
      assert.equal(checkAfter.allowed, false, '清单恢复后丢失的待重登账号仍须保持拒派')
      assert.equal(checkAfter.code, 'account_reauth_required')
    } finally {
      await f2.close()
    }
  } finally {
    await f.close()
  }
})

test('F055-CODE-008 R2：保留管理行但删除初始化清单标记后重启，必须判 corrupted 并冻结准入', async () => {
  const f = await coreFixture()
  try {
    const svc = createCliLifecycleService({
      store: f.store,
      now: f.now,
      runtimeId: 'local',
      initialFamilies: ['codex'],
      initialAccounts: [{ familyId: 'codex', accountId: 'default', executorId: 'codex', profileName: '主号' }],
    })
    assert.equal((await svc.bootstrap()).status, 'ready')

    // 保留 cli_lifecycle 行，但删除初始化标记 cli_manifest
    rmSync(join(f.root, 'orkest_core', 'cli_manifest', 'default.json'), { force: true })

    const f2 = await f.reopen()
    try {
      const svc2 = createCliLifecycleService({ store: f2.store, now: f2.now, runtimeId: 'local' })
      const boot = await svc2.bootstrap()
      assert.equal(boot.status, 'corrupted', '已有管理行但初始化清单标记缺失时绝不可直接返回 ready')
      assert.equal(svc2.admission.checkSync('codex').allowed, false)
      assert.equal(svc2.admission.checkSync('codex').code, 'management_corrupted')
    } finally {
      await f2.close()
    }
  } finally {
    await f.close()
  }
})

test('F055-CODE-008 R2：初始化仅登记 Codex 后，新出现未接入的 zcode 家族必须保持待接入拒派', async () => {
  const f = await coreFixture()
  try {
    const svc = createCliLifecycleService({
      store: f.store,
      now: f.now,
      runtimeId: 'local',
      initialFamilies: ['codex'],
      initialAccounts: [{ familyId: 'codex', accountId: 'default', executorId: 'codex', profileName: '主号' }],
    })
    assert.equal((await svc.bootstrap()).status, 'ready')

    assert.equal(svc.admission.checkSync('codex').allowed, true)
    const zcodeCheck = svc.admission.checkSync('zcode')
    assert.equal(zcodeCheck.allowed, false, '初始化后新增未接入的 zcode 绝不可默认放行')
    const zcodeAcq = await svc.admission.acquire({ executorId: 'zcode', familyId: 'zcode', kind: 'dispatch' })
    assert.equal(zcodeAcq.ok, false)
  } finally {
    await f.close()
  }
})

test('F055-CODE-008 R3：待重登账号行缺失触发损坏冻结后，运行时通知绝不可重建账号并抹掉重登限制', async () => {
  const f = await coreFixture()
  try {
    const svc = createCliLifecycleService({
      store: f.store,
      now: f.now,
      runtimeId: 'local',
      initialFamilies: ['codex'],
      initialAccounts: [{ familyId: 'codex', accountId: 'default', executorId: 'codex', profileName: '主号' }],
      cleaner: { revokeAndVerify: async () => ({ outcome: 'verified_signed_out', reason: 'ok', checkedAt: f.now() }) },
    })
    assert.equal((await svc.bootstrap()).status, 'ready')
    const prev = await svc.previewRemoveFamily({ familyId: 'codex' })
    assert.equal(prev.ok, true)
    assert.equal((await svc.confirmRemoveFamily({ opId: 'rm-c8-r3', familyId: 'codex', expectedRevision: prev.preview!.expectedRevision, previewDigest: prev.preview!.previewDigest })).ok, true)
    const vp = await svc.verifyPath({ runtimeId: 'local', familyId: 'codex', mode: 'auto', profileName: '主号' })
    assert.equal((await svc.attachFamily({ opId: 'att-c8-r3', runtimeId: 'local', familyId: 'codex', mode: 'auto', profileName: '主号', verificationToken: vp.token! })).ok, true)
    assert.equal(svc.admission.checkSync('codex').code, 'account_reauth_required')

    // 删除待重登的 codex__default 行文件，保留清单
    rmSync(join(f.root, 'orkest_core', 'cli_accounts', 'codex__default.json'), { force: true })

    const f2 = await f.reopen()
    try {
      const listeners = new Set<() => void>()
      const fakeExecutors = {
        list: async () => [{ descriptor: { id: 'codex', displayName: 'Codex' }, registration: 1 }],
      } as unknown as ExecutorService
      const fakeRuntimes: Pick<RuntimeService, 'local' | 'live' | 'subscribe'> = {
        local: async (): Promise<RuntimeInfo> => ({
          runtimeId: 'local',
          hostname: 'h',
          kind: 'local',
          state: 'online',
          observedAt: Date.now(),
          adapters: [{ executorId: 'codex', runtimeId: 'local', state: 'online', observedAt: Date.now() }],
        }),
        live: () => new Map(),
        subscribe: fn => {
          listeners.add(fn as () => void)
          return () => { listeners.delete(fn as () => void) }
        },
      }

      const init = await initCliManagement({
        store: f2.store,
        executors: fakeExecutors,
        runtimes: fakeRuntimes,
        now: f2.now,
        displayNames: new Map([['codex', 'Codex']]),
      })
      try {
        assert.equal(init.cliLifecycle.snapshot().manifestStatus, 'corrupted')
        assert.equal(init.cliLifecycle.admission.checkSync('codex').code, 'management_corrupted')

        // 触发运行时通知：损坏期间绝不可执行普通对账新建账号或重建清单！
        for (const fn of listeners) fn()
        await init.waitPendingSync()

        // 随后显式恢复清单，必须按原清单重建 requires_reauth=true 限制并继续拒派
        const rec = await init.cliLifecycle.recoverManifest()
        assert.equal(rec.status, 'ready')
        const after = init.cliLifecycle.admission.checkSync('codex')
        assert.equal(after.allowed, false, '损坏期间的运行时通知绝不可抹掉原清单中的重登限制')
        assert.equal(after.code, 'account_reauth_required')
      } finally {
        init.detach()
      }
    } finally {
      await f2.close()
    }
  } finally {
    await f.close()
  }
})
