/**
 * Registration of the Orkest Core UI browser half. Deliberately free of React
 * and of the concrete Cordis context type: `index.ts` binds it to the live
 * client context, while tests exercise the registration/disposal ledger over a
 * `SlotCore`-backed host (see `tests/dispose.test.ts`).
 * @module @qiaozhi/orkest-core-ui/client/install
 */
import { resolveSlotLabel } from '@deepseek-ai/dsh-client-ui-slots'

import { ORKEST_PANEL_KEY, assertPanelKey } from './panel-key.ts'
import { pluginPanelsOf, samePanels } from './rail-model.ts'
import type { PluginPanel } from './rail-model.ts'

/** Effect shape an injection callback may return (matches dsh's SlotRegistry). */
export type OrkestEffect = (() => void) | Iterable<() => void>

/** Erase-view of the register options Orkest sends to the dsh slot registry. */
export interface OrkestRegisterOptions {
  readonly name: string
  readonly key?: string
  readonly id?: string
  readonly priority?: number
  readonly children?: Readonly<Record<string, { readonly kind: string; readonly scope: string }>>
  readonly inject?: () => Record<string, unknown>
}

/** Erase-view of one slot ledger entry (only the fields Orkest inspects). */
export interface OrkestStoredEntry {
  readonly options: {
    readonly key?: string
    readonly id?: string
    readonly priority?: number
    readonly order?: number
    readonly label?: unknown
  }
}

/** Minimal face of the dsh slot registry Orkest consumes. */
export interface OrkestSlots {
  inject(key: string, callback: () => OrkestEffect): () => void
  register(options: OrkestRegisterOptions, component: unknown): () => void
  entriesOfSlot(key: string): readonly OrkestStoredEntry[]
  /** 订阅某个 slot 的条目变化（竖栏插件区据此刷新）。 */
  subscribe(key: string, fn: () => void): () => void
}

/** Minimal face of `ctx.layout` Orkest consumes. */
export interface OrkestLayout {
  selectPanel(key: string | null): void
  toggleSidebar(): void
}

/** Minimal face of `ctx.locale` Orkest consumes：活动语言切换时通知（同上游 ui-sidebar 的 `ctx.locale.subscribe`）。 */
export interface OrkestLocale {
  subscribe(fn: () => void): () => void
}

/**
 * F033-CODE-032：`ctx.locale` 在宿主里可能晚于本插件 apply 才提供（也可能中途撤下再换一个），apply 时 `get` 一次会拿到
 * undefined、订阅永远建立不起来。中继先交给竖栏一个稳定的订阅面，真实 locale 出现时再接上（`attach`）、退场时断开。
 */
export interface LocaleRelay {
  /** 交给 `installOrkestUi` 的稳定订阅面：接没接上真实 locale 都可以订阅。 */
  readonly locale: OrkestLocale
  /** 接上真实 locale：转发它的切换通知，并立即通知一次（接上前求值的标签可能已不是当前语言）。返回断开函数。 */
  attach(real: OrkestLocale): () => void
}

/** 建一个 locale 中继（见 {@link LocaleRelay}）。 */
export function createLocaleRelay(): LocaleRelay {
  const listeners = new Set<() => void>()
  const notify = (): void => { for (const fn of listeners) fn() }
  return {
    locale: { subscribe(fn) { listeners.add(fn); return () => { listeners.delete(fn) } } },
    attach(real) {
      const off = real.subscribe(notify)
      notify()
      let attached = true
      return () => {
        if (!attached) return
        attached = false
        off()
      }
    },
  }
}

/** Cordis 可选子作用域的最小面（`ctx.inject(deps, fn)`：依赖齐了调 fn，撤下或卸载时调它返回的清理函数）。 */
export interface OptionalInjector {
  inject(deps: readonly string[], fn: (scope: { locale: OrkestLocale }) => () => void): void
}

/**
 * 把宿主的 `locale` 服务按可选子作用域接进中继（F033-CODE-032）：不进顶层 `inject` 硬依赖——缺了它整个工作面不激活、
 * 用户只看到空白，代价远大于标签停在旧语言；服务出现即接上并重算一次，撤下（或本插件卸载）即退订。
 */
export function injectOptionalLocale(ctx: OptionalInjector, relay: LocaleRelay): void {
  ctx.inject(['locale'], scope => relay.attach(scope.locale))
}

/** The dsh client services the browser half binds to. */
export interface OrkestClientHost {
  readonly slots: OrkestSlots
  readonly layout: OrkestLayout
  /**
   * 插件区标签随语言切换重算（F033-CODE-023）；`index.ts` 总是传入 {@link LocaleRelay} 的订阅面（真实 locale 可能晚到，
   * F033-CODE-032），缺席只用于不关心语言的测试台。
   */
  readonly locale?: OrkestLocale
}

