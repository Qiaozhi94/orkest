/** F054 T004 / AC-002：账号认证独立于目录缓存与全量探测的等待。 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { AdapterRuntimeInfo, ExecutorListing, RuntimeInfo } from '@qiaozhi/orkest-contracts'

import { AvailabilityCache } from '../src/availability.ts'
import { ComboFactsSource } from '../src/combo-facts.ts'
import { RuntimeViewSource } from '../src/runtime-view-source.ts'

const EXECUTOR = 'codex-gpt-5x'
const MODEL = 'test-model'

function listing(id = EXECUTOR): ExecutorListing {
  return {
    descriptor: { id, ownerPackage: '@qiaozhi/orkest-executor-codex', protocolFamily: 'codex_app_server', displayName: 'gpt-5x' },
    capabilities: { executorId: id, state: 'online', bits: {} as never, details: [], mismatches: [] },
    sealed: true,
  }
}

function basis(at: number, authenticated = true): AdapterRuntimeInfo {
  return {
    executorId: EXECUTOR, runtimeId: 'local', state: 'online', observedAt: at,
    ...(authenticated ? { codexAccount: { state: 'ready' as const, observedAt: at } } : {}),
    catalog: { state: 'verified' }, availableModels: [MODEL],
  }
}

function runtime(adapters: readonly AdapterRuntimeInfo[] = []): RuntimeInfo {
  return { runtimeId: 'local', hostname: 'host', kind: 'local', state: 'online', observedAt: Date.now(), adapters }
}

function gate() {
  let release!: () => void
  const done = new Promise<void>(resolve => { release = resolve })
  return { done, release }
}

test('F054 T004：Core 总截止先到时，另一执行器挂起也能保留已到的私有账号与描述符', async () => {
  const unfinished = gate()
  const at = Date.now()
  const source = new ComboFactsSource({
    executors: { async list() { await unfinished.done; return [listing(), listing('another')] } },
    runtimes: { async local(options) {
      options?.onAdapter?.(basis(at), listing())
      await unfinished.done
      return runtime([basis(at)])
    } },
    displayNames: new Map(), displayNameOf: id => id, totalTimeoutMs: 30, now: () => at,
  })
  try {
    const facts = await source.verified()
    assert.deepEqual(facts.map(c => [c.executorId, c.model, c.sealed]), [[EXECUTOR, MODEL, true]])
    assert.equal(source.lastProbe()?.listings.find(l => l.descriptor.id === EXECUTOR)?.descriptor.displayName, 'gpt-5x')
  } finally {
    unfinished.release()
  }
})

test('F054 T004：额度或目录缓存不能把缺认证的账号恢复成可派工', async () => {
  const at = Date.now()
  let authenticated = true
  let readCatalog = true
  const source = new ComboFactsSource({
    executors: { async list() { return [listing()] } },
    runtimes: { async local() {
      return runtime([readCatalog ? basis(at, authenticated) : {
        executorId: EXECUTOR, runtimeId: 'local', state: 'online', observedAt: at,
        catalog: { state: 'unknown', reason: '模型目录读取超时' },
      }])
    } },
    displayNames: new Map(), displayNameOf: id => id, ttlMs: 0, now: () => at,
  })
  assert.ok((await source.read()).combos.some(c => c.available))
  authenticated = false
  for (const hasCatalog of [true, false]) {
    readCatalog = hasCatalog
    const probe = await source.probeFresh(EXECUTOR)
    assert.ok(source.options(probe).every(c => c.executorId !== EXECUTOR), '没有认证的额外账号不能进入组合选择')
    assert.ok((await source.delivery()).every(c => c.executorId !== EXECUTOR), '交付不能沿用旧认证')
  }
})

test('F054 T004：允许旧目录的读取方仍不能使用过期的认证事实', async () => {
  const signedInAt = Date.now()
  let now = signedInAt
  const unfinished = gate()
  const source = new ComboFactsSource({
    executors: { async list() { return [listing()] } },
    runtimes: { async local() {
      if (now !== signedInAt) await unfinished.done
      return runtime([basis(signedInAt)])
    } },
    displayNames: new Map(), displayNameOf: id => id, now: () => now, totalTimeoutMs: 30,
  })
  try {
    assert.ok((await source.read()).combos.some(c => c.available))
    now += 24 * 60 * 60 * 1000
    const old = await source.read({ allowStale: 2 * 24 * 60 * 60 * 1000 })
    assert.ok(old.combos.every(c => !c.available), '允许旧目录不表示旧认证仍有效')
    assert.ok((await source.delivery()).every(c => c.executorId !== EXECUTOR))
  } finally {
    unfinished.release()
  }
})

test('F054 T004：同 id 换代后，旧批次先到的已认证条目作废', async () => {
  const unfinished = gate()
  const at = Date.now()
  let calls = 0
  const source = new ComboFactsSource({
    executors: { async list() { return [listing()] } },
    runtimes: { async local(options) {
      calls++
      if (calls !== 1) return runtime([basis(at, false)])
      options?.onAdapter?.(basis(at), listing())
      await unfinished.done
      return runtime([basis(at)])
    } },
    displayNames: new Map(), displayNameOf: id => id, totalTimeoutMs: 30, now: () => at,
  })
  const previous = source.read()
  source.invalidate([EXECUTOR])
  try {
    const after = await previous
    assert.ok(calls >= 2)
    assert.ok(after.combos.every(c => !c.available), '换代前的认证不能再提供组合')
  } finally {
    unfinished.release()
  }
})

test('F054-CODE-003：旧认证尚未过期时强制全量重查认证超时，新建菜单与交付预检均不视为可用且另一账号仍可选', async t => {
  const OTHER = 'codex-work'
  for (const mode of ['bounded_timeout', 'core_cutoff'] as const) {
    await t.test(mode === 'bounded_timeout' ? '共享超时返回目录未知' : 'Core 总上限先到截断部分探测', async () => {
      const startAt = Date.now()
      let now = startAt
      let failTarget = false
      const unfinished = gate()
      const listings = [listing(EXECUTOR), listing(OTHER), listing('codex')]
      const adapterFor = (id: string, at: number, ready: boolean): AdapterRuntimeInfo => ({
        executorId: id, runtimeId: 'local', state: 'online', observedAt: at, registration: 1,
        ...(id === 'codex' ? {} : { codexAuthRevision: 1 }),
        ...(id !== 'codex' && ready ? { codexAccount: { state: 'ready' as const, observedAt: at } } : {}),
        catalog: { state: 'verified' }, availableModels: [MODEL],
      })
      const liveMap = new Map([
        [EXECUTOR, { registration: 1, codexAuthRevision: 1 }],
        [OTHER, { registration: 1, codexAuthRevision: 1 }],
        ['codex', { registration: 1 }],
      ])
      const executors = {
        async list() {
          if (failTarget && mode === 'core_cutoff') await unfinished.done
          return listings
        },
        async capability() { return true },
      }
      const runtimes = {
        live: () => liveMap,
        async local(options?: { readonly onAdapter?: (info: AdapterRuntimeInfo, item: ExecutorListing) => void }) {
          if (!failTarget) return runtime([adapterFor(EXECUTOR, now, true), adapterFor(OTHER, now, true), adapterFor('codex', now, true)])
          if (mode === 'bounded_timeout') {
            return runtime([
              { executorId: EXECUTOR, runtimeId: 'local', state: 'online', observedAt: now, registration: 1, codexAuthRevision: 1, catalog: { state: 'unknown', reason: '运行时信息查询超时（20000ms 内未返回）' } },
              adapterFor(OTHER, now, true),
              adapterFor('codex', now, true),
            ])
          }
          options?.onAdapter?.(adapterFor(OTHER, now, true), listing(OTHER))
          options?.onAdapter?.(adapterFor('codex', now, true), listing('codex'))
          await unfinished.done
          return runtime([adapterFor(EXECUTOR, now, true), adapterFor(OTHER, now, true), adapterFor('codex', now, true)])
        },
      }
      const availability = new AvailabilityCache({ executors, runtimes })
      const source = new ComboFactsSource({
        executors, runtimes, displayNames: new Map(), displayNameOf: id => id,
        onProbe: probe => availability.update(probe.listings, probe.runtime),
        totalTimeoutMs: 30, now: () => now,
      })
      try {
        const before = await source.startOptions()
        assert.equal(before.options.find(o => o.executorId === EXECUTOR)?.availability, 'available')
        assert.equal(await availability.reasonFor(EXECUTOR), undefined)

        now = startAt + 5_000
        failTarget = true
        const forced = await source.probeFresh()
        assert.ok(source.options(forced).every(o => o.executorId !== EXECUTOR), '直接选项已移除超时账号')

        now = startAt + 6_000
        const menu = await source.startOptions()
        const targetMenu = menu.options.find(o => o.executorId === EXECUTOR)
        assert.equal(targetMenu?.availability, 'unavailable', '新建菜单不得回退到旧 ready 认证')
        assert.equal(menu.options.find(o => o.executorId === OTHER)?.availability, 'available', '另一私有账号仍可选')
        assert.equal(menu.options.find(o => o.executorId === 'codex')?.availability, 'available', '默认账号仍可选')

        const freshRead = await source.read()
        assert.equal(freshRead.combos.find(c => c.executorId === EXECUTOR)?.availability, 'unavailable')
        assert.ok((await source.delivery()).every(c => c.executorId !== EXECUTOR))
        assert.notEqual(await availability.reasonFor(EXECUTOR), undefined, '交付预检不得将该账号视为可用')
        assert.equal(await availability.reasonFor(OTHER), undefined, '另一账号交付预检仍可用')

        failTarget = false
        now = startAt + 7_000
        await source.probeFresh(EXECUTOR)
        assert.equal((await source.startOptions()).options.find(o => o.executorId === EXECUTOR)?.availability, 'available', '恢复新鲜认证后新建菜单重新可选')
        assert.equal(await availability.reasonFor(EXECUTOR), undefined, '恢复新鲜认证后交付预检恢复可用')
      } finally {
        unfinished.release()
      }
    })
  }
})

test('F054-CODE-004：登录完成提升认证修订撞上旧定向探测时触发新探测，旧结果晚到不覆盖且其他账号观测时刻不变', async t => {
  const OTHER = 'codex-work'
  for (const oldResolvesAfterNew of [true, false]) {
    await t.test(oldResolvesAfterNew ? '新修订先返回、旧修订晚到' : '旧修订先于新修订返回', async () => {
      const initialAt = Date.now()
      let now = initialAt
      let authRevision = 1
      let authenticated = false
      const oldGate = gate()
      const newGate = gate()
      let targetedReads = 0
      const listeners = new Set<(executorId?: string) => void>()

      const adapterFor = (id: string, at: number, rev: number, ready: boolean): AdapterRuntimeInfo => ({
        executorId: id, runtimeId: 'local', state: 'online', observedAt: at, registration: 1, codexAuthRevision: rev,
        ...(ready ? { codexAccount: { state: 'ready' as const, observedAt: at } } : {}),
        catalog: { state: 'verified' }, availableModels: [MODEL],
      })
      const liveMap = () => new Map([
        [EXECUTOR, { registration: 1, codexAuthRevision: authRevision }],
        [OTHER, { registration: 1, codexAuthRevision: 1 }],
      ])
      const executors = {
        async list() { return [listing(EXECUTOR), listing(OTHER)] },
        async capability() { return true },
      }
      const runtimes = {
        live: liveMap,
        async local(options?: { readonly executorIds?: readonly string[] }) {
          if (options?.executorIds === undefined) {
            return runtime([adapterFor(EXECUTOR, now, authRevision, authenticated), adapterFor(OTHER, now, 1, true)])
          }
          targetedReads++
          const capturedRev = authRevision
          const capturedAuth = authenticated
          const capturedAt = now
          if (capturedRev === 1) await oldGate.done
          else await newGate.done
          return runtime([adapterFor(EXECUTOR, capturedAt, capturedRev, capturedAuth)])
        },
      }
      const availability = new AvailabilityCache({ executors, runtimes })
      const source = new ComboFactsSource({
        executors, runtimes, displayNames: new Map(), displayNameOf: id => id,
        onProbe: probe => availability.update(probe.listings, probe.runtime),
        now: () => now,
      })
      const view = new RuntimeViewSource({
        facts: source,
        store: { list: () => [] },
        displayNameOf: id => id,
        snapshotRoot: '/tmp/snapshots',
        storeBytes: async () => 0,
        readSessionEvents: async () => [],
        live: liveMap,
        subscribeRuntime: listener => { listeners.add(listener); return () => { listeners.delete(listener) } },
        now: () => now,
      })

      try {
        await source.probeOnce()
        assert.equal((await source.startOptions()).options.find(o => o.executorId === EXECUTOR)?.availability, 'unavailable')
        assert.equal(view.snapshot().executors.find(e => e.executorId === OTHER)?.observedAt, initialAt)

        now = initialAt + 1_000
        const oldRun = source.probeFresh(EXECUTOR)
        assert.equal(targetedReads, 1)

        // 登录完成：认证修订 1 → 2，触发定向重查通知。
        now = initialAt + 2_000
        authRevision = 2
        authenticated = true
        for (const listener of listeners) listener(EXECUTOR)
        const newRun = view.recheck(EXECUTOR)
        assert.equal(targetedReads, 2, '新认证修订不得合流到旧修订的在途定向探测')

        if (oldResolvesAfterNew) {
          newGate.release()
          const afterNew = await newRun
          assert.equal(afterNew.executors.find(e => e.executorId === EXECUTOR)?.combos.some(c => c.availability === 'available'), true)
          oldGate.release()
          await oldRun
        } else {
          oldGate.release()
          await Promise.resolve()
          newGate.release()
          await Promise.all([oldRun, newRun])
        }

        assert.equal(targetedReads, 2, '已拿到新修订结果后不应重复补发多余探测')
        const menu = await source.startOptions()
        assert.equal(menu.options.find(o => o.executorId === EXECUTOR)?.availability, 'available', '目标账号应自动变为可派工')
        assert.equal(await availability.reasonFor(EXECUTOR), undefined, '交付预检应随新修订放行')
        assert.equal(view.snapshot().executors.find(e => e.executorId === EXECUTOR)?.combos.some(c => c.availability === 'available'), true, '运行时视图应反映新修订可派工')
        assert.equal(source.lastProbe()?.runtime.adapters.find(a => a.executorId === OTHER)?.observedAt, initialAt, '其他账号的观测时刻不变')
        assert.equal(view.snapshot().executors.find(e => e.executorId === OTHER)?.observedAt, initialAt)
      } finally {
        oldGate.release()
        newGate.release()
        view.close()
      }
    })
  }
})

test('F054-CODE-005：旧全量探测晚到（总截止与完整结算）不覆盖登录后定向结果，新全量拿到认证失败时旧授权失效', async t => {
  const OTHER = 'codex-work'
  for (const settleMode of ['core_cutoff', 'full_late'] as const) {
    await t.test(settleMode === 'core_cutoff' ? '旧全量经 Core 总截止结算' : '旧全量完整结果晚到', async () => {
      const startAt = Date.now()
      let now = startAt
      let authRevision = 1
      let authenticated = false
      let fullStage: 'init' | 'stale_hang' | 'newer_fail_same_rev' | 'newer_fail_next_rev' = 'init'
      const fullStarted = gate()
      const fullGate = gate()

      const adapterFor = (id: string, at: number, rev: number, ready: boolean, model = MODEL): AdapterRuntimeInfo => ({
        executorId: id, runtimeId: 'local', state: 'online', observedAt: at, registration: 1, codexAuthRevision: rev,
        ...(ready ? { codexAccount: { state: 'ready' as const, observedAt: at } } : { codexAccount: { state: 'unavailable' as const, reason: 'Codex 账号尚未验证 ChatGPT 登录', observedAt: at } }),
        catalog: { state: 'verified' }, availableModels: [model],
      })
      const liveMap = () => new Map([
        [EXECUTOR, { registration: 1, codexAuthRevision: authRevision }],
        [OTHER, { registration: 1, codexAuthRevision: 1 }],
      ])
      const executors = {
        async list(options?: { readonly refreshIds?: readonly string[] }) {
          if (options?.refreshIds === undefined && fullStage === 'stale_hang') await fullGate.done
          return [listing(EXECUTOR), listing(OTHER)]
        },
        async capability() { return true },
      }
      const runtimes = {
        live: liveMap,
        async local(options?: { readonly executorIds?: readonly string[]; readonly onAdapter?: (info: AdapterRuntimeInfo, item: ExecutorListing) => void }) {
          if (options?.executorIds !== undefined) {
            return runtime([adapterFor(EXECUTOR, now, authRevision, authenticated)])
          }
          if (fullStage === 'init') {
            return runtime([adapterFor(EXECUTOR, now, 1, false), adapterFor(OTHER, now, 1, true)])
          }
          if (fullStage === 'stale_hang') {
            const capturedRev = authRevision
            const capturedAuth = authenticated
            const capturedAt = now
            fullStarted.release()
            options?.onAdapter?.(adapterFor(OTHER, capturedAt, 1, true, 'other-updated-model'), listing(OTHER))
            await fullGate.done
            return runtime([adapterFor(EXECUTOR, capturedAt, capturedRev, capturedAuth), adapterFor(OTHER, capturedAt, 1, true, 'other-updated-model')])
          }
          return runtime([adapterFor(EXECUTOR, now, authRevision, false), adapterFor(OTHER, now, 1, true, 'other-updated-model')])
        },
      }
      const availability = new AvailabilityCache({ executors, runtimes })
      const source = new ComboFactsSource({
        executors, runtimes, displayNames: new Map(), displayNameOf: id => id,
        onProbe: probe => availability.update(probe.listings, probe.runtime),
        totalTimeoutMs: settleMode === 'core_cutoff' ? 40 : 500,
        now: () => now,
      })

      try {
        await source.probeOnce()
        assert.equal((await source.startOptions()).options.find(o => o.executorId === EXECUTOR)?.availability, 'unavailable')

        // 1. 挂起修订 1 的全量重查，确认已进入修订 1 读取后再完成登录
        now = startAt + 1_000
        fullStage = 'stale_hang'
        const staleFull = source.probeFresh()
        await fullStarted.done

        // 2. 登录完成，认证修订 1 → 2，定向重查先完成并放行
        now = startAt + 2_000
        authRevision = 2
        authenticated = true
        await source.probeFresh(EXECUTOR)
        assert.equal((await source.startOptions()).options.find(o => o.executorId === EXECUTOR)?.availability, 'available')
        assert.ok((await source.delivery()).some(c => c.executorId === EXECUTOR))
        assert.equal(await availability.reasonFor(EXECUTOR), undefined)

        // 3. 让较早发起的全量重查结算（总截止或完整晚到）
        if (settleMode === 'full_late') fullGate.release()
        await staleFull

        assert.equal((await source.startOptions()).options.find(o => o.executorId === EXECUTOR)?.availability, 'available', '旧全量不得让新建菜单回退为不可用')
        assert.ok((await source.delivery()).some(c => c.executorId === EXECUTOR), '旧全量不得把目标账号移出交付组合')
        assert.equal(await availability.reasonFor(EXECUTOR), undefined, '旧全量不得让派工预检拒绝已就绪账号')
        assert.ok((await source.startOptions()).options.some(o => o.executorId === OTHER && o.model === 'other-updated-model'), '另一账号应正常吸收本批全量结论')

        // 4. 反向顺序：更晚发起的全量批次拿到同修订或新修订认证失败时，旧授权必须失效
        now = startAt + 4_000
        fullStage = 'newer_fail_same_rev'
        authenticated = false
        await source.probeFresh()
        assert.equal((await source.startOptions()).options.find(o => o.executorId === EXECUTOR)?.availability, 'unavailable', '新全量拿到同修订认证失败后新建菜单应禁用')
        assert.ok((await source.delivery()).every(c => c.executorId !== EXECUTOR), '新全量拿到同修订认证失败后交付组合应移除')
        assert.notEqual(await availability.reasonFor(EXECUTOR), undefined, '新全量拿到同修订认证失败后派工预检应拒绝')
        assert.equal((await source.startOptions()).options.find(o => o.executorId === OTHER)?.availability, 'available')

        // 先恢复 ready，再验证新修订（rev 3）全量失败使 rev 2 失效
        now = startAt + 5_000
        authenticated = true
        await source.probeFresh(EXECUTOR)
        assert.equal(await availability.reasonFor(EXECUTOR), undefined)

        now = startAt + 6_000
        authRevision = 3
        authenticated = false
        fullStage = 'newer_fail_next_rev'
        await source.probeFresh()
        assert.equal((await source.startOptions()).options.find(o => o.executorId === EXECUTOR)?.availability, 'unavailable', '新修订全量认证失败后新建菜单应禁用')
        assert.ok((await source.delivery()).every(c => c.executorId !== EXECUTOR), '新修订全量认证失败后交付组合应移除')
        assert.notEqual(await availability.reasonFor(EXECUTOR), undefined, '新修订全量认证失败后派工预检应拒绝')
      } finally {
        fullGate.release()
      }
    })
  }
})

test('F054-CODE-006：旧定向探测晚到不能恢复被新全量探测撤销的派工资格', async t => {
  for (const cutoff of [false, true]) {
    await t.test(cutoff ? '新全量总截止' : '新全量认证失败', async () => {
      const at = Date.now()
      const otherId = 'codex-work'
      const codexIdentity = { registration: 1, codexAuthRevision: 2 }
      const ready = { ...basis(at), ...codexIdentity }
      const unavailable = {
        ...basis(at + 2, false), ...codexIdentity,
        codexAccount: { state: 'unavailable' as const, reason: 'Codex 账号尚未验证 ChatGPT 登录', observedAt: at + 2 },
      }
      const other = { ...ready, executorId: otherId }
      const targetedListing = gate()
      const fullRuntime = gate()
      let authFailed = false
      let publications = 0
      const executors = {
        async list(options?: { readonly refreshIds?: readonly string[] }) {
          if (options?.refreshIds?.includes(EXECUTOR)) await targetedListing.done
          return [listing(EXECUTOR), listing(otherId)]
        },
        async capability() { return true },
      }
      const runtimes = {
        live: () => new Map([[EXECUTOR, codexIdentity], [otherId, codexIdentity]]),
        async local(options?: { readonly executorIds?: readonly string[]; readonly onAdapter?: (info: AdapterRuntimeInfo, item: ExecutorListing) => void }) {
          if (options?.executorIds?.includes(EXECUTOR)) return runtime([ready])
          if (authFailed && cutoff) {
            options?.onAdapter?.(other, listing(otherId))
            await fullRuntime.done
          }
          return runtime([authFailed ? unavailable : ready, other])
        },
      }
      const availability = new AvailabilityCache({ executors, runtimes })
      const source = new ComboFactsSource({
        executors, runtimes, displayNames: new Map(), displayNameOf: id => id,
        onProbe: probe => {
          publications++
          availability.update(probe.listings, probe.runtime)
        },
        totalTimeoutMs: 40,
        now: () => at + (authFailed ? 2 : 0),
      })

      try {
        await source.probeOnce()
        assert.equal(await availability.reasonFor(EXECUTOR), undefined)

        // 旧定向已读到 ready，但清单在途。新全量用同一认证修订先结算。
        const staleTargeted = source.probeFresh(EXECUTOR)
        authFailed = true
        const settledFull = await source.probeFresh()
        const settledAccount = settledFull.runtime.adapters.find(a => a.executorId === EXECUTOR)
        assert.equal(settledAccount?.stateUnknown === true, cutoff)
        assert.equal(settledAccount?.codexAccount?.state, cutoff ? undefined : 'unavailable')
        assert.match((await availability.reasonFor(EXECUTOR)) ?? '', /尚未验证 ChatGPT 登录/u)
        const publicationsBefore = publications

        targetedListing.release()
        const targetedResult = await staleTargeted
        assert.ok((await source.delivery()).every(c => c.executorId !== EXECUTOR), '晚到的定向结果不能恢复交付组合')
        assert.match((await availability.reasonFor(EXECUTOR)) ?? '', /尚未验证 ChatGPT 登录/u)
        assert.equal((await source.startOptions()).options.find(o => o.executorId === EXECUTOR)?.availability, 'unavailable')
        assert.equal(source.lastProbe(), settledFull)
        assert.equal(targetedResult, settledFull)
        assert.equal(publications, publicationsBefore, '丢弃旧结果时不再次发布可用性结论')
        assert.equal(await availability.reasonFor(otherId), undefined)
      } finally {
        targetedListing.release()
        fullRuntime.release()
      }
    })
  }
})
