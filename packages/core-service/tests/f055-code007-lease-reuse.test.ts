/**
 * F055-CODE-007 R2 回归测试：
 * 复用交付占位（带已有 operationId）时，必须先校验执行器、会话与历史代次，绝不可跳过代次检查放行旧代次会话。
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { createCliLifecycleService } from '../src/cli-lifecycle-service.ts'
import { coreFixture } from './support/core.ts'

describe('F055-CODE-007：复用交付占位时的执行器、会话与代次校验', () => {
  it('同一旧代次历史会话走独立申请与带 Core operationId 复用两条路径，均必须返回 binding_mismatch', async () => {
    const f = await coreFixture()
    try {
      const now = () => '2026-12-20T12:00:00.000Z'
      const svc = createCliLifecycleService({
        store: f.store,
        now,
        runtimeId: 'local',
        initialFamilies: ['codex'],
        initialAccounts: [{ familyId: 'codex', accountId: 'default', executorId: 'codex', profileName: '主号' }],
        cleaner: {
          revokeAndVerify: async () => ({ outcome: 'verified_signed_out', reason: '已退出', checkedAt: now() }),
          verifySignedOutOnly: async () => ({ outcome: 'verified_signed_out', reason: '已退出', checkedAt: now() }),
        },
      })
      await svc.bootstrap()

      // 移除并加回，进入 generation = 2，并完成重登解锁
      const prev = await svc.previewRemoveFamily({ familyId: 'codex' })
      assert.equal(prev.ok, true)
      const rm = await svc.confirmRemoveFamily({
        opId: 'op-rm-g1',
        familyId: 'codex',
        expectedRevision: prev.preview!.expectedRevision,
        previewDigest: prev.preview!.previewDigest,
      })
      assert.equal(rm.ok, true)

      const vp = await svc.verifyPath({ runtimeId: 'local', familyId: 'codex', mode: 'auto', profileName: '主号' })
      assert.equal(vp.ok, true)
      const att = await svc.attachFamily({
        opId: 'op-att-g2',
        runtimeId: 'local',
        familyId: 'codex',
        mode: 'auto',
        profileName: '主号',
        verificationToken: vp.token!,
      })
      assert.equal(att.ok, true)
      assert.equal(att.family?.generation, 2)
      const unlock = await svc.confirmAccountReauth({ familyId: 'codex', accountId: 'default', generation: 2, evidenceRef: 'auth-g2' })
      assert.equal(unlock.ok, true)

      // 路径 1：独立申请携带历史代次 generation = 1 → 必须拒绝 binding_mismatch
      const directOld = await svc.admission.acquire({
        executorId: 'codex',
        familyId: 'codex',
        sessionId: 'sess-legacy',
        kind: 'direct_followup',
        generation: 1,
      })
      assert.equal(directOld.ok, false)
      if (!directOld.ok) assert.equal(directOld.code, 'binding_mismatch')

      // 路径 2：Core 先申请交付占位（operationId = 'op-core-continue'），共享层续派带同一 operationId 和旧代次 generation = 1 复用 → 必须拒绝 binding_mismatch
      const pre = await svc.admission.acquire({
        executorId: 'codex',
        familyId: 'codex',
        sessionId: 'sess-legacy',
        kind: 'dispatch',
        operationId: 'op-core-continue',
      })
      assert.equal(pre.ok, true)

      const reusedOldGen = await svc.admission.acquire({
        executorId: 'codex',
        familyId: 'codex',
        sessionId: 'sess-legacy',
        kind: 'direct_followup',
        operationId: 'op-core-continue',
        generation: 1,
      })
      assert.equal(reusedOldGen.ok, false, '带 Core operationId 复用占位时绝不可跳过历史会话代次校验')
      if (!reusedOldGen.ok) assert.equal(reusedOldGen.code, 'binding_mismatch')

      // 错配执行器或会话 ID 复用同一 operationId 也必须拒绝
      const wrongExec = await svc.admission.acquire({
        executorId: 'codex-other',
        familyId: 'codex',
        sessionId: 'sess-legacy',
        kind: 'direct_followup',
        operationId: 'op-core-continue',
        generation: 2,
      })
      assert.equal(wrongExec.ok, false)
      if (!wrongExec.ok) assert.equal(wrongExec.code, 'binding_mismatch')

      const wrongSession = await svc.admission.acquire({
        executorId: 'codex',
        familyId: 'codex',
        sessionId: 'sess-different',
        kind: 'direct_followup',
        operationId: 'op-core-continue',
        generation: 2,
      })
      assert.equal(wrongSession.ok, false)
      if (!wrongSession.ok) assert.equal(wrongSession.code, 'binding_mismatch')

      // 身份与当前代次 generation = 2 均匹配时，允许复用且不重复新增占位
      const validReuse = await svc.admission.acquire({
        executorId: 'codex',
        familyId: 'codex',
        sessionId: 'sess-legacy',
        kind: 'direct_followup',
        operationId: 'op-core-continue',
        generation: 2,
      })
      assert.equal(validReuse.ok, true)
      if (validReuse.ok) assert.equal(validReuse.lease.reused, true)
      assert.equal(svc.admission.activeLeasesOf('codex').length, 1)

      if (pre.ok) pre.lease.release()
      assert.equal(svc.admission.activeLeasesOf('codex').length, 0)
    } finally {
      await f.close()
    }
  })
})