/** A component shape acceptable to the erase-view register face. */
export type OrkestComponent = (props: never) => unknown

/** The components the registrations render. */
export interface OrkestComponents {
  readonly Rail: OrkestComponent
  readonly Workbench: OrkestComponent
  /** F009：`orkest.run.trajectory` 座位的条目（渲染 conversation.content、视图固定 trajectory）。 */
  readonly TrajectoryContent?: OrkestComponent
  /** F011：`orkest.threads.native` 座位的条目（会话面 dsh 分类右侧的原生会话，带输入框）。 */
  readonly NativeConversation?: OrkestComponent
  /** F052：`shell.leading` 座位的条目——窄屏抽屉（< 768px）下打开竖栏的按钮（上游占用者 ui-sidebar 已停用）。 */
  readonly RailOpener?: OrkestComponent
  readonly Titlebar?: OrkestComponent
}

/** F009：`main` 条目声明的子座位（spec IR-001；design §4 座位表）。 */
export const MAIN_CHILDREN = {
  'task.view': { kind: 'keyed', scope: 'root' },
  'orkest.run.trajectory': { kind: 'single', scope: 'session' },
  'orkest.threads.native': { kind: 'single', scope: 'session' },
} as const

/**
 * F033 T023（`FR-007`，静默失效 #4）：竖栏替换了上游 `ui-sidebar`（bundle 已停用它），上游声明的座位逐个重声明并有落点。
 * `sidebar.workspaces` **只声明不渲染**：声明它是为了让嵌套的 `sidebar.workspaces.directoryFlow` 座位存在（会话首页的
 * 「添加工作区」依赖它），渲染它则会把 dsh 工作区浏览器放进竖栏（违反 ADR-0007）——偏离上游 RendersCheck 规范，由
 * `rail.spec.ts` 与 `dispose.test.ts` 锁定。集合与上游逐座相等由 `upstream-contract.test.ts` 守。
 */
export const SIDEBAR_CHILDREN = {
  'sidebar.settings': { kind: 'single', scope: 'root' },
  'sidebar.workspaces': { kind: 'single', scope: 'root' },
  'sidebar.panellist': { kind: 'list', scope: 'root' },
  'sidebar.footer.action': { kind: 'list', scope: 'root' },
  'sidebar.toggle.badge': { kind: 'single', scope: 'root' },
} as const

/** 已登记放弃、不重声明的上游座位（每座写明理由；注册者在 Orkest 竖栏下不出现是有意的）。 */
export const ABANDONED_SIDEBAR_SEATS = {
  // ADR-0010 决策 5：品牌由 dsh 原样保留在别处，竖栏不放品牌。
  'sidebar.brand.mark': { kind: 'single', scope: 'root' },
  'sidebar.brand.name': { kind: 'single', scope: 'root' },
  // F052（dsh 0.2.2 新增，5ff29190ed）：ui-sidebar 面板列表的「更多」菜单，登记者是 web-app 默认装的 ui-entry-customization
  //（插件浏览与 Creator 草稿）。Orkest 竖栏没有「更多」菜单，插件浏览走 dsh 插件面板（ADR-0010 修订 16）。
  'sidebar.panellist.actions': { kind: 'list', scope: 'root' },
  // F052（dsh 0.2.2 新增，b8c33a1504）：包住 ui-sidebar「新会话」行的 HOC，唯一登记者是 experimental 的 deepseek-chat-import
  //（正式产品不得依赖）。Orkest 竖栏没有 dsh 的「新会话」行。
  'sidebar.session.action': { kind: 'hoc', scope: 'root' },
} as const

/** dsh 的 HostObservable 形状（getSnapshot / subscribe）；框架把 `hooks.panels` 绑定成竖栏的 `usePanels`。 */
export interface PanelSnapshot {
  getSnapshot(): readonly PluginPanel[]
  subscribe(fn: () => void): () => void
}

/**
 * 插件区面板的快照源：订阅 `main` 与 `sidebar.panellist`，派生出排除 Orkest 自身的面板列表；结果没变不通知。
 * 也订阅语言切换：注册时的 label 可以是随活动语言求值的 thunk，不重算插件区标签就停在旧语言（F033-CODE-023，
 * 照上游 ui-sidebar 的 `ctx.locale.subscribe(syncPanels)`）。
 * 不用 dsh-client-store：本模块要能在 node 测试里直接装载（那个包要求 React 侧的 peer）。
 */
