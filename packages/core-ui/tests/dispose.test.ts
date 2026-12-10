import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { SlotCore } from '@deepseek-ai/dsh-client-ui-slots'
import {
  createLocaleRelay, injectOptionalLocale, installOrkestUi, pluginPanelSource,
  type OrkestClientHost, type OrkestSlots, type OptionalInjector,
} from '../src/client/install.ts'
import { ORKEST_PANEL_KEY } from '../src/client/panel-key.ts'

/** Stand-in component; the dispose account never renders. */
const Comp = (): null => null

interface Bench {
  readonly host: OrkestClientHost
  readonly core: SlotCore
  readonly panels: readonly (string | null)[]
}

/**
 * Build a `SlotCore`-backed erase-view of the dsh slots service. `register`
 * and `inject` mirror `ui-renderer`'s SlotRegistry: each contribution is an
 * effect owned by the caller, and `inject` reconciles against the declaration
 * ledger (immediate when declared, wait-then-run otherwise).
 * @returns the Orkest host face plus the raw ledger for assertions.
 */
const createBench = (): Bench => {
  const core = new SlotCore()
  const panels: (string | null)[] = []
  const host: OrkestClientHost = {
    layout: {
      // 同上游 LayoutController.selectPanel：未注册的 main 键直接抛错。
      selectPanel(key) {
        if (key !== null && !core.entriesOfSlot('main').some(entry => entry.options.key === key)) {
          throw new Error(`layout.selectPanel: main panel "${key}" is not registered`)
        }
        panels.push(key)
      },
      toggleSidebar() { /* no-op in the dispose account */ },
    },
    slots: {
      register(options, component) {
        return core.register(options as never, component as never)
      },
      entriesOfSlot(key) {
        return core.entriesOfSlot(key)
      },
      subscribe(key, fn) {
        return core.subscribe(key, fn)
      },
      inject(key, callback) {
        let active: (() => void) | undefined
        let activeEpoch: number | undefined
        const stop = (): void => {
          off()
          active?.()
          active = undefined
          activeEpoch = undefined
        }
        const reconcile = (): void => {
          if (active !== undefined && activeEpoch === core.declarationEpoch(key)) return
          active?.()
          active = undefined
          const declared = core.specDynamic(key)
          if (declared === undefined) { activeEpoch = undefined; return }
          const effect = callback()
          active = typeof effect === 'function'
            ? effect
            : () => { for (const dispose of [...effect].reverse()) dispose() }
          activeEpoch = core.declarationEpoch(key)
        }
        const off = core.subscribeDeclaration(key, reconcile)
        reconcile()
        return stop
      },
    },
  }
  return { host, core, panels }
}

test('dispose: taking over the sidebar then disposing restores the previous occupant', () => {
  const { host, core, panels } = createBench()
  core.register(
    { name: 'root', children: { sidebar: { kind: 'single', scope: 'root' }, main: { kind: 'keyed', scope: 'root' } } } as never,
    Comp,
  )
  core.register({ name: 'sidebar', priority: 5 } as never, Comp)
  const previous = core.entriesOfSlot('sidebar')[0]

  const dispose = installOrkestUi(host, { Rail: Comp, Workbench: Comp })

  const occupied = core.entriesOfSlot('sidebar')
  assert.equal(occupied.length, 1, 'the sidebar cell has exactly one winner')
  assert.notEqual(occupied[0], previous, 'Orkest shadows the previous sidebar')
  assert.equal(occupied[0]?.options.priority ?? 0, 0, 'the Orkest entry is the priority-0 winner')
  assert.equal(core.specDynamic('sidebar.settings')?.kind, 'single', 'settings seat is declared while Orkest occupies the sidebar')
  assert.equal(core.specDynamic('sidebar.workspaces')?.kind, 'single', 'workspaces seat is declared while Orkest occupies the sidebar')
  assert.deepEqual(core.entriesOfSlot('main').map(entry => entry.options.key), [ORKEST_PANEL_KEY])
  assert.deepEqual(panels, [ORKEST_PANEL_KEY], 'install selects the workbench once (BUG-20261006002)')

  dispose()

  const restored = core.entriesOfSlot('sidebar')
  assert.deepEqual(restored, [previous], 'disposing restores the previous sidebar occupant')
  assert.equal(core.specDynamic('sidebar.settings'), undefined, 'the settings seat collapses with the Orkest entry')
  assert.equal(core.specDynamic('sidebar.workspaces'), undefined, 'the workspaces seat collapses with the Orkest entry')
  assert.deepEqual(core.entriesOfSlot('main'), [], 'no Orkest main panel survives disposal')
  assert.deepEqual(core.entries('sidebar'), [previous], 'the raw ledger keeps no Orkest sidebar entry')

  dispose()
  assert.deepEqual(core.entriesOfSlot('sidebar'), [previous], 'disposal is idempotent')
})

