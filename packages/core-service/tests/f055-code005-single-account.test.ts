/**
 * F055-CODE-005 回归测试：
 * 1. Codex 双账号（work / home）：移除 work 注销 orkest-executor-codex.accounts 中的 work 并回收目标进程，home 保持原状；退出后可按原 ID 恢复；
 * 2. agy 双账号（work / personal）：移除 work 注销 orkest-executor-agy.accounts 中的 work 并回收目标进程，personal 保持原状；退出后按原 ID 恢复；
 * 3. 目标账号进程尚未退出时保持 exiting: true 并拒绝恢复（account_exiting），退出后才放行恢复。
 */

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import type { ExecutorId, ExecutorService, RuntimeInfo, RuntimeLiveFacts, RuntimeService } from '@qiaozhi/orkest-contracts'

import { createAccountHostBridge } from '../src/cli-account-host.ts'
import type { SettingsBridgePort } from '../src/cli-attach-flow.ts'
import { createCliLifecycleService } from '../src/cli-lifecycle-service.ts'
import { initCliManagement } from '../src/cli-wiring.ts'
import { coreFixture } from './support/core.ts'

function makeSettings(initial: Record<string, Record<string, unknown>>): {
  readonly bridge: SettingsBridgePort
  readonly state: Record<string, { revision: number; values: Record<string, unknown> }>
} {
  const state: Record<string, { revision: number; values: Record<string, unknown> }> = {}
  for (const [k, v] of Object.entries(initial)) state[k] = { revision: 1, values: structuredClone(v) }
  return {
    state,
    bridge: {
      async readRevision(ns) {
        const e = state[ns]
        if (e === undefined) throw new Error(`missing ${ns}`)
        return { revision: e.revision, values: structuredClone(e.values) }
      },
      async writeField(ns, field, value, expectedRevision) {
        const e = state[ns]
        if (e === undefined) return { ok: false, code: 'unavailable', reason: `missing ${ns}` }
        if (expectedRevision !== undefined && e.revision !== expectedRevision) return { ok: false, code: 'revision_conflict', reason: 'conflict' }
        e.values[field] = structuredClone(value)
        e.revision += 1
        return { ok: true, revision: e.revision }
      },
    },
  }
}

