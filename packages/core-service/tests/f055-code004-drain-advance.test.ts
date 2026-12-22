/**
 * F055-CODE-004 回归测试：
 * 1. 两个阻塞项（活跃占位 + 退出中账号）逐个清零，首个清零仍停 draining，归零时自动推进清理并标 removed；
 * 2. 重启时存在零阻塞的 draining 家族，resumePendingLifecycle() 自动推进；
 * 3. 占位释放触发自动推进与 cancelRemoveFamily 并发竞争时，家族队列串行互斥只提交一次有效状态。
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import { createCliLifecycleService } from '../src/cli-lifecycle-service.ts'
import type { CredentialCleanerPort } from '../src/cli-remove-flow.ts'
import { coreFixture } from './support/core.ts'

async function waitUntil(pred: () => boolean, timeoutMs = 500): Promise<void> {
  const start = Date.now()
  while (!pred() && Date.now() - start < timeoutMs) await delay(10)
}

describe('F055-CODE-004：退役等待归零自动推进器、启动恢复与取消竞争互斥', () => {
  it('两个阻塞项逐个清零：首个清零保持 draining，第二个清零自动推进到 removed', async () => {
    const f = await coreFixture()
    try {
      const now = () => '2026-12-20T13:00:00.000Z'
      const cleaner: CredentialCleanerPort = {
        async readBindingStamp(acc) { return `st:${acc.account_id}` },
        async revokeAndVerify() { return { outcome: 'verified_signed_out', reason: '已退出', checkedAt: now() } },
        async verifySignedOutOnly() { return { outcome: 'verified_signed_out', reason: '仍未登录', checkedAt: now() } },
      }
      const svc = createCliLifecycleService({
        store: f.store,
        now,
        runtimeId: 'local',
        initialFamilies: ['codex'],
        initialAccounts: [
          { familyId: 'codex', accountId: 'acc-1', executorId: 'codex-1', profileName: '账号1', bindingStamp: 'st:acc-1' },
          { familyId: 'codex', accountId: 'acc-2', executorId: 'codex-2', profileName: '账号2', bindingStamp: 'st:acc-2' },
        ],
        cleaner,
      })
      await svc.bootstrap()

      // 构造两个阻塞项：1 个活跃占位 + 1 个正在退出的单账号
      const leaseRes = await svc.admission.acquire({ executorId: 'codex-1', familyId: 'codex', kind: 'dispatch', executionId: 'exec-1' })
      assert.equal(leaseRes.ok, true)
      const rmAcc = await svc.removeAccount({ familyId: 'codex', accountId: 'acc-2', waitProcessExit: true })
      assert.equal(rmAcc.ok, true)

      const prev = await svc.previewRemoveFamily({ familyId: 'codex' })
      assert.equal(prev.ok, true)
      assert.equal(prev.preview?.blockers.length, 2)

      const confirmed = await svc.confirmRemoveFamily({
        opId: 'op-auto-drain',
        familyId: 'codex',
        expectedRevision: prev.preview!.expectedRevision,
        previewDigest: prev.preview!.previewDigest,
      })
      assert.equal(confirmed.ok, true)
      assert.equal(confirmed.family?.state, 'draining')

      // 清零第 1 个阻塞项（释放占位）：还有 exiting 账号，必须仍保持 draining
      if (leaseRes.ok) leaseRes.lease.release()
      await delay(30)
      assert.equal(f.store.get('cli_lifecycle', 'codex')?.state, 'draining')

      // 清零第 2 个阻塞项（账号进程退出回执）：无需手动调 advanceRemoveFamily，应自动推进至 removed！
      await svc.markAccountExited({ familyId: 'codex', accountId: 'acc-2' })
      await waitUntil(() => f.store.get('cli_lifecycle', 'codex')?.state === 'removed')
      assert.equal(f.store.get('cli_lifecycle', 'codex')?.state, 'removed', '最后一个阻塞项清零后必须自动推进到 removed')
    } finally {
      await f.close()
    }
  })

  it('启动恢复 resumePendingLifecycle 自动推进零阻塞的 draining 家族', async () => {
    const f = await coreFixture()
    try {
      const now = () => '2026-12-20T13:00:00.000Z'
      const cleaner: CredentialCleanerPort = {
        async readBindingStamp(acc) { return `st:${acc.account_id}` },
        async revokeAndVerify() { return { outcome: 'verified_signed_out', reason: '已退出', checkedAt: now() } },
        async verifySignedOutOnly() { return { outcome: 'verified_signed_out', reason: '仍未登录', checkedAt: now() } },
      }
      const svc1 = createCliLifecycleService({
        store: f.store,
        now,
        runtimeId: 'local',
        initialFamilies: ['opencode'],
        initialAccounts: [{ familyId: 'opencode', accountId: 'default', executorId: 'opencode', profileName: '主号', bindingStamp: 'st:default' }],
        cleaner,
      })
      await svc1.bootstrap()

      const leaseRes = await svc1.admission.acquire({ executorId: 'opencode', familyId: 'opencode', kind: 'dispatch' })
      assert.equal(leaseRes.ok, true)
      const prev = await svc1.previewRemoveFamily({ familyId: 'opencode' })
      const confirmed = await svc1.confirmRemoveFamily({
        opId: 'op-restart-drain',
        familyId: 'opencode',
        expectedRevision: prev.preview!.expectedRevision,
        previewDigest: prev.preview!.previewDigest,
      })
      assert.equal(confirmed.family?.state, 'draining')

      // 模拟进程重启：内存占位消失，新服务启动并调用 resumePendingLifecycle()
      const svc2 = createCliLifecycleService({
        store: f.store,
        now,
        runtimeId: 'local',
        cleaner,
      })
      await svc2.bootstrap()
      assert.equal(f.store.get('cli_lifecycle', 'opencode')?.state, 'draining')

      await svc2.resumePendingLifecycle()
      assert.equal(f.store.get('cli_lifecycle', 'opencode')?.state, 'removed', '重启恢复必须自动推进零阻塞的 draining 家族')
    } finally {
      await f.close()
    }
  })

  it('占位释放自动推进与取消移除并发竞争：只提交一次有效状态且操作记录一致', async () => {
    const f = await coreFixture()
    try {
      const now = () => '2026-12-20T13:00:00.000Z'
      let revokeCalls = 0
      const cleaner: CredentialCleanerPort = {
        async readBindingStamp(acc) { return `st:${acc.account_id}` },
        async revokeAndVerify() {
          revokeCalls += 1
          await delay(15)
          return { outcome: 'verified_signed_out', reason: '已退出', checkedAt: now() }
        },
        async verifySignedOutOnly() { return { outcome: 'verified_signed_out', reason: '仍未登录', checkedAt: now() } },
      }
      const svc = createCliLifecycleService({
        store: f.store,
        now,
        runtimeId: 'local',
        initialFamilies: ['zcode'],
        initialAccounts: [{ familyId: 'zcode', accountId: 'default', executorId: 'zcode', profileName: '主号', bindingStamp: 'st:default' }],
        cleaner,
      })
      await svc.bootstrap()

      const leaseRes = await svc.admission.acquire({ executorId: 'zcode', familyId: 'zcode', kind: 'dispatch' })
      assert.equal(leaseRes.ok, true)
      const prev = await svc.previewRemoveFamily({ familyId: 'zcode' })
      await svc.confirmRemoveFamily({
        opId: 'op-race-cancel',
        familyId: 'zcode',
        expectedRevision: prev.preview!.expectedRevision,
        previewDigest: prev.preview!.previewDigest,
      })

      // 同一事件循环内释放占位触发自动推进，并并发发起取消
      const cancelPromise = svc.cancelRemoveFamily({ familyId: 'zcode' })
      if (leaseRes.ok) leaseRes.lease.release()
      const cancelRes = await cancelPromise
      await delay(50)

      const finalFamily = f.store.get('cli_lifecycle', 'zcode')
      const finalOp = f.store.get('cli_operations', 'op-race-cancel')
      if (cancelRes.ok) {
        assert.equal(finalFamily?.state, 'attached')
        assert.equal(finalOp?.stage, 'cancelled')
        assert.equal(revokeCalls, 0, '取消胜出时绝不可执行凭据清除')
      } else {
        assert.equal(finalFamily?.state, 'removed')
        assert.equal(finalOp?.stage, 'completed')
        assert.equal(revokeCalls, 1)
      }
    } finally {
      await f.close()
    }
  })

  it('F055-CODE-004 R2：占位释放与执行终态两个归零通知同时到达，未知结果时只执行一次清理绝不自动重试', async () => {
    const f = await coreFixture()
    try {
      const now = () => '2026-12-20T21:15:00.000Z'
      let revokeCalls = 0
      const cleaner: CredentialCleanerPort = {
        async readBindingStamp(acc) { return `st:${acc.account_id}` },
        async revokeAndVerify() {
          revokeCalls += 1
          await delay(10)
          return { outcome: 'unknown', reason: '无法确认退出', checkedAt: now() }
        },
      }
      const svc = createCliLifecycleService({
        store: f.store,
        now,
        runtimeId: 'local',
        initialFamilies: ['codex'],
        initialAccounts: [{ familyId: 'codex', accountId: 'acc-1', executorId: 'codex-1', profileName: '账号1', bindingStamp: 'st:acc-1' }],
        cleaner,
      })
      await svc.bootstrap()

      const leaseRes = await svc.admission.acquire({ executorId: 'codex-1', familyId: 'codex', kind: 'dispatch' })
      assert.equal(leaseRes.ok, true)
      const prev = await svc.previewRemoveFamily({ familyId: 'codex' })
      await svc.confirmRemoveFamily({
        opId: 'op-double-zero',
        familyId: 'codex',
        expectedRevision: prev.preview!.expectedRevision,
        previewDigest: prev.preview!.previewDigest,
      })

      // 同时触发两个归零通知：释放最后一个占位 + 立刻调用 onExecutionSettled
      if (leaseRes.ok) leaseRes.lease.release()
      await svc.onExecutionSettled('codex-1')
      await delay(50)

      assert.equal(f.store.get('cli_lifecycle', 'codex')?.state, 'cleaning_credentials')
      assert.equal(revokeCalls, 1, '两个归零通知绝不可触发第二次自动重试清理')
    } finally {
      await f.close()
    }
  })
})
