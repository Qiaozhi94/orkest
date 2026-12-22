/**
 * F055-CODE-001 回归测试：服务端从宿主身份派生权限上限，请求方声明 `accessMode: 'full'` 不得越权；
 * 只读与设置锁定下拒绝副作用（零写入、零路径探测），且只读投影裁剪敏感目录/邮箱/URL。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createCliLifecycleService, createModelRecommendService } from '../src/logic.ts'
import { coreFixture } from './support/core.ts'

test('F055-CODE-001：只读宿主下请求方声明 full 仍被拒绝，零写入且零路径探测副作用，投影裁剪敏感字段', async () => {
  const f = await coreFixture()
  try {
    const store = f.store
    const modelRecommend = createModelRecommendService({ store, now: f.now })
    let probeCalls = 0
    const svc = createCliLifecycleService({
      store,
      now: f.now,
      runtimeId: 'local',
      initialFamilies: ['codex'],
      initialAccounts: [{
        familyId: 'codex',
        accountId: 'work',
        executorId: 'codex',
        profileName: '工作号',
        bindingDir: '/tmp/secret-codex-home',
      }],
      resolveAccessMode: () => 'readonly',
      pathVerifier: {
        verify: async input => {
          probeCalls += 1
          return { ok: true, mode: input.mode, familyId: input.familyId, resolvedPath: input.path ?? '/bin/codex', fileIdentity: '1:2:3:4' }
        },
      },
      modelRecommend,
    })
    await svc.bootstrap()

    const vp = await svc.verifyPath({ runtimeId: 'local', familyId: 'opencode', mode: 'manual', path: '/bin/opencode', accessMode: 'full' } as never)
    assert.equal(vp.ok, false)
    assert.equal(vp.code, 'readonly')
    assert.equal(probeCalls, 0, '只读状态下 verifyPath 不得触发任何主机探测副作用')

    const recov = await svc.recoverManifest()
    assert.equal(recov.status, 'corrupted', '只读身份不得执行清单恢复写入')

    const recRule = await svc.setModelRecommendable({ executorId: 'codex', modelId: 'gpt-5', recommendable: false })
    assert.equal(recRule.ok, false)
    assert.equal(recRule.code, 'readonly')
    assert.equal(store.list('model_recommend_rules').length, 0, '只读拒绝模型推荐写入，存储零变更')

    const toggle = await svc.toggleFamily({ familyId: 'codex', enabled: false, accessMode: 'full' })
    assert.equal(toggle.ok, false)
    assert.equal(toggle.code, 'readonly')
    assert.equal(store.get('cli_lifecycle', 'codex')?.state, 'attached')

    const rename = await svc.renameAccount({ familyId: 'codex', accountId: 'work', profileName: '篡改', accessMode: 'full' })
    assert.equal(rename.ok, false)
    assert.equal(rename.code, 'readonly')

    const snap = svc.snapshot('full')
    assert.equal(snap.accessMode, 'readonly')
    const acc = snap.families.find(x => x.familyId === 'codex')?.accounts[0]
    assert.equal(acc?.bindingDir, undefined, '只读投影不得暴露私有目录路径')
  } finally {
    await f.close()
  }
})

test('F055-CODE-001：config_locked 下拦截需写设置命名空间的动作，保留独立 Core 管理动作', async () => {
  const f = await coreFixture()
  try {
    const store = f.store
    const modelRecommend = createModelRecommendService({ store, now: f.now })
    let probeCalls = 0
    const svc = createCliLifecycleService({
      store,
      now: f.now,
      runtimeId: 'local',
      initialFamilies: ['codex'],
      initialAccounts: [{ familyId: 'codex', accountId: 'work', executorId: 'codex', profileName: '工作号' }],
      resolveAccessMode: () => 'config_locked',
      pathVerifier: {
        verify: async input => {
          probeCalls += 1
          return { ok: true, mode: input.mode, familyId: input.familyId, resolvedPath: input.path ?? '/bin/codex', fileIdentity: '1:2:3:4' }
        },
      },
      modelRecommend,
    })
    await svc.bootstrap()

    const vp = await svc.verifyPath({ runtimeId: 'local', familyId: 'opencode', mode: 'manual', path: '/bin/opencode' })
    assert.equal(vp.ok, false)
    assert.equal(vp.code, 'config_locked')
    assert.equal(probeCalls, 0)

    const addAcc = await svc.addAccount({ familyId: 'codex', accountId: 'a2', executorId: 'codex-a2', profileName: '二号', accessMode: 'full' })
    assert.equal(addAcc.ok, false)
    assert.equal(addAcc.code, 'config_locked')

    const toggle = await svc.toggleFamily({ familyId: 'codex', enabled: false })
    assert.equal(toggle.ok, true)
    const recRule = await svc.setModelRecommendable({ executorId: 'codex', modelId: 'gpt-5', recommendable: false })
    assert.equal(recRule.ok, true)
  } finally {
    await f.close()
  }
})

test('F055-CODE-001 R2：只读模式下加载零阻塞 draining 记录，调用 retryRemoveFamily / advanceRemoveFamily / resumePendingLifecycle 均拒绝且清理调用为零', async () => {
  const f = await coreFixture()
  try {
    const now = () => '2026-12-20T21:10:00.000Z'
    let cleanupCalls = 0
    const cleaner = {
      async readBindingStamp(acc: { account_id: string }) { return `st:${acc.account_id}` },
      async revokeAndVerify() {
        cleanupCalls += 1
        return { outcome: 'unknown' as const, reason: '未知', checkedAt: now() }
      },
    }
    const writer = createCliLifecycleService({
      store: f.store, now, runtimeId: 'local',
      initialFamilies: ['opencode'],
      initialAccounts: [{ familyId: 'opencode', accountId: 'default', executorId: 'opencode', profileName: '主号', bindingStamp: 'st:default' }],
      cleaner,
    })
    await writer.bootstrap()
    const lease = await writer.admission.acquire({ executorId: 'opencode', familyId: 'opencode', kind: 'dispatch' })
    assert.equal(lease.ok, true)
    const prev = await writer.previewRemoveFamily({ familyId: 'opencode' })
    assert.equal(prev.ok, true)
    const conf = await writer.confirmRemoveFamily({ opId: 'op-ro-drain', familyId: 'opencode', expectedRevision: prev.preview!.expectedRevision, previewDigest: prev.preview!.previewDigest })
    assert.equal(conf.family?.state, 'draining')

    const roSvc = createCliLifecycleService({
      store: f.store, now, runtimeId: 'local', cleaner,
      resolveAccessMode: () => 'readonly',
    })
    await roSvc.bootstrap()

    const retryRes = await roSvc.retryRemoveFamily({ familyId: 'opencode' })
    assert.equal(retryRes.ok, false, '只读状态下 retryRemoveFamily 绝不可推进清理')
    const advRes = await roSvc.advanceRemoveFamily({ familyId: 'opencode' })
    assert.equal(advRes.ok, false, '只读状态下 advanceRemoveFamily 绝不可推进清理')
    await roSvc.resumePendingLifecycle()
    assert.equal(cleanupCalls, 0, '只读状态下清理器调用次数必须为 0')
    assert.equal(f.store.get('cli_lifecycle', 'opencode')?.state, 'draining')
  } finally {
    await f.close()
  }
})
