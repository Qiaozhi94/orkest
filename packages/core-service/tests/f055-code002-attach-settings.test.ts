/**
 * F055-CODE-002 回归测试：
 * 1. 核验后删除或替换可执行文件，提交必须实时复核并拒绝（verification_stale），绝不报告 attached；
 * 2. 添加与改路径自动写入宿主执行器设置（orkest-runner-local.cliPaths.<familyId>）并核实执行器注册，未注册时回滚并拒绝；
 * 3. editPath 修改路径更新实际生效设置并严格保留原账号 ID。
 */

import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { createCliLifecycleService } from '../src/cli-lifecycle-service.ts'
import { createExecutorRegistrationVerifier } from '../src/cli-host-bridge.ts'
import { createLocalPathVerifier } from '../src/cli-path-verifier.ts'
import type { SettingsBridgePort } from '../src/cli-attach-flow.ts'
import type { ExecutorService, RuntimeInfo, RuntimeService } from '@qiaozhi/orkest-contracts'
import { coreFixture } from './support/core.ts'

function makeFakeBin(dir: string, name: string, body = '#!/bin/sh\necho "1.2.3"\n'): string {
  const file = join(dir, name)
  writeFileSync(file, body, 'utf8')
  chmodSync(file, 0o755)
  return file
}

function makeMemorySettings(initial: Record<string, Record<string, unknown>> = {}): {
  readonly bridge: SettingsBridgePort
  readonly state: Record<string, { revision: number; values: Record<string, unknown> }>
} {
  const state: Record<string, { revision: number; values: Record<string, unknown> }> = {}
  for (const [ns, values] of Object.entries(initial)) state[ns] = { revision: 1, values: structuredClone(values) }
  const setByPath = (obj: Record<string, unknown>, path: readonly string[], value: unknown): Record<string, unknown> => {
    const out = structuredClone(obj)
    let cur: Record<string, unknown> = out
    for (let i = 0; i < path.length - 1; i++) {
      const k = path[i]!
      const next = cur[k]
      cur[k] = typeof next === 'object' && next !== null && !Array.isArray(next) ? { ...(next as Record<string, unknown>) } : {}
      cur = cur[k] as Record<string, unknown>
    }
    const last = path[path.length - 1]!
    if (value === undefined) delete cur[last]
    else cur[last] = value
    return out
  }
  const bridge: SettingsBridgePort = {
    async readRevision(namespace) {
      const entry = state[namespace]
      if (entry === undefined) throw new Error(`missing namespace ${namespace}`)
      return { revision: entry.revision, values: structuredClone(entry.values) }
    },
    async writeField(namespace, field, value, expectedRevision) {
      const entry = state[namespace]
      if (entry === undefined) return { ok: false, code: 'unavailable', reason: `命名空间 ${namespace} 不存在` }
      if (expectedRevision !== undefined && entry.revision !== expectedRevision) {
        return { ok: false, code: 'revision_conflict', reason: '修订冲突' }
      }
      entry.values = setByPath(entry.values, field.split('.'), value)
      entry.revision += 1
      return { ok: true, revision: entry.revision }
    },
  }
  return { bridge, state }
}