export function pluginPanelSource(slots: OrkestSlots, locale?: OrkestLocale): { store: PanelSnapshot; effects: (() => void)[] } {
  const derive = (): readonly PluginPanel[] => pluginPanelsOf(slots.entriesOfSlot('main'), slots.entriesOfSlot('sidebar.panellist'), label => resolveSlotLabel(label as never))
  let snapshot = derive()
  const listeners = new Set<() => void>()
  const sync = (): void => {
    const next = derive()
    if (samePanels(snapshot, next)) return
    snapshot = next
    for (const fn of listeners) fn()
  }
  const store: PanelSnapshot = { getSnapshot: () => snapshot, subscribe: fn => { listeners.add(fn); return () => { listeners.delete(fn) } } }
  return { store, effects: [slots.subscribe('main', sync), slots.subscribe('sidebar.panellist', sync), ...(locale === undefined ? [] : [locale.subscribe(sync)])] }
}

/**
 * Register the Orkest rail (occupying the `sidebar` single slot) and the
 * workbench (the `main` keyed panel).
 *
 * The rail re-declares the shipped sidebar's `sidebar.settings` and
 * `sidebar.workspaces` seats, which is valid only because
 * `bundle/cordis.patch.yml` disables the shipped `ui-sidebar` occupant; the
 * guards keep the reserved `main` key out of the registry. Once the workbench
 * entry is registered it is selected, so startup lands on it (BUG-20261006002).
 * @param host - the client slots + layout services.
 * @param components - the rail and workbench components.
 * @returns a disposer removing both registrations and their declarations.
 */
export function installOrkestUi(host: OrkestClientHost, components: OrkestComponents): () => void {
  const disposeSidebar = host.slots.inject('sidebar', () => {
    const panels = pluginPanelSource(host.slots, host.locale)
    const disposeEntry = host.slots.register({
      name: 'sidebar',
      children: SIDEBAR_CHILDREN,
      inject: () => ({
        selectPanel: (key: string | null): void => { host.layout.selectPanel(key) },
        toggleSidebar: (): void => { host.layout.toggleSidebar() },
        hooks: { panels: panels.store },
      }),
    }, components.Rail)
    return [...panels.effects, disposeEntry]
  })

  const disposePanel = host.slots.inject('main', () => {
    // Guards the module constant against a future edit; foreign registrants are
    // already rejected by dsh's own slot registry on duplicate keys.
    assertPanelKey(ORKEST_PANEL_KEY)
    // F009：工作面声明两个子座位（类型见 `@qiaozhi/orkest-contracts/client`）——插件视图 `task.view` 与轨迹副栏
    // `orkest.run.trajectory`。「声明即占有」：不在这里声明就渲染会抛 SlotOwnershipError；卸载时随条目收回。
    const disposeEntry = host.slots.register({ name: 'main', key: ORKEST_PANEL_KEY, children: MAIN_CHILDREN }, components.Workbench)
    // BUG-20261006002：任务是默认入口（基线稿 design.md §左栏）。上游布局 store 的 activePanelId 初始为 null（会话页）
    // 且不持久化，所以条目注册后选中工作面一次；必须在 register 之后——上游对未注册的键直接抛错。
    host.layout.selectPanel(ORKEST_PANEL_KEY)
    return disposeEntry
  })

  const trajectory = components.TrajectoryContent
  const disposeTrajectory = trajectory === undefined
    ? () => {}
    : host.slots.inject('orkest.run.trajectory', () => host.slots.register({ name: 'orkest.run.trajectory' }, trajectory))

  // F052（#22）：抽屉模式下收起的竖栏不可见，打开按钮在 `shell.leading`；ui-sidebar 停用后由 Orkest 占这个座位。
  const opener = components.RailOpener
  const disposeOpener = opener === undefined
    ? () => {}
    : host.slots.inject('shell.leading', () => host.slots.register({ name: 'shell.leading', inject: () => ({ toggleSidebar: (): void => { host.layout.toggleSidebar() } }) }, opener))

  const titlebar = components.Titlebar
  const disposeTitlebar = titlebar === undefined
    ? () => {}
    : host.slots.inject('shell.overlay', () => host.slots.register({ name: 'shell.overlay', id: 'orkest.workbench-titlebar' }, titlebar))

  const nativeConversation = components.NativeConversation
  const disposeNative = nativeConversation === undefined
    ? () => {}
    : host.slots.inject('orkest.threads.native', () => host.slots.register({ name: 'orkest.threads.native' }, nativeConversation))

  return () => {
    disposeNative()
    disposeTitlebar()
    disposeOpener()
    disposeTrajectory()
    disposePanel()
    disposeSidebar()
  }
}
