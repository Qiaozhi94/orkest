/**
 * F055-CODE-010 回归测试：
 * 1. 加回/接入在任意提交阶段（settings / accounts / lifecycle / completed）中断后，
 *    不会产生“清单指向缺行”或“家族已 attached 但部分账号漏标 requires_reauth”的半状态，且重启 bootstrap 可安全恢复；
 * 2. 同 opId 成功重放返回原回执快照，而不是被后续修改过的当前家族状态；
 * 3. 同一家族的并发 editPath 在家族队列内串行化，同 expectedRevision 不会并发双双成功。
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { cliAccountRecordIdOf } from '@qiaozhi/orkest-contracts'
import type { CoreStore } from '@qiaozhi/orkest-core-storage'

import { createHostSettingsBridge } from '../src/cli-host-bridge.ts'
import { createCliLifecycleService } from '../src/cli-lifecycle-service.ts'
import { syncCliManifest } from '../src/cli-manifest.ts'
import { coreFixture } from './support/core.ts'

describe('F055-CODE-010：接入与加回的可恢复提交、原回执重放与家族队列串行', () => {
  it('同一 opId 成功重放返回原回执快照，不受后续状态修改影响', async () => {
    const f = await coreFixture()
    try {
      const now = () => '2026-12-20T10:00:00.000Z'
      const svc = createCliLifecycleService({ store: f.store, now, runtimeId: 'local' })
      await svc.bootstrap()

      const verified = await svc.verifyPath({ runtimeId: 'local', familyId: 'opencode', mode: 'manual', path: '/usr/bin/opencode', profileName: '主号' })
      assert.equal(verified.ok, true)

      const first = await svc.attachFamily({
        opId: 'op-attach-replay',
        runtimeId: 'local',
        familyId: 'opencode',
        mode: 'manual',
        path: '/usr/bin/opencode',
        fileIdentity: verified.fileIdentity,
        profileName: '主号',
        verificationToken: verified.token!,
      })
      assert.equal(first.ok, true)
      assert.equal(first.family?.state, 'attached')
      assert.equal(first.family?.revision, 1)

      // 事后停用该家族，使其当前状态变为 disabled, revision=2
      const toggled = await svc.toggleFamily({ familyId: 'opencode', enabled: false })
      assert.equal(toggled.ok, true)
      assert.equal(toggled.family?.state, 'disabled')
      assert.equal(toggled.family?.revision, 2)

      // 用原 opId 重放，应返回首次提交时的原回执快照（attached, revision=1）
      const replayed = await svc.attachFamily({
        opId: 'op-attach-replay',
        runtimeId: 'local',
        familyId: 'opencode',
        mode: 'manual',
        path: '/usr/bin/opencode',
        fileIdentity: verified.fileIdentity,
        profileName: '主号',
        verificationToken: verified.token!,
      })
      assert.equal(replayed.ok, true)
      assert.equal(replayed.replayed, true)
      assert.equal(replayed.family?.state, 'attached')
      assert.equal(replayed.family?.revision, 1)
    } finally {
      await f.close()
    }
  })

  it('加回中途在第 1 个账号与第 2 个账号之间崩溃，重启前拒派且重启 bootstrap 后两账号均强制重登', async () => {
    const f = await coreFixture()
    try {
      const now = () => '2026-12-20T10:00:00.000Z'
      // 准备一个已 removed 且有 2 个历史账号的家族
      await f.store.put('cli_lifecycle', {
        family_id: 'codex',
        state: 'removed',
        generation: 1,
        revision: 3,
        updated_at: now(),
      })
      await f.store.put('cli_accounts', {
        record_id: cliAccountRecordIdOf('codex', 'acc-1'),
        family_id: 'codex',
        account_id: 'acc-1',
        executor_id: 'codex-1',
        profile_name: '工作号',
        requires_reauth: false,
        updated_at: now(),
      })
      await f.store.put('cli_accounts', {
        record_id: cliAccountRecordIdOf('codex', 'acc-2'),
        family_id: 'codex',
        account_id: 'acc-2',
        executor_id: 'codex-2',
        profile_name: '个人号',
        requires_reauth: false,
        updated_at: now(),
      })
      await syncCliManifest(f.store, now)
      const baseSvc = createCliLifecycleService({ store: f.store, now, runtimeId: 'local' })
      await baseSvc.bootstrap()

      // 注入崩溃：拦截 put('cli_accounts', ...) 在写入第 1 个账号后立刻抛出崩溃错误
      let accountWrites = 0
      const crashStore: CoreStore = new Proxy(f.store, {
        get(target, prop, receiver) {
          if (prop === 'put') {
            return async (collection: Parameters<CoreStore['put']>[0], record: Parameters<CoreStore['put']>[1]) => {
              await target.put(collection as never, record as never)
              if (collection === 'cli_accounts') {
                accountWrites += 1
                if (accountWrites === 1) throw new Error('INJECTED_CRASH_AFTER_FIRST_ACCOUNT')
              }
            }
          }
          return Reflect.get(target, prop, receiver)
        },
      })

      const crashingSvc = createCliLifecycleService({ store: crashStore, now, runtimeId: 'local' })
      await crashingSvc.bootstrap()
      const verified = await crashingSvc.verifyPath({ runtimeId: 'local', familyId: 'codex', mode: 'manual', path: '/usr/bin/codex', profileName: '工作号' })
      assert.equal(verified.ok, true)

      await assert.rejects(
        () => crashingSvc.attachFamily({
          opId: 'op-reattach-crash',
          runtimeId: 'local',
          familyId: 'codex',
          mode: 'manual',
          path: '/usr/bin/codex',
          fileIdentity: verified.fileIdentity,
          profileName: '工作号',
          verificationToken: verified.token!,
        }),
        /INJECTED_CRASH_AFTER_FIRST_ACCOUNT/,
      )

      // 崩溃后立即检查：第二个账号绝不可被当成“已就绪可派工”！
      const midDecision = baseSvc.admission.checkSync('codex-2')
      assert.equal(midDecision.allowed, false, '崩溃中途第二个账号绝不可直接放行派工')

      // 模拟进程重启：重新创建服务并 bootstrap()
      const restarted = createCliLifecycleService({ store: f.store, now, runtimeId: 'local' })
      const boot = await restarted.bootstrap()
      assert.equal(boot.status, 'ready')

      // 重启恢复后，两个账号均须处于 requires_reauth: true 且为新代次 2
      const a1 = f.store.get('cli_accounts', cliAccountRecordIdOf('codex', 'acc-1'))
      const a2 = f.store.get('cli_accounts', cliAccountRecordIdOf('codex', 'acc-2'))
      assert.equal(a1?.requires_reauth, true)
      assert.equal(a1?.reauth_generation, 2)
      assert.equal(a2?.requires_reauth, true)
      assert.equal(a2?.reauth_generation, 2)
      assert.equal(restarted.admission.checkSync('codex-2').allowed, false)
      assert.equal(restarted.admission.checkSync('codex-2').code, 'account_reauth_required')
    } finally {
      await f.close()
    }
  })

  it('首次接入在写入 cli_lifecycle 前崩溃，清单绝不能指向缺失家族', async () => {
    const f = await coreFixture()
    try {
      const now = () => '2026-12-20T10:00:00.000Z'
      const crashStore: CoreStore = new Proxy(f.store, {
        get(target, prop, receiver) {
          if (prop === 'put') {
            return async (collection: Parameters<CoreStore['put']>[0], record: Parameters<CoreStore['put']>[1]) => {
              if (collection === 'cli_lifecycle') {
                throw new Error('INJECTED_CRASH_BEFORE_LIFECYCLE')
              }
              return target.put(collection as never, record as never)
            }
          }
          return Reflect.get(target, prop, receiver)
        },
      })

      const svc = createCliLifecycleService({ store: f.store, now, runtimeId: 'local' })
      await svc.bootstrap()
      const crashingSvc = createCliLifecycleService({ store: crashStore, now, runtimeId: 'local' })
      await crashingSvc.bootstrap()

      const verified = await crashingSvc.verifyPath({ runtimeId: 'local', familyId: 'zcode', mode: 'manual', path: '/usr/bin/zcode', profileName: '主号' })
      await assert.rejects(
        () => crashingSvc.attachFamily({
          opId: 'op-attach-crash-before-lc',
          runtimeId: 'local',
          familyId: 'zcode',
          mode: 'manual',
          path: '/usr/bin/zcode',
          fileIdentity: verified.fileIdentity,
          profileName: '主号',
          verificationToken: verified.token!,
        }),
        /INJECTED_CRASH_BEFORE_LIFECYCLE/,
      )

      // 清单中绝不能出现尚未写入 cli_lifecycle 的 zcode
      const manifest = f.store.get('cli_manifest', 'default')
      assert.equal(manifest?.managed_families.includes('zcode'), false)
    } finally {
      await f.close()
    }
  })

  it('同一家族并发 editPath 使用相同 expectedRevision 串行执行且仅允许一次成功', async () => {
    const f = await coreFixture()
    try {
      const now = () => '2026-12-20T10:00:00.000Z'
      let writeDelay = 0
      let rev = 1
      let values: Record<string, unknown> = {}
      const slowSettings = {
        async readRevision() {
          return { revision: rev, values: { ...values } }
        },
        async writeField(_ns: string, field: string, value: unknown) {
          writeDelay += 1
          await new Promise(r => setTimeout(r, writeDelay === 1 ? 30 : 5))
          rev += 1
          values = { ...values, [field]: value }
          return { ok: true as const, revision: rev }
        },
      }
      const svc = createCliLifecycleService({ store: f.store, now, runtimeId: 'local', initialFamilies: ['opencode'], settings: slowSettings })
      await svc.bootstrap()

      const v1 = await svc.verifyPath({ runtimeId: 'local', familyId: 'opencode', mode: 'manual', path: '/opt/opencode-a' })
      const v2 = await svc.verifyPath({ runtimeId: 'local', familyId: 'opencode', mode: 'manual', path: '/opt/opencode-b' })

      const [r1, r2] = await Promise.all([
        svc.editPath({
          opId: 'op-edit-1',
          runtimeId: 'local',
          familyId: 'opencode',
          mode: 'manual',
          path: '/opt/opencode-a',
          fileIdentity: v1.fileIdentity,
          ...(v1.configRevisions === undefined ? {} : { configRevisions: v1.configRevisions }),
          expectedRevision: 1,
          verificationToken: v1.token!,
          namespaceWrites: [{ namespace: 'orkest-runner-local', field: 'cliPaths', value: { opencode: '/opt/opencode-a' } }],
        }),
        svc.editPath({
          opId: 'op-edit-2',
          runtimeId: 'local',
          familyId: 'opencode',
          mode: 'manual',
          path: '/opt/opencode-b',
          fileIdentity: v2.fileIdentity,
          ...(v2.configRevisions === undefined ? {} : { configRevisions: v2.configRevisions }),
          expectedRevision: 1,
          verificationToken: v2.token!,
          namespaceWrites: [{ namespace: 'orkest-runner-local', field: 'cliPaths', value: { opencode: '/opt/opencode-b' } }],
        }),
      ])

      const okCount = [r1, r2].filter(r => r.ok).length
      const conflictCount = [r1, r2].filter(r => !r.ok && r.code === 'revision_conflict').length
      assert.equal(okCount, 1, '并发 editPath 只允许一次成功')
      assert.equal(conflictCount, 1, '另一并发 editPath 必须返回 revision_conflict')
    } finally {
      await f.close()
    }
  })

  it('F055-CODE-010 R2：宿主已写入新路径但回执前崩溃，重启有可写设置时回读并条件 CAS 补偿回原路径', async () => {
    const f = await coreFixture()
    try {
      const now = () => '2026-12-20T10:00:00.000Z'
      let rev = 1
      let values: Record<string, unknown> = { cliPaths: { codex: '/opt/codex-old' } }
      let crashOnWrite = true
      const settings = {
        async readRevision() {
          return { revision: rev, values: structuredClone(values) }
        },
        async writeField(_ns: string, field: string, value: unknown, expectedRevision?: number) {
          if (expectedRevision !== undefined && expectedRevision !== rev) {
            return { ok: false as const, code: 'revision_conflict', reason: '修订冲突' }
          }
          // 模拟宿主实际已落盘新路径，但返回回执前进程崩溃
          const parts = field.split('.')
          const next = structuredClone(values)
          let cur: Record<string, unknown> = next
          for (let i = 0; i < parts.length - 1; i++) {
            const k = parts[i]!
            cur[k] = typeof cur[k] === 'object' && cur[k] !== null ? { ...(cur[k] as Record<string, unknown>) } : {}
            cur = cur[k] as Record<string, unknown>
          }
          cur[parts[parts.length - 1]!] = value
          values = next
          rev += 1
          if (crashOnWrite) {
            crashOnWrite = false
            throw new Error('simulated crash after host settings persisted')
          }
          return { ok: true as const, revision: rev }
        },
      }

      const svc1 = createCliLifecycleService({
        store: f.store, now, runtimeId: 'local', initialFamilies: ['codex'], settings,
      })
      await svc1.bootstrap()
      const v = await svc1.verifyPath({ runtimeId: 'local', familyId: 'codex', mode: 'manual', path: '/opt/codex-new' })
      assert.equal(v.ok, true)

      await assert.rejects(
        () => svc1.editPath({
          opId: 'op-crash-after-host-write',
          runtimeId: 'local',
          familyId: 'codex',
          mode: 'manual',
          path: '/opt/codex-new',
          fileIdentity: v.fileIdentity,
          ...(v.configRevisions === undefined ? {} : { configRevisions: v.configRevisions }),
          expectedRevision: 1,
          verificationToken: v.token!,
        }),
        /simulated crash after host settings persisted/,
      )
      // 宿主已落盘新路径，操作停在 writing_settings
      assert.equal((values['cliPaths'] as Record<string, unknown>)['codex'], '/opt/codex-new')
      assert.equal(f.store.get('cli_operations', 'op-crash-after-host-write')?.stage, 'writing_settings')

      // 重启同一存储并接入同一 settings：必须回读核实并补偿恢复原路径
      const f2 = await f.reopen()
      try {
        const svc2 = createCliLifecycleService({ store: f2.store, now, runtimeId: 'local', settings })
        await svc2.bootstrap()
        assert.equal((values['cliPaths'] as Record<string, unknown>)['codex'], '/opt/codex-old', '重启恢复必须将中断写入的新路径补偿回原路径')
        assert.equal(f2.store.get('cli_operations', 'op-crash-after-host-write')?.stage, 'failed')
        assert.equal(svc2.admission.checkSync('codex').allowed, true)
      } finally {
        await f2.close()
      }
    } finally {
      await f.close()
    }
  })

  it('F055-CODE-010 R2：宿主写入后回执前崩溃且重启无法安全补偿时，必须保持 manual_required 并持续拒派', async () => {
    const f = await coreFixture()
    try {
      const now = () => '2026-12-20T10:00:00.000Z'
      let rev = 1
      let values: Record<string, unknown> = { cliPaths: { codex: '/opt/codex-old' } }
      const crashingSettings = {
        async readRevision() {
          return { revision: rev, values: structuredClone(values) }
        },
        async writeField(_ns: string, _field: string, value: unknown) {
          values = { cliPaths: { codex: value } }
          rev += 1
          throw new Error('crash right after write')
        },
      }

      const svc1 = createCliLifecycleService({
        store: f.store, now, runtimeId: 'local', initialFamilies: ['codex'], settings: crashingSettings,
      })
      await svc1.bootstrap()
      const v = await svc1.verifyPath({ runtimeId: 'local', familyId: 'codex', mode: 'manual', path: '/opt/codex-new' })
      await assert.rejects(
        () => svc1.editPath({
          opId: 'op-crash-unrecoverable',
          runtimeId: 'local',
          familyId: 'codex',
          mode: 'manual',
          path: '/opt/codex-new',
          fileIdentity: v.fileIdentity,
          ...(v.configRevisions === undefined ? {} : { configRevisions: v.configRevisions }),
          expectedRevision: 1,
          verificationToken: v.token!,
        }),
        /crash right after write/,
      )

      // 重启时设置只读锁定（无法补偿恢复），绝不可标 failed 并放行准入
      const lockedSettings = {
        async readRevision() {
          return { revision: rev, values: structuredClone(values) }
        },
        async writeField() {
          return { ok: false as const, code: 'config_locked', reason: '宿主设置只读锁定' }
        },
      }
      const f2 = await f.reopen()
      try {
        const svc2 = createCliLifecycleService({ store: f2.store, now, runtimeId: 'local', settings: lockedSettings })
        await svc2.bootstrap()
        const opAfter = f2.store.get('cli_operations', 'op-crash-unrecoverable')
        assert.equal(opAfter?.stage, 'manual_required', '无法证实完成或安全补偿时绝不可标 failed')
        assert.equal(svc2.admission.checkSync('codex').allowed, false, '未核实/未补偿的配置漂移必须持续拒派')
      } finally {
        await f2.close()
      }
    } finally {
      await f.close()
    }
  })

  it('F055-CODE-010 R3：在线注册核验失败且设置补偿被拒时，操作必须落 manual_required 并在线与重启后持续拒派，直到定向恢复还原', async () => {
    const f = await coreFixture()
    try {
      const now = () => '2026-12-20T10:30:00.000Z'
      let rev = 1
      let values: Record<string, unknown> = { cliPaths: { codex: '/opt/codex-old' } }
      let rejectRollback = true

      const makeSettings = () => ({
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
      })

      const svc1 = createCliLifecycleService({
        store: f.store,
        now,
        runtimeId: 'local',
        initialFamilies: ['codex'],
        settings: makeSettings(),
        verifyRegistered: async () => ({ ok: false, code: 'effective_path_mismatch', reason: '运行时实际路径与提交不符' }),
      })
      await svc1.bootstrap()

      const v = await svc1.verifyPath({ runtimeId: 'local', familyId: 'codex', mode: 'manual', path: '/opt/codex-new' })
      assert.equal(v.ok, true)
      const edited = await svc1.editPath({
        opId: 'op-online-rollback-denied',
        runtimeId: 'local',
        familyId: 'codex',
        mode: 'manual',
        path: '/opt/codex-new',
        fileIdentity: v.fileIdentity,
        ...(v.configRevisions === undefined ? {} : { configRevisions: v.configRevisions }),
        expectedRevision: 1,
        verificationToken: v.token!,
      })
      assert.equal(edited.ok, false)
      assert.equal((values['cliPaths'] as Record<string, unknown>)['codex'], '/opt/codex-new')
      assert.equal(f.store.get('cli_operations', 'op-online-rollback-denied')?.stage, 'manual_required', '在线补偿被拒时绝不可标 failed')
      assert.equal(svc1.admission.checkSync('codex').allowed, false, '在线补偿失败后必须立即保持拒派')

      // 重启时回滚仍被拒：必须保持 manual_required 并继续拒派
      const f2 = await f.reopen()
      try {
        const svc2 = createCliLifecycleService({ store: f2.store, now, runtimeId: 'local', settings: makeSettings() })
        await svc2.bootstrap()
        assert.equal(f2.store.get('cli_operations', 'op-online-rollback-denied')?.stage, 'manual_required')
        assert.equal(svc2.admission.checkSync('codex').allowed, false, '重启后仍未还原时必须继续拒派')

        // 解除回滚限制并执行定向恢复：应将配置安全 CAS 还原回 /opt/codex-old 并恢复准入
        rejectRollback = false
        const rec = await svc2.recoverManifest()
        assert.equal(rec.status, 'ready')
        assert.equal((values['cliPaths'] as Record<string, unknown>)['codex'], '/opt/codex-old', '定向恢复应按修订安全还原回原路径')
        assert.equal(f2.store.get('cli_operations', 'op-online-rollback-denied')?.stage, 'failed')
        assert.equal(svc2.admission.checkSync('codex').allowed, true)
      } finally {
        await f2.close()
      }
    } finally {
      await f.close()
    }
  })

  it('F055-CODE-010 R4：真实 createHostSettingsBridge 在 mutate 成功推进修订后紧随 describe 抛错，新值仍在时绝不可标 failed 或放行', async () => {
    const f = await coreFixture()
    try {
      const now = () => '2026-12-20T15:10:00.000Z'
      let rev = 1
      let values: Record<string, unknown> = { cliPaths: { codex: '/opt/codex-old' } }
      let failDescribe = false
      let rejectCompensate = false

      const hostSettings = {
        writable: true,
        describe() {
          if (failDescribe) throw new Error('host describe transiently unavailable after mutate')
          return [{ ns: 'orkest-runner-local', revision: rev, value: structuredClone(values) }]
        },
        async mutate(_ns: string, ops: readonly ({ readonly op: 'set'; readonly path: readonly string[]; readonly value: unknown } | { readonly op: 'unset'; readonly path: readonly string[] })[], expectedRevision?: number) {
          if (expectedRevision !== undefined && expectedRevision !== rev) {
            const err = new Error('conflict') as Error & { code?: string }
            err.code = 'SETTINGS_CONFLICT'
            throw err
          }
          for (const op of ops) {
            if (op.op === 'set' && op.path.join('.') === 'cliPaths.codex') {
              if (op.value === '/opt/codex-old' && rejectCompensate) throw new Error('compensate rejected')
              values = { cliPaths: { codex: op.value } }
              rev += 1
              // 模拟 mutate 已成功把 /old 改成 /new 并推进修订，紧随其后的 describe 抛错
              if (op.value === '/opt/codex-new') failDescribe = true
            }
          }
        },
      }
      const bridge = createHostSettingsBridge(() => hostSettings)
      const svc = createCliLifecycleService({
        store: f.store,
        now,
        runtimeId: 'local',
        initialFamilies: ['codex'],
        settings: bridge,
      })
      await svc.bootstrap()

      const v = await svc.verifyPath({ runtimeId: 'local', familyId: 'codex', mode: 'manual', path: '/opt/codex-new' })
      assert.equal(v.ok, true)

      const edited = await svc.editPath({
        opId: 'op-r4-describe-throw-after-mutate',
        runtimeId: 'local',
        familyId: 'codex',
        mode: 'manual',
        path: '/opt/codex-new',
        fileIdentity: v.fileIdentity,
        ...(v.configRevisions === undefined ? {} : { configRevisions: v.configRevisions }),
        expectedRevision: 1,
        verificationToken: v.token!,
      })
      assert.equal(edited.ok, false)
      assert.equal((values['cliPaths'] as Record<string, unknown>)['codex'], '/opt/codex-new', '宿主实际已持久化新路径')
      assert.equal(
        f.store.get('cli_operations', 'op-r4-describe-throw-after-mutate')?.stage,
        'manual_required',
        'mutate 成功但回执读取失败、无法证实还原原值时必须落 manual_required，绝不可标 failed',
      )
      assert.equal(svc.admission.checkSync('codex').allowed, false, '新值仍留在宿主且未证实还原时绝不可放行准入')

      // 当 describe 恢复但补偿写入被拒时，定向恢复仍须保持 manual_required 且拒派
      failDescribe = false
      rejectCompensate = true
      await svc.recoverManifest()
      assert.equal((values['cliPaths'] as Record<string, unknown>)['codex'], '/opt/codex-new')
      assert.equal(f.store.get('cli_operations', 'op-r4-describe-throw-after-mutate')?.stage, 'manual_required')
      assert.equal(svc.admission.checkSync('codex').allowed, false)

      // 解除补偿限制后，定向恢复按当前修订安全补偿回 /opt/codex-old 并恢复准入
      rejectCompensate = false
      await svc.recoverManifest()
      assert.equal((values['cliPaths'] as Record<string, unknown>)['codex'], '/opt/codex-old')
      assert.equal(f.store.get('cli_operations', 'op-r4-describe-throw-after-mutate')?.stage, 'failed')
      assert.equal(svc.admission.checkSync('codex').allowed, true)
    } finally {
      await f.close()
    }
  })

  it('F055-CODE-010 R5：本次写入修订 2 后、回读前第三方抢先写入修订 3，绝不可把修订 3 当成本次写入或覆盖第三方设置', async () => {
    const f = await coreFixture()
    try {
      const now = () => '2026-12-21T00:30:00.000Z'
      let rev = 1
      let values: Record<string, unknown> = { cliPaths: { codex: '/opt/codex-old' } }
      let injectThirdPartyAfterNew = true
      const mutateLog: { readonly value: unknown; readonly expectedRevision?: number; readonly resultingRev: number }[] = []

      const hostSettings = {
        writable: true,
        describe() {
          return [{ ns: 'orkest-runner-local', revision: rev, value: structuredClone(values) }]
        },
        async mutate(_ns: string, ops: readonly ({ readonly op: 'set'; readonly path: readonly string[]; readonly value: unknown } | { readonly op: 'unset'; readonly path: readonly string[] })[], expectedRevision?: number) {
          if (expectedRevision !== undefined && expectedRevision !== rev) {
            const err = new Error('conflict') as Error & { code?: string }
            err.code = 'SETTINGS_CONFLICT'
            throw err
          }
          for (const op of ops) {
            if (op.op === 'set' && op.path.join('.') === 'cliPaths.codex') {
              values = { cliPaths: { codex: op.value } }
              rev += 1
              mutateLog.push({ value: op.value, ...(expectedRevision === undefined ? {} : { expectedRevision }), resultingRev: rev })
              // 模拟本次写完修订 2 后、设置桥首次 describe 回读前，另一客户端并发写入 /opt/codex-third-party（修订 3）
              if (op.value === '/opt/codex-new' && injectThirdPartyAfterNew) {
                injectThirdPartyAfterNew = false
                values = { cliPaths: { codex: '/opt/codex-third-party' } }
                rev += 1
              }
            }
          }
        },
      }

      const bridge = createHostSettingsBridge(() => hostSettings)
      const svc = createCliLifecycleService({
        store: f.store,
        now,
        runtimeId: 'local',
        initialFamilies: ['codex'],
        settings: bridge,
      })
      await svc.bootstrap()

      const v = await svc.verifyPath({ runtimeId: 'local', familyId: 'codex', mode: 'manual', path: '/opt/codex-new' })
      assert.equal(v.ok, true)

      const edited = await svc.editPath({
        opId: 'op-r5-third-party-overwrite',
        runtimeId: 'local',
        familyId: 'codex',
        mode: 'manual',
        path: '/opt/codex-new',
        fileIdentity: v.fileIdentity,
        ...(v.configRevisions === undefined ? {} : { configRevisions: v.configRevisions }),
        expectedRevision: 1,
        verificationToken: v.token!,
      })
      assert.equal(edited.ok, false)
      assert.equal(rev, 3, '绝不可写入修订 4 覆盖第三方设置')
      assert.equal(mutateLog.length, 1, '检测到第三方并发写入后，补偿阶段不得再发起任何 mutate')
      assert.equal(
        (values['cliPaths'] as Record<string, unknown>)['codex'],
        '/opt/codex-third-party',
        '必须完整保留其他客户端写入的 /opt/codex-third-party',
      )
      assert.equal(
        f.store.get('cli_operations', 'op-r5-third-party-overwrite')?.stage,
        'manual_required',
        '无法证实归属且保留第三方写入时必须落 manual_required',
      )
      assert.equal(svc.admission.checkSync('codex').allowed, false, '存在未决配置冲突时必须保持拒派')
    } finally {
      await f.close()
    }
  })
})