describe('F055-CODE-005：Codex 与 agy 双账号单账号移除注销、进程回收与原 ID 恢复', () => {
  it('Codex 双账号：移除 work 仅注销 work 并回收进程，home 完好，随后可按原 ID 恢复', async () => {
    const f = await coreFixture()
    try {
      const now = () => '2026-12-20T14:00:00.000Z'
      const liveExecutors = new Set(['codex-work', 'codex-home'])
      const { bridge, state } = makeSettings({ 'orkest-executor-codex': { accounts: ['work', 'home'] } })
      // 模拟插件监听 settings 写回 accounts 时只回收被移除的账号进程
      const wrappedBridge: SettingsBridgePort = {
        readRevision: ns => bridge.readRevision(ns),
        async writeField(ns, field, value, rev) {
          const res = await bridge.writeField(ns, field, value, rev)
          if (res.ok && ns === 'orkest-executor-codex' && field === 'accounts' && Array.isArray(value)) {
            for (const ex of liveExecutors) {
              const id = ex.replace(/^codex-/, '')
              if (!value.includes(id)) liveExecutors.delete(ex)
            }
            for (const id of value) liveExecutors.add(`codex-${String(id)}`)
          }
          return res
        },
      }
      const runtimes: Pick<RuntimeService, 'local' | 'live' | 'subscribe'> = {
        local: async () => ({ runtimeId: 'local', observedAt: now(), executors: [] }) as never,
        live: () => ({ members: [...liveExecutors].map(executorId => ({ executorId, sessionId: `s-${executorId}`, pid: 1234 })) }) as never,
      }
      const executors = {
        list: async () => [...liveExecutors].map(id => ({ descriptor: { id } })),
        sessionAlive: async (sid: string) => liveExecutors.has(sid.replace(/^s-/, '')),
      } as unknown as ExecutorService
      const accountHost = createAccountHostBridge({ settings: wrappedBridge, executors, runtimes })

      const svc = createCliLifecycleService({
        store: f.store,
        now,
        runtimeId: 'local',
        initialFamilies: ['codex'],
        initialAccounts: [
          { familyId: 'codex', accountId: 'work', executorId: 'codex-work', profileName: '工作号' },
          { familyId: 'codex', accountId: 'home', executorId: 'codex-home', profileName: '个人号' },
        ],
        accountHost,
      })
      await svc.bootstrap()

      const rm = await svc.removeAccount({ familyId: 'codex', accountId: 'work', waitProcessExit: true })
      assert.equal(rm.ok, true)
      assert.equal(rm.account?.retired, true)
      assert.equal(rm.account?.exiting, false, '目标进程已回收时 exiting 应自动结算为 false')
      assert.deepEqual(state['orkest-executor-codex']!.values['accounts'], ['home'], '仅移除 work，home 必须保持注册')
      assert.equal(liveExecutors.has('codex-home'), true, 'home 进程不受影响')
      assert.equal(svc.admission.checkSync('codex-work').allowed, false)
      assert.equal(svc.admission.checkSync('codex-home').allowed, true)

      const restored = await svc.restoreAccount({ familyId: 'codex', accountId: 'work' })
      assert.equal(restored.ok, true, '进程已退出后应可直接按原 ID 恢复')
      assert.deepEqual(state['orkest-executor-codex']!.values['accounts'], ['home', 'work'])
      assert.equal(svc.admission.checkSync('codex-work').allowed, true)
    } finally {
      await f.close()
    }
  })

  it('agy 双账号：移除 work 仅注销 work 并回收进程，personal 完好，随后按原 ID 与名称恢复', async () => {
    const f = await coreFixture()
    try {
      const now = () => '2026-12-20T14:00:00.000Z'
      const liveExecutors = new Set(['agy-work', 'agy-personal'])
      const { bridge, state } = makeSettings({
        'orkest-executor-agy': {
          accounts: [
            { id: 'work', label: '工作号' },
            { id: 'personal', label: '个人号' },
          ],
        },
      })
      const wrappedBridge: SettingsBridgePort = {
        readRevision: ns => bridge.readRevision(ns),
        async writeField(ns, field, value, rev) {
          const res = await bridge.writeField(ns, field, value, rev)
          if (res.ok && ns === 'orkest-executor-agy' && field === 'accounts' && Array.isArray(value)) {
            const ids = new Set((value as { id: string }[]).map(a => a.id))
            for (const ex of liveExecutors) {
              if (!ids.has(ex.replace(/^agy-/, ''))) liveExecutors.delete(ex)
            }
            for (const id of ids) liveExecutors.add(`agy-${id}`)
          }
          return res
        },
      }
      const runtimes: Pick<RuntimeService, 'local' | 'live' | 'subscribe'> = {
        local: async () => ({ runtimeId: 'local', observedAt: now(), executors: [] }) as never,
        live: () => ({ members: [...liveExecutors].map(executorId => ({ executorId, sessionId: `s-${executorId}`, pid: 2345 })) }) as never,
      }
      const executors = {
        list: async () => [...liveExecutors].map(id => ({ descriptor: { id } })),
        sessionAlive: async (sid: string) => liveExecutors.has(sid.replace(/^s-/, '')),
      } as unknown as ExecutorService
      const accountHost = createAccountHostBridge({ settings: wrappedBridge, executors, runtimes })

      const svc = createCliLifecycleService({
        store: f.store,
        now,
        runtimeId: 'local',
        initialFamilies: ['agy'],
        initialAccounts: [
          { familyId: 'agy', accountId: 'work', executorId: 'agy-work', profileName: '工作号' },
          { familyId: 'agy', accountId: 'personal', executorId: 'agy-personal', profileName: '个人号' },
        ],
        accountHost,
      })
      await svc.bootstrap()

      const rm = await svc.removeAccount({ familyId: 'agy', accountId: 'work', waitProcessExit: true })
      assert.equal(rm.ok, true)
      assert.equal(rm.account?.exiting, false)
      assert.deepEqual(state['orkest-executor-agy']!.values['accounts'], [{ id: 'personal', label: '个人号' }])
      assert.equal(liveExecutors.has('agy-personal'), true)

      const restored = await svc.restoreAccount({ familyId: 'agy', accountId: 'work' })
      assert.equal(restored.ok, true)
      assert.deepEqual(state['orkest-executor-agy']!.values['accounts'], [
        { id: 'personal', label: '个人号' },
        { id: 'work', label: '工作号' },
      ])
    } finally {
      await f.close()
    }
  })

  it('目标进程尚未退出时保持 exiting: true 且拒绝恢复（account_exiting），退出后才允许恢复', async () => {
    const f = await coreFixture()
    try {
      const now = () => '2026-12-20T14:00:00.000Z'
      const { bridge } = makeSettings({ 'orkest-executor-codex': { accounts: ['work'] } })
      // 模拟进程卡在退出中，runtimes.live 仍能看到 codex-work
      const runtimes: Pick<RuntimeService, 'local' | 'live' | 'subscribe'> = {
        local: async () => ({ runtimeId: 'local', observedAt: now(), executors: [] }) as never,
        live: () => ({ members: [{ executorId: 'codex-work', sessionId: 's-1', pid: 999 }] }) as never,
      }
      const executors = { list: async () => [] } as unknown as ExecutorService
      const accountHost = createAccountHostBridge({ settings: bridge, executors, runtimes })

      const svc = createCliLifecycleService({
        store: f.store,
        now,
        runtimeId: 'local',
        initialFamilies: ['codex'],
        initialAccounts: [{ familyId: 'codex', accountId: 'work', executorId: 'codex-work', profileName: '工作号' }],
        accountHost,
      })
      await svc.bootstrap()

      const rm = await svc.removeAccount({ familyId: 'codex', accountId: 'work', waitProcessExit: true })
      assert.equal(rm.ok, true)
      assert.equal(rm.account?.exiting, true, '目标进程未退出时必须保持 exiting: true')

      const earlyRestore = await svc.restoreAccount({ familyId: 'codex', accountId: 'work' })
      assert.equal(earlyRestore.ok, false)
      assert.equal(earlyRestore.code, 'account_exiting')

      await svc.markAccountExited({ familyId: 'codex', accountId: 'work' })
      const okRestore = await svc.restoreAccount({ familyId: 'codex', accountId: 'work' })
      assert.equal(okRestore.ok, true)
    } finally {
      await f.close()
    }
  })

  it('F055-CODE-005 R2：插件先注销登记（live 立即消失）再异步回收进程时，必须保持 exiting: true 直到原进程退出回执', async () => {
    const f = await coreFixture()
    try {
      const now = () => '2026-12-20T14:00:00.000Z'
      const registered = new Set(['codex-work', 'codex-home'])
      // 模拟真实插件顺序：写 accounts 后立即从注册表注销 codex-work，但原会话进程 s-work 异步延迟退出
      const aliveSessions = new Set(['s-work', 's-home'])
      const { bridge } = makeSettings({ 'orkest-executor-codex': { accounts: ['work', 'home'] } })
      const wrappedBridge: SettingsBridgePort = {
        readRevision: ns => bridge.readRevision(ns),
        async writeField(ns, field, value, rev) {
          const res = await bridge.writeField(ns, field, value, rev)
          if (res.ok && ns === 'orkest-executor-codex' && field === 'accounts' && Array.isArray(value)) {
            for (const ex of registered) {
              if (!value.includes(ex.replace(/^codex-/, ''))) registered.delete(ex)
            }
            for (const id of value) registered.add(`codex-${String(id)}`)
          }
          return res
        },
      }
      // 真实 RuntimeService.live() 只枚举当前已注册的执行器 ID
      const runtimes: Pick<RuntimeService, 'local' | 'live' | 'subscribe'> = {
        local: async () => ({ runtimeId: 'local', hostname: 'h', kind: 'local', state: 'online', observedAt: Date.now(), adapters: [] }),
        live: () => {
          const map = new Map<ExecutorId, RuntimeLiveFacts>()
          for (const ex of registered) {
            const sid = ex === 'codex-work' ? 's-work' : 's-home'
            map.set(ex, {
              memberProcesses: [{ sessionId: sid, state: 'idle', pid: 1001, updatedAt: Date.now() }],
            } as unknown as RuntimeLiveFacts)
          }
          return map
        },
      }
      const executors = {
        list: async () => [...registered].map(id => ({ descriptor: { id } })),
        sessionAlive: async (sid: string) => aliveSessions.has(sid),
      } as unknown as ExecutorService
      const accountHost = createAccountHostBridge({ settings: wrappedBridge, executors, runtimes, store: f.store })

      const svc = createCliLifecycleService({
        store: f.store,
        now,
        runtimeId: 'local',
        initialFamilies: ['codex'],
        initialAccounts: [
          { familyId: 'codex', accountId: 'work', executorId: 'codex-work', profileName: '工作号' },
          { familyId: 'codex', accountId: 'home', executorId: 'codex-home', profileName: '个人号' },
        ],
        accountHost,
      })
      await svc.bootstrap()

      const rm = await svc.removeAccount({ familyId: 'codex', accountId: 'work', waitProcessExit: true })
      assert.equal(rm.ok, true)
      assert.equal(registered.has('codex-work'), false, '插件已先注销登记')
      assert.equal(rm.account?.exiting, true, '虽然 live() 已无已注销 ID，但原进程 s-work 仍存活，绝不可误判 exited=true')
      assert.equal(svc.admission.checkSync('codex-home').allowed, true, '另一账号 home 必须保持正常')

      // 原进程尚未退出前，拒绝恢复
      const blocked = await svc.restoreAccount({ familyId: 'codex', accountId: 'work' })
      assert.equal(blocked.ok, false)
      assert.equal(blocked.code, 'account_exiting')

      // 延迟退出完成后，isAccountExited 才返回 true，结算后可恢复
      assert.equal(await accountHost.isAccountExited!(rm.account!), false)
      aliveSessions.delete('s-work')
      assert.equal(await accountHost.isAccountExited!(rm.account!), true)
      await svc.markAccountExited({ familyId: 'codex', accountId: 'work' })
      const restored = await svc.restoreAccount({ familyId: 'codex', accountId: 'work' })
      assert.equal(restored.ok, true)
    } finally {
      await f.close()
    }
  })

  it('F055-CODE-005 R2：通过真实 runtimes.subscribe 监听外部新增账号并自动对账进入退役预览', async () => {
    const f = await coreFixture()
    try {
      const now = () => '2026-12-20T14:00:00.000Z'
      const listings = [{ descriptor: { id: 'codex-work', displayName: '工作号' } }]
      const listeners = new Set<() => void>()

      // 真实 ExecutorService 门面没有 onChange 方法，变更只经 runtimes.subscribe 推送
      const executors = {
        list: async () => [...listings],
        sessionAlive: async () => false,
      } as unknown as ExecutorService
      const runtimes: Pick<RuntimeService, 'local' | 'live' | 'subscribe'> = {
        local: async () => ({ runtimeId: 'local', hostname: 'h', kind: 'local', state: 'online', observedAt: Date.now(), adapters: [] }),
        live: () => new Map(),
        subscribe: listener => {
          listeners.add(listener as () => void)
          return () => { listeners.delete(listener as () => void) }
        },
      }

      const init = await initCliManagement({
        store: f.store,
        executors,
        runtimes,
        now,
        displayNames: new Map([['codex-work', '工作号']]),
      })
      try {
        // 外部通过设置页新增 codex-home 并通知运行时订阅者（确定性等待同步完成，不用盲等定时）
        listings.push({ descriptor: { id: 'codex-home', displayName: '外部新增号' } })
        for (const fn of listeners) fn()
        await init.waitPendingSync()

        const prev = await init.cliLifecycle.previewRemoveFamily({ familyId: 'codex' })
        assert.equal(prev.ok, true)
        const accountIds = (prev.preview?.accounts ?? []).map(a => a.accountId).sort()
        assert.deepEqual(accountIds, ['home', 'work'], '外部新增账号必须经 runtimes.subscribe 自动对账并进入家族退役预览')
      } finally {
        init.detach()
      }
    } finally {
      await f.close()
    }
  })

  it('F055-CODE-005 R3：外部新增账号保存 binding_dir，再外部注销后仍进入退役预览；最后进程退出经订阅统一结算并推进清理', async t => {
    const f = await coreFixture()
    const tmpRoot = mkdtempSync(join(tmpdir(), 'orkest-code005-r3-'))
    try {
      const workDir = join(tmpRoot, 'codex-work-home')
      mkdirSync(workDir, { recursive: true })
      const now = () => '2026-12-20T14:30:00.000Z'

      const registered = new Set<string>(['codex-home'])
      const aliveSessions = new Set<string>(['s-work'])
      const listeners = new Set<() => void>()
      const { bridge } = makeSettings({ 'orkest-executor-codex': { accounts: ['home', 'work'] } })
      let settingsRev = 1
      const settingsService = {
        writable: true,
        describe: () => [
          { ns: 'orkest-executor-codex', revision: settingsRev, value: { accounts: [...registered].map(x => x.replace(/^codex-/, '')) } },
        ],
        mutate: async (ns: string, ops: readonly { op: string; path: readonly string[]; value?: unknown }[]) => {
          for (const op of ops) {
            if (ns === 'orkest-executor-codex' && op.path[0] === 'accounts' && Array.isArray(op.value)) {
              registered.clear()
              for (const id of op.value) registered.add(`codex-${String(id)}`)
            }
          }
          settingsRev += 1
          await bridge.writeField(ns, 'accounts', [...registered].map(x => x.replace(/^codex-/, '')))
        },
      }
      const executors = {
        list: async () => [...registered].map(id => ({ descriptor: { id, displayName: id } })),
        sessionAlive: async (sid: string) => aliveSessions.has(sid),
      } as unknown as ExecutorService
      const runtimes: Pick<RuntimeService, 'local' | 'live' | 'subscribe'> = {
        local: async (): Promise<RuntimeInfo> => ({
          runtimeId: 'local',
          hostname: 'h',
          kind: 'local',
          state: 'online',
          observedAt: Date.now(),
          adapters: [...registered].map(id => ({
            executorId: id,
            runtimeId: 'local',
            state: 'online' as const,
            observedAt: Date.now(),
            auth: { mode: 'cli_login' as const, state: 'signed_out' as const },
            ...(id === 'codex-work' ? { effectiveConfig: [{ label: '私有目录', value: workDir }] } : {}),
          })),
        }),
        live: () => {
          const map = new Map<ExecutorId, RuntimeLiveFacts>()
          if (registered.has('codex-work')) {
            map.set('codex-work', { memberProcesses: [{ sessionId: 's-work', state: 'idle', pid: 2222, updatedAt: Date.now() }] } as unknown as RuntimeLiveFacts)
          }
          return map
        },
        subscribe: fn => {
          listeners.add(fn as () => void)
          return () => { listeners.delete(fn as () => void) }
        },
      }

      const init = await initCliManagement({
        store: f.store,
        executors,
        runtimes,
        cliHost: { getSettings: () => settingsService },
        now,
        displayNames: new Map([['codex-home', '个人号']]),
      })
      try {
        // 1) 外部动态新增 codex-work（effectiveConfig 明示私有目录）并触发运行时通知
        registered.add('codex-work')
        for (const fn of listeners) fn()
        await init.waitPendingSync()
        assert.equal(f.store.get('cli_accounts', 'codex__work')?.binding_dir, workDir, '外部新增账号必须自动保存 binding_dir')

        // 2) 单账号注销 codex-work（此时 s-work 仍存活，保持 exiting=true），然后发起家族移除进入 draining
        const rmAcc = await init.cliLifecycle.removeAccount({ familyId: 'codex', accountId: 'work', waitProcessExit: true })
        assert.equal(rmAcc.ok, true)
        assert.equal(rmAcc.account?.exiting, true)

        const prev = await init.cliLifecycle.previewRemoveFamily({ familyId: 'codex' })
        assert.equal(prev.ok, true)
        assert.ok(prev.preview?.accounts.some(a => a.accountId === 'work'), '已注销但保留目录的外部新增账号必须仍在家族退役预览中')
        assert.ok(prev.preview?.blockers.some(b => b.kind === 'account_exiting' && b.accountId === 'work'))

        const confirmed = await init.cliLifecycle.confirmRemoveFamily({
          opId: 'op-rm-drain-after-ext',
          familyId: 'codex',
          expectedRevision: prev.preview!.expectedRevision,
          previewDigest: prev.preview!.previewDigest,
        })
        assert.equal(confirmed.ok, true)
        assert.equal(confirmed.family?.state, 'draining')

        // 3) s-work 真正退出，触发运行时通知：必须通过队列内 markAccountExited 结算并自动推进清理，绝不能停在 draining！
        aliveSessions.delete('s-work')
        for (const fn of listeners) fn()
        await init.waitPendingSync()
        // 等待 scheduleDrainAdvance 微任务与清理队列落地
        await t.waitFor(() => {
          const finalFamily = f.store.get('cli_lifecycle', 'codex')
          assert.ok(finalFamily)
          assert.notEqual(finalFamily.state, 'draining', '最后退出进程结算后必须自动推进清理，绝不可漏掉推进停在 draining')
        })
      } finally {
        init.detach()
      }
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true })
      await f.close()
    }
  })

  it('F055-CODE-005 R4：外部通过宿主设置注销账号后 live 立即无此 ID，但原空闲会话仍存活时必须保持 exiting 阻塞，不得提前 logout', async t => {
    const f = await coreFixture()
    const tmpRoot = mkdtempSync(join(tmpdir(), 'orkest-code005-r4-'))
    try {
      const workDir = join(tmpRoot, 'codex-work-home')
      mkdirSync(workDir, { recursive: true })
      const now = () => '2026-12-20T15:00:00.000Z'

      const registered = new Set<string>(['codex-work', 'codex-home'])
      const aliveSessions = new Set<string>(['s-ext-idle'])
      let sessionAliveQueries = 0
      const logoutCalls: string[] = []
      const listeners = new Set<() => void>()

      const settingsService = {
        writable: true,
        describe: () => [
          { ns: 'orkest-executor-codex', revision: 1, value: { accounts: [...registered].map(x => x.replace(/^codex-/, '')) } },
          { ns: 'orkest-runner-local', revision: 1, value: { cliPaths: { codex: '/bin/echo' } } },
        ],
        mutate: async () => {},
      }
      const executors = {
        list: async () => [...registered].map(id => ({ descriptor: { id, displayName: id } })),
        sessionAlive: async (sid: string) => {
          sessionAliveQueries += 1
          return aliveSessions.has(sid)
        },
      } as unknown as ExecutorService
      const runtimes: Pick<RuntimeService, 'local' | 'live' | 'subscribe'> = {
        local: async (): Promise<RuntimeInfo> => ({
          runtimeId: 'local',
          hostname: 'h',
          kind: 'local',
          state: 'online',
          observedAt: Date.now(),
          adapters: [...registered].map(id => ({
            executorId: id,
            runtimeId: 'local',
            state: 'online' as const,
            observedAt: Date.now(),
            auth: { mode: 'cli_login' as const, state: 'signed_out' as const },
            ...(id === 'codex-work' ? { effectiveConfig: [{ label: '私有目录', value: workDir }] } : {}),
          })),
        }),
        live: () => {
          const map = new Map<ExecutorId, RuntimeLiveFacts>()
          // 仅枚举当前已注册的执行器：一旦外部注销 codex-work，live() 立即不再含 codex-work
          if (registered.has('codex-work')) {
            map.set('codex-work', { memberProcesses: [{ sessionId: 's-ext-idle', state: 'idle', pid: 3333, updatedAt: Date.now() }] } as unknown as RuntimeLiveFacts)
          }
          return map
        },
        subscribe: fn => {
          listeners.add(fn as () => void)
          return () => { listeners.delete(fn as () => void) }
        },
      }
      const subprocess = {
        run: async (spec: { readonly argv: readonly string[] }) => {
          logoutCalls.push(spec.argv.join(' '))
          return { exitCode: 0, stdout: 'logged out', stderr: '' }
        },
      }

      const init = await initCliManagement({
        store: f.store,
        executors,
        runtimes,
        cliHost: {
          getSettings: () => settingsService,
          getSubprocess: () => subprocess as never,
          getProfileDir: () => tmpRoot,
        },
        now,
        displayNames: new Map([['codex-work', '工作号'], ['codex-home', '个人号']]),
      })
      try {
        // 先经一次正常订阅通知上报 codex-work 的空闲会话 s-ext-idle
        for (const fn of listeners) fn()
        await init.waitPendingSync()

        // 直接从外部宿主设置撤销登记 codex-work（不走 cliLifecycle.removeAccount），live() 立即无此 ID，但 s-ext-idle 仍存活
        registered.delete('codex-work')
        for (const fn of listeners) fn()
        await init.waitPendingSync()

        assert.ok(sessionAliveQueries > 0, '外部注销对账必须查询 sessionAlive 核实原会话是否退出')
        const workRec = f.store.get('cli_accounts', 'codex__work')
        assert.equal(workRec?.retired, true)
        assert.equal(workRec?.exiting, true, '原空闲会话 s-ext-idle 仍存活时必须保持 exiting: true')

        const prev = await init.cliLifecycle.previewRemoveFamily({ familyId: 'codex' })
        assert.equal(prev.ok, true)
        assert.ok(
          prev.preview?.blockers.some(b => b.kind === 'account_exiting' && b.accountId === 'work'),
          '预览阻塞项必须包含未退出的 work 账号',
        )

        const confirmed = await init.cliLifecycle.confirmRemoveFamily({
          opId: 'op-rm-ext-unreg-alive',
          familyId: 'codex',
          expectedRevision: prev.preview!.expectedRevision,
          previewDigest: prev.preview!.previewDigest,
        })
        assert.equal(confirmed.ok, true)
        assert.equal(confirmed.family?.state, 'draining', '原会话仍存活时确认移除必须保持 draining 等待')
        assert.equal(logoutCalls.length, 0, '原会话仍存活时严禁调用 logout 清理凭据')

        // 待原会话真正退出并触发订阅通知后，应自动结算 exiting 并推进清理完成
        aliveSessions.delete('s-ext-idle')
        for (const fn of listeners) fn()
        await init.waitPendingSync()
        assert.equal(f.store.get('cli_accounts', 'codex__work')?.exiting, false)
        await t.waitFor(() => {
          const family = f.store.get('cli_lifecycle', 'codex')
          assert.ok(family)
          assert.notEqual(family.state, 'draining', '原会话退出后必须自动推进清理离开 draining')
        })
      } finally {
        init.detach()
      }
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true })
      await f.close()
    }
  })
})
