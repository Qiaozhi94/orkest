/**
 * F055-CODE-017 回归测试：
 * 1. 正在执行 editPath（已写宿主设置，等待运行时探针核验返回）期间并发调用在线 recoverManifest()，
 *    在线恢复绝不可把活跃中的 writing_settings 当成中断操作回滚为旧路径；
 * 2. 释放探针核验返回 ok 后，editPath 成功提交，宿主配置与操作结果一致为新路径；
 * 3. 在线 recoverManifest() 对真正处于 manual_required 的操作仍经同一家族队列串行恢复补偿。
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { createCliLifecycleService } from '../src/cli-lifecycle-service.ts'
import { coreFixture } from './support/core.ts'

describe('F055-CODE-017：在线恢复不得回滚活跃中的路径编辑，须与家族队列串行并重读阶段', () => {
  it('暂停路径核验并并发调用 recoverManifest() 时，严禁把活跃 editPath 回滚为旧路径', async () => {
    const f = await coreFixture()
    try {
      const now = () => '2026-12-20T15:30:00.000Z'
      let rev = 1
      let values: Record<string, unknown> = { cliPaths: { codex: '/opt/codex-old' } }

      const settings = {
        async readRevision() {
          return { revision: rev, values: structuredClone(values) }
        },
        async writeField(_ns: string, _field: string, value: unknown, expectedRevision?: number) {
          if (expectedRevision !== undefined && expectedRevision !== rev) {
            return { ok: false as const, code: 'revision_conflict', reason: '修订冲突' }
          }
          values = { cliPaths: { codex: value } }
          rev += 1
          return { ok: true as const, revision: rev }
        },
      }

      let probeEntered!: () => void
      const probeEnteredPromise = new Promise<void>(resolve => { probeEntered = resolve })
      let releaseProbe!: (res: { readonly ok: boolean }) => void
      const probeGate = new Promise<{ readonly ok: boolean }>(resolve => { releaseProbe = resolve })

      const svc = createCliLifecycleService({
        store: f.store,
        now,
        runtimeId: 'local',
        initialFamilies: ['codex'],
        settings,
        verifyRegistered: async () => {
          probeEntered()
          return probeGate
        },
      })
      await svc.bootstrap()

      const verified = await svc.verifyPath({ runtimeId: 'local', familyId: 'codex', mode: 'manual', path: '/opt/codex-new' })
      assert.equal(verified.ok, true)

      const editPromise = svc.editPath({
        opId: 'op-edit-inflight-race',
        runtimeId: 'local',
        familyId: 'codex',
        mode: 'manual',
        path: '/opt/codex-new',
        fileIdentity: verified.fileIdentity,
        ...(verified.configRevisions === undefined ? {} : { configRevisions: verified.configRevisions }),
        expectedRevision: 1,
        verificationToken: verified.token!,
      })

      // 等待 editPath 已写完宿主设置 /opt/codex-new 并暂停在运行时探针核验
      await probeEnteredPromise
      assert.equal((values['cliPaths'] as Record<string, unknown>)['codex'], '/opt/codex-new')
      assert.equal(f.store.get('cli_operations', 'op-edit-inflight-race')?.stage, 'writing_settings')

      // 并发触发在线恢复
      const recovered = await svc.recoverManifest()
      assert.equal(recovered.status, 'ready')

      // 在线恢复期间绝不可提前把活跃写入的 /opt/codex-new 回滚回 /opt/codex-old
      assert.equal(
        (values['cliPaths'] as Record<string, unknown>)['codex'],
        '/opt/codex-new',
        '并发在线 recoverManifest() 绝不可回滚仍在执行中的 editPath 设置',
      )

      // 放行运行时探针返回成功
      releaseProbe({ ok: true })
      const edited = await editPromise
      assert.equal(edited.ok, true)
      assert.equal(edited.op?.stage, 'completed')
      assert.equal(
        (values['cliPaths'] as Record<string, unknown>)['codex'],
        '/opt/codex-new',
        'editPath 返回 ok=true 时宿主实际路径必须一致为 /opt/codex-new',
      )
    } finally {
      await f.close()
    }
  })

  it('在线恢复处理 manual_required 操作时须进入家族串行队列并重读阶段', async () => {
    const f = await coreFixture()
    try {
      const now = () => '2026-12-20T15:35:00.000Z'
      let rev = 1
      let values: Record<string, unknown> = { cliPaths: { codex: '/opt/codex-old' } }
      let rejectRollback = true
      let probeOk = false

      const settings = {
        async readRevision() {
          return { revision: rev, values: structuredClone(values) }
        },
        async writeField(_ns: string, _field: string, value: unknown, expectedRevision?: number) {
          if (expectedRevision !== undefined && expectedRevision !== rev) {
            return { ok: false as const, code: 'revision_conflict', reason: '修订冲突' }
          }
          if (value === '/opt/codex-old' && rejectRollback) {
            return { ok: false as const, code: 'config_locked', reason: '回滚写入被拒绝' }
          }
          values = { cliPaths: { codex: value } }
          rev += 1
          return { ok: true as const, revision: rev }
        },
      }

      const svc = createCliLifecycleService({
        store: f.store,
        now,
        runtimeId: 'local',
        initialFamilies: ['codex'],
        settings,
        verifyRegistered: async () => (probeOk ? { ok: true } : { ok: false, code: 'probe_failed', reason: '探测失败' }),
      })
      await svc.bootstrap()

      const v = await svc.verifyPath({ runtimeId: 'local', familyId: 'codex', mode: 'manual', path: '/opt/codex-new' })
      const failed = await svc.editPath({
        opId: 'op-manual-required-online',
        runtimeId: 'local',
        familyId: 'codex',
        mode: 'manual',
        path: '/opt/codex-new',
        fileIdentity: v.fileIdentity,
        ...(v.configRevisions === undefined ? {} : { configRevisions: v.configRevisions }),
        expectedRevision: 1,
        verificationToken: v.token!,
      })
      assert.equal(failed.ok, false)
      assert.equal(f.store.get('cli_operations', 'op-manual-required-online')?.stage, 'manual_required')

      // 放开回滚限制并执行在线恢复：应通过同一家族队列将 manual_required 补偿回 /opt/codex-old
      rejectRollback = false
      probeOk = true
      const rec = await svc.recoverManifest()
      assert.equal(rec.status, 'ready')
      assert.equal((values['cliPaths'] as Record<string, unknown>)['codex'], '/opt/codex-old')
      assert.equal(f.store.get('cli_operations', 'op-manual-required-online')?.stage, 'failed')
      assert.equal(svc.admission.checkSync('codex').allowed, true)
    } finally {
      await f.close()
    }
  })
})