test('BUG-20261006002：启动即落在任务工作面——main 条目注册之后选中 orkest-workbench；main 座位晚到也照样选中', () => {
  const { host, core, panels } = createBench()
  const dispose = installOrkestUi(host, { Rail: Comp, Workbench: Comp })
  assert.deepEqual(panels, [], 'main 座位未声明时不导航（选未注册的键会抛错）')
  core.register({ name: 'root', children: { sidebar: { kind: 'single', scope: 'root' }, main: { kind: 'keyed', scope: 'root' } } } as never, Comp)
  assert.deepEqual(panels, [ORKEST_PANEL_KEY], '座位一声明、条目注册后立即选中工作面')
  dispose()
  assert.deepEqual(panels, [ORKEST_PANEL_KEY], '卸载不再导航（上游 retainMainPanels 自行回落到会话）')
})

test('F009 T013：main 条目在 children 里声明 task.view（keyed/root）与 orkest.run.trajectory（single/session），卸载后座位随之收回', () => {
  const { host, core } = createBench()
  core.register({ name: 'root', children: { sidebar: { kind: 'single', scope: 'root' }, main: { kind: 'keyed', scope: 'root' } } } as never, Comp)
  const dispose = installOrkestUi(host, { Rail: Comp, Workbench: Comp })
  assert.deepEqual([core.specDynamic('task.view')?.kind, core.specDynamic('task.view')?.scope], ['keyed', 'root'])
  assert.deepEqual([core.specDynamic('orkest.run.trajectory')?.kind, core.specDynamic('orkest.run.trajectory')?.scope], ['single', 'session'])
  dispose()
  assert.equal(core.specDynamic('task.view'), undefined)
  assert.equal(core.specDynamic('orkest.run.trajectory'), undefined)
})

test('F009 T023：提供 TrajectoryContent 时 orkest.run.trajectory 有唯一条目（main 声明后才注入），卸载后收回', () => {
  const { host, core } = createBench()
  core.register({ name: 'root', children: { sidebar: { kind: 'single', scope: 'root' }, main: { kind: 'keyed', scope: 'root' } } } as never, Comp)
  const Trajectory = (): null => null
  const dispose = installOrkestUi(host, { Rail: Comp, Workbench: Comp, TrajectoryContent: Trajectory })
  assert.equal(core.entriesOfSlot('orkest.run.trajectory').length, 1)
  dispose()
  assert.equal(core.entriesOfSlot('orkest.run.trajectory').length, 0)
})

test('F052 FR-007（#22）：提供 RailOpener 时占 shell.leading（ui-sidebar 停用后无人占），注入的 toggleSidebar 走 layout；卸载后收回', () => {
  const { host, core } = createBench()
  let toggles = 0
  core.register({ name: 'root', children: { sidebar: { kind: 'single', scope: 'root' }, main: { kind: 'keyed', scope: 'root' }, 'shell.leading': { kind: 'single', scope: 'root' } } } as never, Comp)
  const Opener = (): null => null
  let injected: (() => Record<string, unknown>) | undefined
  const slots = { ...host.slots, register: (options: Parameters<typeof host.slots.register>[0], component: unknown) => {
    if (options.name === 'shell.leading') injected = options.inject
    return host.slots.register(options, component)
  } }
  const dispose = installOrkestUi({ ...host, slots, layout: { ...host.layout, toggleSidebar() { toggles++ } } }, { Rail: Comp, Workbench: Comp, RailOpener: Opener })
  assert.equal(core.entriesOfSlot('shell.leading').length, 1, 'shell.leading 有唯一条目')
  const face = injected?.() as { toggleSidebar?: () => void } | undefined
  face?.toggleSidebar?.()
  assert.equal(toggles, 1, '打开按钮经 layout.toggleSidebar 展开抽屉')
  dispose()
  assert.equal(core.entriesOfSlot('shell.leading').length, 0)
})

/** 最小 locale 替身：活动语言 + 订阅者集合（同上游 `ctx.locale.subscribe` 的形状）。 */
const fakeLocale = (initial: 'zh' | 'en') => {
  const listeners = new Set<() => void>()
  let active = initial
  return {
    get active() { return active },
    listeners,
    locale: { subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn) } } },
    switchTo(next: 'zh' | 'en') { active = next; for (const fn of listeners) fn() },
  }
}

test('F033-CODE-023：插件区标签随语言切换重算（label thunk 按活动语言求值），并通知竖栏', () => {
  const lang = fakeLocale('zh')
  const label = (): string => (lang.active === 'zh' ? '证据' : 'Evidence')
  const slots: OrkestSlots = {
    inject: () => () => {},
    register: () => () => {},
    entriesOfSlot: key => (key === 'sidebar.panellist' ? [{ options: { id: 'evidence', order: 1, label } }] : []),
    subscribe: () => () => {},
  }
  const { store, effects } = pluginPanelSource(slots, lang.locale)
  assert.deepEqual(store.getSnapshot().map(p => p.label), ['证据'])
  let notified = 0
  store.subscribe(() => { notified++ })
  lang.switchTo('en')
  assert.deepEqual(store.getSnapshot().map(p => p.label), ['Evidence'], '切语言后标签跟着换')
  assert.equal(notified, 1, '竖栏收到一次通知')
  lang.switchTo('en')
  assert.equal(notified, 1, '结果没变不通知')
  for (const off of effects) off()
  assert.equal(lang.listeners.size, 0, '卸载时退订 locale')
})

