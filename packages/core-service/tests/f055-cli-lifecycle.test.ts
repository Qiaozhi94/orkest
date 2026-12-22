/**
 * F055 T005 / T006（AC-003 / AC-004 / AC-005；DR-001 / IR-001）：
 * Core CLI 生命周期与宿主契约全覆盖集成测试。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { TaskService, createCliLifecycleService } from '../src/logic.ts'
import type { CredentialCleanerPort, SettingsBridgePort } from '../src/logic.ts'
import { coreFixture } from './support/core.ts'
import { CODEX, DEFAULT_FACTS, dispatchHarness } from './support/dispatch-harness.ts'

test('F055 T005/T006：旧 profile 一次性初始化建清单；清单校验和损坏或家族缺失时冻结全部准入并可诊断恢复', async () => {
  const f = await coreFixture()
  try {
    const svc = createCliLifecycleService({
      store: f.store, now: f.now, runtimeId: 'local', initialFamilies: ['codex', 'dsh-native'],
      initialAccounts: [{ familyId: 'codex', accountId: 'default', executorId: 'codex', profileName: '主号', deployment: 'cloud' }],
    })
    assert.equal((await svc.bootstrap()).status, 'ready')
    assert.equal(svc.admission.checkSync('codex').allowed, true)

    // 破坏校验和 → 重开实例启动前检测立即冻结全部准入
    const m = f.store.get('cli_manifest', 'default')!
    await f.store.put('cli_manifest', { ...m, checksum: 'tampered_checksum' })
    const f2 = await f.reopen()
    try {
      const svc2 = createCliLifecycleService({ store: f2.store, now: f2.now, runtimeId: 'local' })
      const boot2 = await svc2.bootstrap()
      assert.equal(boot2.status, 'corrupted')
      assert.equal(svc2.admission.checkSync('codex').allowed, false)
      assert.equal(svc2.admission.checkSync('codex').code, 'management_corrupted')
      assert.equal(svc2.snapshot().families[0]?.actions.toggle_family.allowed, false)
      assert.equal(svc2.snapshot().families[0]?.actions.recheck.allowed, true)
      // 显式恢复清单后重新开放准入
      assert.equal((await svc2.recoverManifest()).status, 'ready')
      assert.equal(svc2.admission.checkSync('codex').allowed, true)
    } finally {
      await f2.close()
    }
  } finally {
    await f.close()
  }
})

test('F055 T005/T006：严格手选路径核验、输入变化失效、跨命名空间失败条件 CAS 补偿（不覆盖第三方）与同 opId 幂等重放', async () => {
  const f = await coreFixture()
  try {
    const nsState = new Map<string, { revision: number; values: Record<string, unknown> }>([
      ['orkest-runner-local', { revision: 1, values: { 'cliPaths.opencode': '/old/opencode' } }],
      ['orkest-executor-opencode', { revision: 2, values: { enabled: false } }],
    ])
    let failSecond = true
    const settings: SettingsBridgePort = {
      async readRevision(ns) {
        const cur = nsState.get(ns)!
        return { revision: cur.revision, values: { ...cur.values } }
      },
      async writeField(ns, field, value, expectedRevision) {
        const cur = nsState.get(ns)!
        if (expectedRevision !== undefined && cur.revision !== expectedRevision) return { ok: false, code: 'conflict', reason: '修订冲突' }
        if (ns === 'orkest-executor-opencode' && failSecond) return { ok: false, code: 'overlay', reason: '覆盖层只读' }
        cur.revision += 1
        cur.values[field] = value
        return { ok: true, revision: cur.revision }
      },
    }
    const svc = createCliLifecycleService({
      store: f.store, now: f.now, runtimeId: 'local', initialFamilies: ['dsh-native'], settings,
      pathVerifier: {
        verify: async input => ({ ok: true, mode: input.mode, familyId: input.familyId, resolvedPath: input.path ?? '/usr/bin/opencode', canonicalPath: '/usr/bin/opencode', fileIdentity: 'dev1:ino99', version: '2.1.1' }),
      },
    })
    await svc.bootstrap()

    const v = await svc.verifyPath({ runtimeId: 'local', familyId: 'opencode', mode: 'manual', path: '/usr/bin/opencode', profileName: '研发号', configRevisions: { 'orkest-runner-local': 1 } })
    assert.equal(v.ok, true)
    assert.ok(v.token)

    // 修改 Profile 名后旧核验 token 立即失效
    const stale = await svc.attachFamily({ opId: 'op-stale', runtimeId: 'local', familyId: 'opencode', mode: 'manual', path: '/usr/bin/opencode', fileIdentity: 'dev1:ino99', profileName: '改了名字', verificationToken: v.token!, configRevisions: { 'orkest-runner-local': 1 } })
    assert.equal(stale.ok, false)
    assert.equal(stale.code, 'verification_stale')

    // 第二命名空间写入失败 → 自动 CAS 补偿回滚第一命名空间为旧值，旧配置不变
    const failed = await svc.attachFamily({
      opId: 'op-fail', runtimeId: 'local', familyId: 'opencode', mode: 'manual', path: '/usr/bin/opencode', fileIdentity: 'dev1:ino99', profileName: '研发号', verificationToken: v.token!, configRevisions: { 'orkest-runner-local': 1 },
      namespaceWrites: [
        { namespace: 'orkest-runner-local', field: 'cliPaths.opencode', value: '/usr/bin/opencode', baselineRevision: 1 },
        { namespace: 'orkest-executor-opencode', field: 'enabled', value: true, baselineRevision: 2 },
      ],
    })
    assert.equal(failed.ok, false)
    assert.equal(nsState.get('orkest-runner-local')?.values['cliPaths.opencode'], '/old/opencode', '失败必须回滚第一命名空间')

    // 恢复可写后成功接入，且同 opId 重放直接返回原结果
    failSecond = false
    const rev1 = nsState.get('orkest-runner-local')!.revision
    const v2 = await svc.verifyPath({ runtimeId: 'local', familyId: 'opencode', mode: 'manual', path: '/usr/bin/opencode', profileName: '研发号', configRevisions: { 'orkest-runner-local': rev1 } })
    const ok = await svc.attachFamily({
      opId: 'op-ok', runtimeId: 'local', familyId: 'opencode', mode: 'manual', path: '/usr/bin/opencode', fileIdentity: 'dev1:ino99', profileName: '研发号', verificationToken: v2.token!, configRevisions: { 'orkest-runner-local': rev1 },
      namespaceWrites: [
        { namespace: 'orkest-runner-local', field: 'cliPaths.opencode', value: '/usr/bin/opencode', baselineRevision: rev1 },
        { namespace: 'orkest-executor-opencode', field: 'enabled', value: true, baselineRevision: 2 },
      ],
    })
    assert.equal(ok.ok, true)
    const replayed = await svc.attachFamily({
      opId: 'op-ok', runtimeId: 'local', familyId: 'opencode', mode: 'manual', path: '/usr/bin/opencode', fileIdentity: 'dev1:ino99', profileName: '研发号', verificationToken: v2.token!, configRevisions: { 'orkest-runner-local': rev1 },
    })
    assert.equal(replayed.ok, true)
    assert.equal(replayed.replayed, true)
  } finally {
    await f.close()
  }
})

test('F055 T005/T006：原生拒绝移除、三类权限隔离、draining 未知 2→1 仍拒清除、已放弃退出等待、取消竞态与恢复原状态', async () => {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  try {
    let cleanCount = 0
    const cleaner: CredentialCleanerPort = {
      revokeAndVerify: async () => { cleanCount++; return { outcome: 'verified_signed_out', reason: '已确认退出', checkedAt: h.f.now() } },
    }
    const svc = createCliLifecycleService({
      store: h.f.store, now: h.f.now, runtimeId: 'local', initialFamilies: ['codex', 'dsh-native'],
      initialAccounts: [{ familyId: 'codex', accountId: 'default', executorId: 'codex', profileName: '主号', bindingStamp: 'stamp-1' }],
      cleaner,
    })
    await svc.bootstrap()

    // 原生拒绝移除；readonly 拒绝预览；config_locked 禁止改路径但放行停启用
    assert.equal((await svc.previewRemoveFamily({ familyId: 'dsh-native' })).code, 'native_unsupported')
    assert.equal((await svc.previewRemoveFamily({ familyId: 'codex', accessMode: 'readonly' })).code, 'readonly')
    assert.equal(svc.snapshot('config_locked').families.find(x => x.familyId === 'codex')?.actions.edit_path.allowed, false)
    assert.equal(svc.snapshot('config_locked').families.find(x => x.familyId === 'codex')?.actions.login_account.allowed, true)

    // 先停用：保留登录，拦截新派工但放行原在途控制
    const dis = await svc.toggleFamily({ familyId: 'codex', enabled: false })
    assert.equal(dis.ok, true)
    assert.equal(svc.admission.checkSync('codex').code, 'family_disabled')
    assert.equal(svc.admission.checkControlSync({ executorId: 'codex' }).allowed, true)
    await svc.toggleFamily({ familyId: 'codex', enabled: true })

    // 制造 3 个任务上并发的 2 条未决执行（unknown）+ 1 条已放弃派工（failed 但执行仍 unknown）
    const tasks = new TaskService(h.f)
    const r2 = (await tasks.createTask({ goal: '任务二', idempotencyKey: 'k-2' })).room
    const r3 = (await tasks.createTask({ goal: '任务三', idempotencyKey: 'k-3' })).room
    const d1 = await h.dispatched('m-1', '任务一', [CODEX.comboRef])
    const s2 = await h.dispatch.send({ roomId: r2.room_id, clientMessageId: 'm-2', body: '任务二', mentions: [{ comboRef: CODEX.comboRef }], mode: 'implement' })
    const s3 = await h.dispatch.send({ roomId: r3.room_id, clientMessageId: 'm-3', body: '将放弃', mentions: [{ comboRef: CODEX.comboRef }], mode: 'implement' })
    assert.ok(s2.ok && s3.ok)
    await h.elapse()
    const execs = h.f.store.list('executions')
    const d2Exec = execs.find(e => e.dispatch_id === s2.dispatches[0]!.dispatch_id)!
    const d3Exec = execs.find(e => e.dispatch_id === s3.dispatches[0]!.dispatch_id)!
    for (const ex of [h.f.store.get('executions', d1.executionId)!, d2Exec, d3Exec]) {
      await h.f.store.put('executions', { ...ex, observed_state: 'unknown' })
    }
    const dsp3 = h.f.store.get('dispatches', s3.dispatches[0]!.dispatch_id)!
    await h.f.store.put('dispatches', { ...dsp3, state: 'failed', settled_at: h.f.now() })

    // 发起二次确认移除：已放弃 d3 不在阻塞清单，仅 d1/d2 两项
    const prev = await svc.previewRemoveFamily({ familyId: 'codex' })
    assert.equal(prev.ok, true)
    assert.equal(prev.preview!.blockers.length, 2)
    const conf = await svc.confirmRemoveFamily({ opId: 'rm-1', familyId: 'codex', expectedRevision: prev.preview!.expectedRevision, previewDigest: prev.preview!.previewDigest })
    assert.equal(conf.ok, true)
    assert.equal(conf.family?.state, 'draining')
    assert.equal(cleanCount, 0)
    // draining 期间拒绝新占位
    assert.equal((await svc.admission.acquire({ executorId: 'codex', kind: 'dispatch' })).ok, false)

    // 未知执行从 2 项降到 1 项仍保持 draining、绝不提前清除
    await h.f.store.put('executions', { ...h.f.store.get('executions', d1.executionId)!, observed_state: 'completed' })
    const mid = await svc.advanceRemoveFamily({ familyId: 'codex' })
    assert.equal(mid.family?.state, 'draining')
    assert.equal(mid.blockers?.length, 1)
    assert.equal(cleanCount, 0)

    // 取消退役恢复原状态（attached），且仍可正常派工
    const cancel = await svc.cancelRemoveFamily({ familyId: 'codex' })
    assert.equal(cancel.ok, true)
    assert.equal(cancel.family?.state, 'attached')
    assert.equal(svc.admission.checkSync('codex').allowed, true)
  } finally {
    await h.f.close()
  }
})

test('F055 T005/T006：未知退出拒标 removed、目标换绑停清、加回逐账号跨重启重登、单账号退出回执阻塞整套退役并按原 ID 恢复', async () => {
  const f = await coreFixture()
  try {
    let outcome: 'unknown' | 'verified_signed_out' = 'unknown'
    let liveStampA = 'stamp-a-1'
    const cleaner: CredentialCleanerPort = {
      readBindingStamp: async acc => (acc.account_id === 'a' ? liveStampA : 'stamp-b-1'),
      revokeAndVerify: async () => ({ outcome, reason: outcome === 'unknown' ? '无法确认退出' : '明确登出', checkedAt: f.now() }),
    }
    const svc = createCliLifecycleService({
      store: f.store, now: f.now, runtimeId: 'local', initialFamilies: ['codex'],
      initialAccounts: [
        { familyId: 'codex', accountId: 'a', executorId: 'codex', profileName: '中文工作号', bindingDir: '/home/a', bindingStamp: 'stamp-a-1' },
        { familyId: 'codex', accountId: 'b', executorId: 'codex-b', profileName: '中文工作号', bindingDir: '/home/b', bindingStamp: 'stamp-b-1' },
      ],
      cleaner,
    })
    await svc.bootstrap()

    // 中文同名改名不改变稳定 ID
    assert.equal((await svc.renameAccount({ familyId: 'codex', accountId: 'b', profileName: '备用研发号' })).account?.account_id, 'b')

    // 移除单账号 b 并等待进程退出：退出前禁止恢复，且阻塞同家族整套退役
    assert.equal((await svc.removeAccount({ familyId: 'codex', accountId: 'b', waitProcessExit: true })).ok, true)
    assert.equal((await svc.restoreAccount({ familyId: 'codex', accountId: 'b' })).code, 'account_exiting')
    const p1 = await svc.previewRemoveFamily({ familyId: 'codex' })
    assert.ok(p1.preview!.blockers.some(b => b.kind === 'account_exiting' && b.accountId === 'b'))
    const c1 = await svc.confirmRemoveFamily({ opId: 'rm-exit', familyId: 'codex', expectedRevision: p1.preview!.expectedRevision, previewDigest: p1.preview!.previewDigest })
    assert.equal(c1.family?.state, 'draining')

    // 收到账号 b 进程退出回执 → 推进到 cleaning_credentials；此时 outcome=unknown 绝不标为 removed
    await svc.markAccountExited({ familyId: 'codex', accountId: 'b' })
    const rUnknown = await svc.advanceRemoveFamily({ familyId: 'codex' })
    assert.equal(rUnknown.ok, false)
    assert.equal(rUnknown.family?.state, 'cleaning_credentials')
    // 清除阶段禁止取消、停启用与改路径
    assert.equal((await svc.cancelRemoveFamily({ familyId: 'codex' })).code, 'phase_blocked')
    assert.equal((await svc.toggleFamily({ familyId: 'codex', enabled: true })).code, 'phase_blocked')

    // 清除中途目标 a 换绑 → target_changed 暂停，旧确认失效禁止直接重试
    liveStampA = 'stamp-a-changed'
    const rChanged = await svc.retryRemoveFamily({ familyId: 'codex' })
    assert.equal(rChanged.code, 'target_changed')
    assert.equal(rChanged.family?.state, 'cleaning_credentials')
    assert.equal((await svc.retryRemoveFamily({ familyId: 'codex' })).code, 'target_changed')

    // 重新预览并以新绑定确认，返回肯定退出 → 落盘 removed 墓碑
    liveStampA = 'stamp-a-1'
    outcome = 'verified_signed_out'
    const p2 = await svc.previewRemoveFamily({ familyId: 'codex' })
    assert.equal(p2.ok, true)
    const rDone = await svc.confirmRemoveFamily({
      opId: 'rm-exit-reconfirm',
      familyId: 'codex',
      expectedRevision: p2.preview!.expectedRevision,
      previewDigest: p2.preview!.previewDigest,
    })
    assert.equal(rDone.ok, true)
    assert.equal(rDone.family?.state, 'removed')

    // 模拟重启：墓碑不自动回流；显式加回后世代+1，两个账号均进入待重新授权，且单账号解锁不影响另一账号
    const f2 = await f.reopen()
    try {
      const svc2 = createCliLifecycleService({ store: f2.store, now: f2.now, runtimeId: 'local' })
      assert.equal((await svc2.bootstrap()).status, 'ready')
      assert.equal(svc2.snapshot().families.find(x => x.familyId === 'codex')?.state, 'removed')

      const v = await svc2.verifyPath({ runtimeId: 'local', familyId: 'codex', mode: 'auto', profileName: '主号' })
      const readd = await svc2.attachFamily({ opId: 'readd-1', runtimeId: 'local', familyId: 'codex', mode: 'auto', profileName: '主号', verificationToken: v.token! })
      assert.equal(readd.ok, true)
      assert.equal(readd.family?.generation, 2)
      assert.equal(svc2.admission.checkSync('codex').code, 'account_reauth_required')

      // 旧代次授权证据不能解锁
      assert.equal((await svc2.confirmAccountReauth({ familyId: 'codex', accountId: 'a', generation: 1, evidenceRef: 'old' })).code, 'stale_auth_evidence')
      // 按本轮代次 2 解锁账号 a，仅 a 恢复；账号 b 恢复登记后仍须本轮新授权
      assert.equal((await svc2.confirmAccountReauth({ familyId: 'codex', accountId: 'a', generation: 2, evidenceRef: 'auth-a-g2' })).ok, true)
      assert.equal(svc2.admission.checkSync('codex').allowed, true)
      assert.equal((await svc2.restoreAccount({ familyId: 'codex', accountId: 'b' })).ok, true)
      assert.equal(svc2.admission.checkSync('codex-b').code, 'account_reauth_required', '家族退役后按原 ID 恢复单账号仍须本轮新授权')
      assert.equal((await svc2.confirmAccountReauth({ familyId: 'codex', accountId: 'b', generation: 2, evidenceRef: 'auth-b-g2' })).ok, true)
      assert.equal(svc2.admission.checkSync('codex-b').allowed, true)
    } finally {
      await f2.close()
    }
  } finally {
    await f.close()
  }
})