describe('F055-CODE-002：添加与改路径实时复核文件、写入执行器设置与核实注册', () => {
  it('核验后删除目标文件再提交，必须实时复核并拒绝（verification_stale）', async () => {
    const f = await coreFixture()
    const dir = mkdtempSync(join(tmpdir(), 'orkest-code002-'))
    try {
      const bin = makeFakeBin(dir, 'opencode')
      const svc = createCliLifecycleService({
        store: f.store,
        now: () => '2026-12-20T10:00:00.000Z',
        runtimeId: 'local',
        pathVerifier: createLocalPathVerifier(),
      })
      await svc.bootstrap()

      const verified = await svc.verifyPath({ runtimeId: 'local', familyId: 'opencode', mode: 'manual', path: bin, profileName: '主号' })
      assert.equal(verified.ok, true)

      // 核验完成后删除文件
      unlinkSync(bin)

      const res = await svc.attachFamily({
        opId: 'op-deleted-bin',
        runtimeId: 'local',
        familyId: 'opencode',
        mode: 'manual',
        path: bin,
        fileIdentity: verified.fileIdentity,
        profileName: '主号',
        verificationToken: verified.token!,
      })
      assert.equal(res.ok, false, '文件已删除时绝不可返回 ok: true')
      assert.equal(res.code, 'verification_stale')
      assert.equal(f.store.get('cli_lifecycle', 'opencode'), undefined)
    } finally {
      rmSync(dir, { recursive: true, force: true })
      await f.close()
    }
  })

  it('核验后篡改/替换文件导致 fileIdentity 变更，提交必须拒绝', async () => {
    const f = await coreFixture()
    const dir = mkdtempSync(join(tmpdir(), 'orkest-code002-'))
    try {
      const bin = makeFakeBin(dir, 'opencode')
      const svc = createCliLifecycleService({
        store: f.store,
        now: () => '2026-12-20T10:00:00.000Z',
        runtimeId: 'local',
        pathVerifier: createLocalPathVerifier(),
      })
      await svc.bootstrap()

      const verified = await svc.verifyPath({ runtimeId: 'local', familyId: 'opencode', mode: 'manual', path: bin, profileName: '主号' })
      assert.equal(verified.ok, true)

      // 替换内容改变文件大小与身份
      writeFileSync(bin, '#!/bin/sh\necho "9.9.9-replaced-binary-payload"\n', 'utf8')
      chmodSync(bin, 0o755)

      const res = await svc.attachFamily({
        opId: 'op-replaced-bin',
        runtimeId: 'local',
        familyId: 'opencode',
        mode: 'manual',
        path: bin,
        fileIdentity: verified.fileIdentity,
        profileName: '主号',
        verificationToken: verified.token!,
      })
      assert.equal(res.ok, false)
      assert.equal(res.code, 'verification_stale')
    } finally {
      rmSync(dir, { recursive: true, force: true })
      await f.close()
    }
  })

  it('手选路径添加自动写入 orkest-runner-local.cliPaths 并核实执行器注册；未注册时回滚并拒绝', async () => {
    const f = await coreFixture()
    const dir = mkdtempSync(join(tmpdir(), 'orkest-code002-'))
    try {
      const bin = makeFakeBin(dir, 'opencode')
      const { bridge, state } = makeMemorySettings({ 'orkest-runner-local': { cliPaths: {} } })
      let registered = false
      const svc = createCliLifecycleService({
        store: f.store,
        now: () => '2026-12-20T10:00:00.000Z',
        runtimeId: 'local',
        pathVerifier: createLocalPathVerifier(),
        settings: bridge,
        verifyRegistered: async familyId => registered ? { ok: true } : { ok: false, reason: `${familyId} 插件未在注册表启用` },
      })
      await svc.bootstrap()

      const v1 = await svc.verifyPath({ runtimeId: 'local', familyId: 'opencode', mode: 'manual', path: bin, profileName: '主号' })
      assert.equal(v1.ok, true)

      // 注册表无此执行器时，提交必须失败并回滚 cliPaths
      const denied = await svc.attachFamily({
        opId: 'op-unregistered',
        runtimeId: 'local',
        familyId: 'opencode',
        mode: 'manual',
        path: bin,
        fileIdentity: v1.fileIdentity,
        ...(v1.configRevisions === undefined ? {} : { configRevisions: v1.configRevisions }),
        profileName: '主号',
        verificationToken: v1.token!,
      })
      assert.equal(denied.ok, false)
      assert.equal(denied.code, 'plugin_missing')
      assert.equal((state['orkest-runner-local']!.values['cliPaths'] as Record<string, unknown>)['opencode'], undefined)

      // 启用注册后重新核验并提交，应写入 cliPaths 并成功 attached
      registered = true
      const v2 = await svc.verifyPath({ runtimeId: 'local', familyId: 'opencode', mode: 'manual', path: bin, profileName: '主号' })
      assert.equal(v2.ok, true)
      const ok = await svc.attachFamily({
        opId: 'op-registered',
        runtimeId: 'local',
        familyId: 'opencode',
        mode: 'manual',
        path: bin,
        fileIdentity: v2.fileIdentity,
        ...(v2.configRevisions === undefined ? {} : { configRevisions: v2.configRevisions }),
        profileName: '主号',
        verificationToken: v2.token!,
      })
      assert.equal(ok.ok, true)
      assert.equal((state['orkest-runner-local']!.values['cliPaths'] as Record<string, unknown>)['opencode'], bin)
    } finally {
      rmSync(dir, { recursive: true, force: true })
      await f.close()
    }
  })

  it('editPath 更新实际生效的 cliPaths 设置并严格保持原账号 ID 不变', async () => {
    const f = await coreFixture()
    const dir = mkdtempSync(join(tmpdir(), 'orkest-code002-'))
    try {
      const binA = makeFakeBin(dir, 'codex-a')
      const binB = makeFakeBin(dir, 'codex-b')
      const { bridge, state } = makeMemorySettings({ 'orkest-runner-local': { cliPaths: { codex: binA } } })
      const svc = createCliLifecycleService({
        store: f.store,
        now: () => '2026-12-20T10:00:00.000Z',
        runtimeId: 'local',
        initialFamilies: ['codex'],
        initialAccounts: [
          { familyId: 'codex', accountId: 'acc-work', executorId: 'codex-work', profileName: '工作号' },
          { familyId: 'codex', accountId: 'acc-home', executorId: 'codex-home', profileName: '个人号' },
        ],
        pathVerifier: createLocalPathVerifier(),
        settings: bridge,
        verifyRegistered: async () => ({ ok: true }),
      })
      await svc.bootstrap()

      const v = await svc.verifyPath({ runtimeId: 'local', familyId: 'codex', mode: 'manual', path: binB })
      assert.equal(v.ok, true)

      const edited = await svc.editPath({
        opId: 'op-edit-codex',
        runtimeId: 'local',
        familyId: 'codex',
        mode: 'manual',
        path: binB,
        fileIdentity: v.fileIdentity,
        ...(v.configRevisions === undefined ? {} : { configRevisions: v.configRevisions }),
        expectedRevision: 1,
        verificationToken: v.token!,
      })
      assert.equal(edited.ok, true)
      assert.equal((state['orkest-runner-local']!.values['cliPaths'] as Record<string, unknown>)['codex'], binB)
      const accIds = f.store.list('cli_accounts').filter(a => a.family_id === 'codex').map(a => a.account_id).sort()
      assert.deepEqual(accIds, ['acc-home', 'acc-work'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
      await f.close()
    }
  })

  it('F055-CODE-002 R2：设置命名空间不可读时，编辑路径必须拒绝而非零写入成功', async () => {
    const f = await coreFixture()
    const dir = mkdtempSync(join(tmpdir(), 'orkest-code002-r2-'))
    try {
      const bin = makeFakeBin(dir, 'codex-new')
      const brokenSettings: SettingsBridgePort = {
        async readRevision() { throw new Error('settings service offline') },
        async writeField() { return { ok: false, code: 'unavailable', reason: 'offline' } },
      }
      const svc = createCliLifecycleService({
        store: f.store,
        now: () => '2026-12-20T10:00:00.000Z',
        runtimeId: 'local',
        initialFamilies: ['codex'],
        pathVerifier: createLocalPathVerifier(),
        settings: brokenSettings,
        verifyRegistered: async () => ({ ok: true }),
      })
      await svc.bootstrap()

      const v = await svc.verifyPath({ runtimeId: 'local', familyId: 'codex', mode: 'manual', path: bin })
      assert.equal(v.ok, true)
      const edited = await svc.editPath({
        opId: 'op-edit-broken-settings',
        runtimeId: 'local',
        familyId: 'codex',
        mode: 'manual',
        path: bin,
        fileIdentity: v.fileIdentity,
        ...(v.configRevisions === undefined ? {} : { configRevisions: v.configRevisions }),
        expectedRevision: 1,
        verificationToken: v.token!,
      })
      assert.equal(edited.ok, false, '设置不可读时绝不可零写入成功')
      assert.equal(edited.code, 'settings_unavailable')
    } finally {
      rmSync(dir, { recursive: true, force: true })
      await f.close()
    }
  })

  it('F055-CODE-002 R2：运行时探测返回旧路径或不兼容版本时必须拒绝并回滚设置', async () => {
    const f = await coreFixture()
    const dir = mkdtempSync(join(tmpdir(), 'orkest-code002-r2-'))
    try {
      const binOld = makeFakeBin(dir, 'codex-old')
      const binNew = makeFakeBin(dir, 'codex-new')
      const { bridge, state } = makeMemorySettings({ 'orkest-runner-local': { cliPaths: { codex: binOld } } })

      let probeResult: RuntimeInfo = {
        runtimeId: 'local',
        hostname: 'test-host',
        kind: 'local',
        state: 'online',
        observedAt: Date.now(),
        adapters: [{ executorId: 'codex', runtimeId: 'local', state: 'online', cliPath: binOld, cliVersion: '1.2.3', observedAt: Date.now() }],
      }
      const fakeExecutors = {
        list: async () => [{ descriptor: { id: 'codex', name: 'Codex' }, registration: 1 }],
      } as unknown as ExecutorService
      const fakeRuntimes = {
        local: async () => probeResult,
      } as unknown as RuntimeService

      const svc = createCliLifecycleService({
        store: f.store,
        now: () => '2026-12-20T10:00:00.000Z',
        runtimeId: 'local',
        initialFamilies: ['codex'],
        pathVerifier: createLocalPathVerifier(),
        settings: bridge,
        verifyRegistered: createExecutorRegistrationVerifier(fakeExecutors, fakeRuntimes),
      })
      await svc.bootstrap()

      // 场景 1：实际生效路径仍为 binOld，与提交的 binNew 不符 → 拒绝并回滚
      const v1 = await svc.verifyPath({ runtimeId: 'local', familyId: 'codex', mode: 'manual', path: binNew })
      assert.equal(v1.ok, true)
      const resMismatch = await svc.editPath({
        opId: 'op-edit-path-mismatch',
        runtimeId: 'local',
        familyId: 'codex',
        mode: 'manual',
        path: binNew,
        fileIdentity: v1.fileIdentity,
        ...(v1.configRevisions === undefined ? {} : { configRevisions: v1.configRevisions }),
        expectedRevision: 1,
        verificationToken: v1.token!,
      })
      assert.equal(resMismatch.ok, false, '运行时实际路径与提交不符时绝不可成功')
      assert.equal(resMismatch.code, 'effective_path_mismatch')
      assert.equal((state['orkest-runner-local']!.values['cliPaths'] as Record<string, unknown>)['codex'], binOld, '失败必须回滚回旧路径')

      // 场景 2：路径一致但适配器上报版本不兼容告警 → 拒绝并回滚
      probeResult = {
        ...probeResult,
        adapters: [{ executorId: 'codex', runtimeId: 'local', state: 'online', cliPath: binNew, cliVersion: '0.1.0', versionWarning: '版本 0.1.0 低于最低兼容要求', observedAt: Date.now() }],
      }
      const v2 = await svc.verifyPath({ runtimeId: 'local', familyId: 'codex', mode: 'manual', path: binNew })
      assert.equal(v2.ok, true)
      const resIncompat = await svc.editPath({
        opId: 'op-edit-incompat-ver',
        runtimeId: 'local',
        familyId: 'codex',
        mode: 'manual',
        path: binNew,
        fileIdentity: v2.fileIdentity,
        ...(v2.configRevisions === undefined ? {} : { configRevisions: v2.configRevisions }),
        expectedRevision: 1,
        verificationToken: v2.token!,
      })
      assert.equal(resIncompat.ok, false, '不兼容版本绝不可提交成功')
      assert.equal(resIncompat.code, 'incompatible_version')
      assert.equal((state['orkest-runner-local']!.values['cliPaths'] as Record<string, unknown>)['codex'], binOld)
    } finally {
      rmSync(dir, { recursive: true, force: true })
      await f.close()
    }
  })

  it('F055-CODE-002 R2：核验路径捕获设置修订后若发生并发配置修改，旧核验提交必须拒绝', async () => {
    const f = await coreFixture()
    const dir = mkdtempSync(join(tmpdir(), 'orkest-code002-r2-'))
    try {
      const binA = makeFakeBin(dir, 'codex-a')
      const binB = makeFakeBin(dir, 'codex-b')
      const { bridge, state } = makeMemorySettings({ 'orkest-runner-local': { cliPaths: { codex: binA } } })
      const svc = createCliLifecycleService({
        store: f.store,
        now: () => '2026-12-20T10:00:00.000Z',
        runtimeId: 'local',
        initialFamilies: ['codex'],
        pathVerifier: createLocalPathVerifier(),
        settings: bridge,
        verifyRegistered: async () => ({ ok: true }),
      })
      await svc.bootstrap()

      const v = await svc.verifyPath({ runtimeId: 'local', familyId: 'codex', mode: 'manual', path: binB })
      assert.equal(v.ok, true)
      assert.equal(v.configRevisions?.['orkest-runner-local'], 1, '核验阶段必须捕获宿主设置修订')

      // 核验后宿主设置被并发修改
      await bridge.writeField('orkest-runner-local', 'cliPaths.other', '/tmp/other', 1)
      assert.equal(state['orkest-runner-local']!.revision, 2)

      const edited = await svc.editPath({
        opId: 'op-edit-concurrent-cfg',
        runtimeId: 'local',
        familyId: 'codex',
        mode: 'manual',
        path: binB,
        fileIdentity: v.fileIdentity,
        configRevisions: v.configRevisions,
        expectedRevision: 1,
        verificationToken: v.token!,
      })
      assert.equal(edited.ok, false, '核验后宿主设置并发变化必须拒绝提交')
      assert.equal(edited.code, 'verification_stale')
      assert.equal((state['orkest-runner-local']!.values['cliPaths'] as Record<string, unknown>)['codex'], binA)
    } finally {
      rmSync(dir, { recursive: true, force: true })
      await f.close()
    }
  })

  it('F055-CODE-002 R3：运行时探测抛错、返回空适配器列表或缺失 cliPath 时，手选路径编辑均必须拒绝并回滚', async () => {
    const f = await coreFixture()
    const dir = mkdtempSync(join(tmpdir(), 'orkest-code002-r3-'))
    try {
      const binOld = makeFakeBin(dir, 'codex-old')
      const binNew = makeFakeBin(dir, 'codex-new')
      const { bridge, state } = makeMemorySettings({ 'orkest-runner-local': { cliPaths: { codex: binOld } } })
      const fakeExecutors = {
        list: async () => [{ descriptor: { id: 'codex', name: 'Codex' }, registration: 1 }],
      } as unknown as ExecutorService

      let mode: 'throw' | 'empty' | 'missing_path' = 'throw'
      const fakeRuntimes = {
        local: async (): Promise<RuntimeInfo> => {
          if (mode === 'throw') throw new Error('runtime probe exploded')
          if (mode === 'empty') {
            return { runtimeId: 'local', hostname: 'h', kind: 'local', state: 'online', observedAt: Date.now(), adapters: [] }
          }
          return {
            runtimeId: 'local',
            hostname: 'h',
            kind: 'local',
            state: 'online',
            observedAt: Date.now(),
            adapters: [{ executorId: 'codex', runtimeId: 'local', state: 'online', observedAt: Date.now() }],
          }
        },
      } as unknown as RuntimeService

      const svc = createCliLifecycleService({
        store: f.store,
        now: () => '2026-12-20T10:00:00.000Z',
        runtimeId: 'local',
        initialFamilies: ['codex'],
        pathVerifier: createLocalPathVerifier(),
        settings: bridge,
        verifyRegistered: createExecutorRegistrationVerifier(fakeExecutors, fakeRuntimes),
      })
      await svc.bootstrap()

      for (const scenario of ['throw', 'empty', 'missing_path'] as const) {
        mode = scenario
        const v = await svc.verifyPath({ runtimeId: 'local', familyId: 'codex', mode: 'manual', path: binNew })
        assert.equal(v.ok, true)
        const res = await svc.editPath({
          opId: `op-edit-probe-${scenario}`,
          runtimeId: 'local',
          familyId: 'codex',
          mode: 'manual',
          path: binNew,
          fileIdentity: v.fileIdentity,
          ...(v.configRevisions === undefined ? {} : { configRevisions: v.configRevisions }),
          expectedRevision: 1,
          verificationToken: v.token!,
        })
        assert.equal(res.ok, false, `场景 ${scenario} 下手选路径编辑绝不可成功`)
        assert.equal((state['orkest-runner-local']!.values['cliPaths'] as Record<string, unknown>)['codex'], binOld, `场景 ${scenario} 失败必须回滚到旧路径`)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
      await f.close()
    }
  })
})