test('F033-CODE-023：installOrkestUi 把 host.locale 接进竖栏的插件区快照源，卸载后退订', () => {
  const { host, core } = createBench()
  const lang = fakeLocale('zh')
  core.register({ name: 'root', children: { sidebar: { kind: 'single', scope: 'root' }, main: { kind: 'keyed', scope: 'root' } } } as never, Comp)
  const dispose = installOrkestUi({ ...host, locale: lang.locale }, { Rail: Comp, Workbench: Comp })
  assert.equal(lang.listeners.size, 1, '占住竖栏时订阅 locale')
  dispose()
  assert.equal(lang.listeners.size, 0, '卸载后退订')
})

type OptionalLocaleFace = ReturnType<typeof fakeLocale>['locale']

/** 轮询等条件成立（Cordis 的注入回调异步调度）。 */
const waitUntil = async (cond: () => boolean, tries = 200): Promise<boolean> => {
  for (let i = 0; i < tries; i++) { if (cond()) return true; await new Promise(r => setTimeout(r, 5)) }
  return cond()
}

test('F033-CODE-032：locale 在安装之后才出现——接上即订阅并立即重算一次，之后随切换重算；断开即退订', () => {
  const lang = fakeLocale('zh')
  const label = (): string => (lang.active === 'zh' ? '证据' : 'Evidence')
  const slots: OrkestSlots = {
    inject: () => () => {},
    register: () => () => {},
    entriesOfSlot: key => (key === 'sidebar.panellist' ? [{ options: { id: 'evidence', order: 1, label } }] : []),
    subscribe: () => () => {},
  }
  const relay = createLocaleRelay()
  const { store, effects } = pluginPanelSource(slots, relay.locale)
  assert.deepEqual(store.getSnapshot().map(p => p.label), ['证据'])
  let notified = 0
  store.subscribe(() => { notified++ })
  // 安装时宿主还没提供 locale；它出现前活动语言已经是英文（安装时求值的标签已过时）。
  lang.switchTo('en')
  assert.equal(lang.listeners.size, 0, '还没接上：真实 locale 无人订阅')
  const detach = relay.attach(lang.locale)
  assert.equal(lang.listeners.size, 1, '接上即订阅真实 locale')
  assert.deepEqual(store.getSnapshot().map(p => p.label), ['Evidence'], '接上时立即重算一次')
  assert.equal(notified, 1)
  lang.switchTo('zh')
  assert.deepEqual(store.getSnapshot().map(p => p.label), ['证据'], '之后随切换重算')
  assert.equal(notified, 2)
  detach()
  detach()
  assert.equal(lang.listeners.size, 0, '断开即退订（重复断开无副作用）')
  lang.switchTo('en')
  assert.equal(notified, 2, '断开后不再转发')
  for (const off of effects) off()
})

test('F033-CODE-032：经真实 Cordis 可选子作用域——locale 晚于 apply 提供也能接上，撤下服务或插件卸载即退订', async () => {
  const root = new Context()
  const relay = createLocaleRelay()
  let notified = 0
  relay.locale.subscribe(() => { notified++ })
  const fork = root.plugin({ name: 'orkest-core-ui-locale-probe', apply: (ctx: Context) => { injectOptionalLocale(ctx as unknown as OptionalInjector, relay) } })
  await new Promise(r => setTimeout(r, 20))
  assert.equal(notified, 0, 'locale 未提供：子作用域不激活')

  // 宿主的 locale 由另一个插件在本插件之后提供（真实宿主的装载顺序不受本插件控制）。
  const provideLocale = (locale: OptionalLocaleFace) =>
    root.plugin({ name: 'locale-provider', apply: (ctx: Context) => { ctx.provide('locale', locale) } })
  const first = fakeLocale('zh')
  const firstProvider = provideLocale(first.locale)
  assert.ok(await waitUntil(() => first.listeners.size === 1), 'locale 出现后订阅建立')
  assert.equal(notified, 1, '接上时重算一次')
  first.switchTo('en')
  assert.equal(notified, 2, '切换语言转发到竖栏')

  firstProvider.dispose()
  assert.ok(await waitUntil(() => first.listeners.size === 0), '服务撤下即退订')

  const second = fakeLocale('en')
  provideLocale(second.locale)
  assert.ok(await waitUntil(() => second.listeners.size === 1), '换一个 locale 重新接上')
  fork.dispose()
  assert.ok(await waitUntil(() => second.listeners.size === 0), '插件卸载即退订')
  assert.equal(first.listeners.size, 0)
})
