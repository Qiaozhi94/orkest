/**
 * Orkest Core UI, browser half. Binds the live client context to the
 * registration in `install.ts`, and connects the workbench to the Core
 * services: once core-service's browser half has mounted its Typert Remote,
 * the four `remote.orkest*` namespaces become injectable services; the
 * workbench shows a connecting state until then (no value-import of
 * core-service — silent-failure list #5).
 * @module @qiaozhi/orkest-core-ui/client
 */
import type { Context } from '@deepseek-ai/cordis'
import type { OrkestWorkbench } from '@qiaozhi/orkest-contracts/client'
// Type-only: pulls ui-layout's `ctx.layout` Context merge and the SlotMap keys.
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
// Type-only: pulls ui-renderer's `ctx.slots` Context merge.
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import { createCoreConnection } from './connection.ts'
import { createCoreReadiness } from './core-readiness.ts'
import type { InventoryEntry } from './core-readiness.ts'
import { capabilitiesApiOf, coordinatorApiOf, coreApiOf, OPTIONAL_REMOTE_SERVICES, policyApiOf, projectsApiOf, REMOTE_SERVICES } from './data/api.ts'
import { runtimeManagementApiOf } from './data/runtime-api.ts'
import { directoryPickerApiOf } from './data/directory-picker-api.ts'
import type { RemoteNamespaces } from './data/api.ts'
import { createWorkbenchStore } from './data/store.ts'
import { titlebarOf } from './views/task-titlebar.tsx'
import { createLocaleRelay, injectOptionalLocale, installOrkestUi } from './install.ts'
import { createArchiveKeeper } from './archive-keeper.ts'
import { ORKEST_PANEL_KEY } from './panel-key.ts'
import type { OptionalInjector } from './install.ts'
import { createCapabilityInvalidation, createRenderErrors, slotHostOf } from './plugin-host.ts'
import type { SessionsLike, SlotsLike, WorkbenchHost } from './plugin-host.ts'
import { railWith } from './rail.tsx'
import { RailOpener } from './rail-opener.tsx'
import { createInitialPanelGuard } from './rail-model.ts'
import { workbenchOf } from './workbench.tsx'
import { TrajectoryContent } from './views/task/trajectory-content.tsx'
import { NativeConversation } from './views/threads/native-conversation.tsx'
import type { NativeServices } from './views/threads/native-services.ts'
import { surfaceState } from './surface-state.ts'
import { threadsPending, threadsViewing } from './threads-nav.ts'
import { tasksViewing } from './tasks-viewing.ts'
import { createWorkbenchService } from './workbench-service.ts'
import { settingsFrameOf, settingsIcons, WorkbenchAvailability } from './settings/settings-frame.tsx'
import { installSettings } from './settings/install-settings.ts'
import { collabSectionOf } from './settings/collab-section.tsx'
import { executorsSectionOf } from './settings/executors-section.tsx'
import { reposSectionOf } from './settings/repos-section.tsx'
import { aboutItemOf } from './settings/about-item.tsx'
import { rowConfigOf } from './settings/row-config.tsx'
import { openPluginBundleOf } from './plugin-bundles.ts'
import type { PluginNavigationLike } from './plugin-bundles.ts'
import type { SettingsInjector } from './settings/install-settings.ts'
import { registerHostThemeBridge } from './theme-sync.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** F020 IR-002：当前工作面选中项 + 打开目标（给不挂 `task.view` 的插件，如通知）。 */
    orkestWorkbench: OrkestWorkbench
  }
}

/**
 * Cordis services this browser half needs: the slot registry and ctx.layout. `ctx.locale` 可选（F033-CODE-023 / 032：经可选
 * 子作用域，出现即订阅、插件区标签随语言切换重算）——不进硬依赖，缺了它整个工作面不激活、用户只看到空白，代价远大于标签停在旧语言。
 */
export const inject = ['slots', 'layout'] as const

interface RemoteScope {
  readonly remote: RemoteNamespaces
}

/**
 * Attach the Orkest rail and workbench to the running dsh client.
 * @param ctx - client root Cordis context.
 */
export function apply(ctx: Context): void {
  const connection = createCoreConnection()
  // F009 T021：插件视图宿主要知道 task.view 已注册的 key、捕获插件组件的渲染错误、能打开 dsh 的插件管理页。
  const slots = ctx.slots as unknown as SlotsLike
  // F009 T024：插件状态的尽力刷新——remote 事件经注入拿到 `remote` 后订阅，connection/reset 是本地事件。
  const remoteHandlers = new Set<() => void>()
  const invalidation = createCapabilityInvalidation({
    onRemote: (_event, fn) => { remoteHandlers.add(fn); return () => { remoteHandlers.delete(fn) } },
    onLocal: (event, fn) => (ctx as unknown as { on(e: string, f: () => void): () => void }).on(event, fn),
  })
  ;(ctx as unknown as { inject(deps: readonly string[], fn: (scope: { remote: { $on(e: string, f: () => void): () => void } }) => () => void): void })
    .inject(['remote'], scope => scope.remote.$on('plugin-manager/changed', () => { for (const h of remoteHandlers) h() }))
  ctx.effect(() => () => { invalidation.dispose() }, 'orkest-core-ui: capability invalidation')
  let shortcuts: import('./views/shortcuts.ts').ShortcutService | undefined
  const shortcutListeners = new Set<() => void>()
  ;(ctx as unknown as { inject(deps: readonly string[], fn: (scope: { shortcuts: typeof shortcuts }) => () => void): void }).inject(['shortcuts'], scope => {
    shortcuts = scope.shortcuts
    for (const listener of shortcutListeners) listener()
    return () => { shortcuts = undefined; for (const listener of shortcutListeners) listener() }
  })
  let sessions: SessionsLike | undefined
  // F011：会话面 dsh 分类的三个 dsh 客户端服务，各自可选注入（缺席不拖住工作面；dsh 分类给缺失态）。
  let native: NativeServices = {}
  const sessionListeners = new Set<() => void>()
  // F011-CODE-012：归档后的回选只在主区被清空时生效；经 Orkest 入口（竖栏 / 工作面）的主动导航先取消它。
  const archiveKeeper = createArchiveKeeper({
    ownKey: ORKEST_PANEL_KEY,
    select: () => { ctx.layout.selectPanel(ORKEST_PANEL_KEY as never) },
    activePanel: () => (ctx.layout as unknown as { panelInfo?: { getSnapshot(): { activePanelId: string | null } } }).panelInfo?.getSnapshot().activePanelId,
  })
  const layout = { ...ctx.layout, selectPanel: (key: string | null) => { archiveKeeper.cancel(); ctx.layout.selectPanel(key as never) }, toggleSidebar: () => { ctx.layout.toggleSidebar() } }
  // F046 T003：竖栏启动期回选守卫提到插件级，程序化跳到 dsh 会话页（在终端登录）时也能解除。
  const initialPanelGuard = createInitialPanelGuard()
  const workbenchHost: WorkbenchHost = {
    ...slotHostOf(slots),
    shortcuts: () => shortcuts,
    subscribeShortcuts: listener => { shortcutListeners.add(listener); return () => { shortcutListeners.delete(listener) } },
    reload: () => { globalThis.location.reload() },
    sessions: () => sessions,
    native: () => native,
    subscribeSessions: listener => { sessionListeners.add(listener); return () => { sessionListeners.delete(listener) } },
    subscribeCapabilityChanges: listener => invalidation.subscribe(listener),
    selectPanel: key => { archiveKeeper.cancel(); ctx.layout.selectPanel(key as never) },
    activePanel: () => ctx.layout.panelInfo.getSnapshot().activePanelId,
    archiveKeeper,
    initialPanelGuard,
  }
  // BUG-20261012001：Core 服务是否真的在跑——网关答 service-unavailable 即弹阻断说明，按 dsh 插件清单（可选注入）点名缺的行；
  // 插件变化（装上缺的行）立即重探，恢复后重读任务列表。
  let inventory: (() => Promise<{ ok: boolean; value?: { entries: readonly InventoryEntry[] } }>) | undefined
  const readiness = createCoreReadiness({
    probe: () => {
      const current = connection.get()
      return current === undefined ? Promise.reject(new Error('Core 连接未建立')) : current.api.executors()
    },
    inventory: async () => {
      const r = await inventory?.()
      return r?.ok === true ? r.value?.entries : undefined
    },
    onRecovered: () => { connection.get()?.store.retryTaskList() },
  })
  workbenchHost.readiness = readiness
  workbenchHost.inventory = async () => { const r = await inventory?.().catch(() => undefined); return r?.ok === true ? r.value?.entries : undefined }
  ;(ctx as unknown as { inject(deps: readonly string[], fn: (scope: { remote: { pluginInventory: { list(): Promise<never> } } }) => () => void): void })
    .inject(['remote', 'remote.pluginInventory'], scope => {
      const ns = scope.remote.pluginInventory
      inventory = () => ns.list()
      return () => { inventory = undefined }
    })
  const offRecheck = invalidation.subscribe(() => { readiness.recheck() })
  ctx.effect(() => () => { offRecheck(); readiness.dispose() }, 'orkest-core-ui: core readiness')
  const renderErrors = createRenderErrors(workbenchHost)
  // F020 T005（IR-002）：客户端服务 `orkestWorkbench`——插件 `inject: ['orkestWorkbench']` 即可读「正在看哪个 Room」并请 Core 打开目标。
  const workbenchService = createWorkbenchService({
    panelInfo: ctx.layout.panelInfo, selectPanel: key => { workbenchHost.selectPanel(key) }, surface: surfaceState, connection, threadsPending, threadsViewing, tasksViewing,
  })
  ctx.reflect.provide('orkestWorkbench', workbenchService)
  workbenchHost.openTarget = ({ dispatchId, ...target }) => {
    void workbenchService.open({ ...target, ...(dispatchId === undefined ? {} : { ref: { kind: 'dispatch', id: dispatchId } }) })
  }
  ctx.effect(() => () => { workbenchService.dispose() }, 'orkest-core-ui: workbench service')
  // F009 T023：会话服务可选注入（轨迹副栏 retain 执行会话用）；缺席不拖住工作面。
  ;(ctx as unknown as { inject(deps: readonly string[], fn: (scope: { sessions: SessionsLike }) => () => void): void }).inject(['sessions'], scope => {
    sessions = scope.sessions
    native = { ...native, sessions: scope.sessions as unknown as NativeServices['sessions'] }
    for (const l of sessionListeners) l()
    return () => { sessions = undefined; native = { ...native, sessions: undefined }; for (const l of sessionListeners) l() }
  })
  // F046：右侧栏与网页终端同样可选注入（「在终端登录」用；缺席即降级，不拖住工作面）。
  for (const service of ['workspaces', 'uiWorkspace', 'sidebarRight', 'webTerminals'] as const) {
    ;(ctx as unknown as { inject(deps: readonly string[], fn: (scope: Record<string, unknown>) => () => void): void }).inject([service], scope => {
      native = { ...native, [service]: scope[service] }
      for (const l of sessionListeners) l()
      return () => { native = { ...native, [service]: undefined }; for (const l of sessionListeners) l() }
    })
  }
  ctx.effect(() => () => { renderErrors.dispose() }, 'orkest-core-ui: render errors')
  ctx.effect(() => () => { archiveKeeper.dispose() }, 'orkest-core-ui: archive keeper')
  // `ctx.locale` 的类型合并在 dsh-client-locale 里，本包不依赖它：按最小面取用。它可能晚于本插件 apply 才提供，
  // 所以竖栏拿的是中继，真实 locale 经可选子作用域出现时再接上、撤下时退订（F033-CODE-032；可选的理由见上）。
  const localeRelay = createLocaleRelay()
  installOrkestUi({ slots: ctx.slots, layout, locale: localeRelay.locale }, { Rail: railWith(initialPanelGuard), Workbench: workbenchOf(connection, workbenchHost, renderErrors), TrajectoryContent, NativeConversation, RailOpener, Titlebar: titlebarOf(connection, workbenchHost, listener => ctx.layout.panelInfo.subscribe(listener)) })
  injectOptionalLocale(ctx as unknown as OptionalInjector, localeRelay)
  // F013 FR-001：Orkest 设置页挂进 dsh 设置壳（按命名空间在服务注册；configForms / remote.settings 缺席只是没有设置页）。
  // F013：dsh 插件面板按包打开（可选的 pluginNavigation；T024 起工作面的「去启用 / 去配置」也走它）。
  let pluginNavigation: PluginNavigationLike | undefined
  ;(ctx as unknown as { inject(deps: readonly string[], fn: (scope: { pluginNavigation: typeof pluginNavigation }) => () => void): void })
    .inject(['pluginNavigation'], scope => { pluginNavigation = scope.pluginNavigation; return () => { pluginNavigation = undefined } })
  // F056-CODE-028：可选注入宿主 `ctx.theme`（`@deepseek-ai/dsh-client-ui-theme`），把 Orkest 主题切换直通宿主持久偏好并监听宿主外部切色。
  ;(ctx as unknown as {
    inject(
      deps: readonly string[],
      fn: (scope: {
        theme: { getTheme(): { readonly active: { readonly colorScheme: 'light' | 'dark' } }; setTheme(id: string): void }
        on(event: string, fn: (snap: { readonly active: { readonly colorScheme: 'light' | 'dark' } }) => void): () => void
      }) => () => void,
    ): void
  }).inject(['theme'], scope => {
    registerHostThemeBridge({
      getTheme: () => scope.theme.getTheme().active.colorScheme,
      setTheme: choice => { scope.theme.setTheme(choice) },
      subscribe: listener => scope.on('theme/change', snap => { listener(snap.active.colorScheme) }),
    })
    return () => { registerHostThemeBridge(undefined) }
  })
  const openPluginBundle = openPluginBundleOf({ navigation: () => pluginNavigation, selectPanel: key => { workbenchHost.selectPanel(key) } })
  workbenchHost.openPluginBundle = openPluginBundle
  installSettings(ctx as unknown as SettingsInjector, { connection, sections: { collab: collabSectionOf, executors: executorsSectionOf, repos: reposSectionOf, about: aboutItemOf, rowConfig: (deps, row) => rowConfigOf(deps, row, collabSectionOf(deps)) }, openPluginBundle, selectOrkest: () => { workbenchHost.selectPanel(ORKEST_PANEL_KEY) }, readiness, frame: settingsFrameOf(ctx.slots), workbenchAvailability: WorkbenchAvailability, icons: settingsIcons })
  const host = ctx as unknown as { inject(deps: readonly string[], fn: (scope: RemoteScope) => () => void): void }
  // 注入回调本身是一个插件函数：返回的清理函数在 Remote 命名空间撤销（或本插件卸载）时执行。
  // `remote` 本身也要注入：Cordis 不允许读取未声明依赖的属性（缺了它 `scope.remote` 直接抛错）。
  host.inject(['remote', ...REMOTE_SERVICES], scope => {
    const api = coreApiOf(scope.remote)
    const store = createWorkbenchStore(api)
    store.start()
    connection.set({ api, store })
    readiness.start()
    return () => { store.dispose(); connection.set(undefined) }
  })
  // F009：两个可选命名空间各自注入——缺席（例如宿主没有 loader 时的能力服务）不拖住上面的主连接（spec NFR-002）。
  const optional = (scope: unknown) => scope as { remote: Record<string, Record<string, (input: never) => Promise<unknown>>> }
  host.inject(['remote', OPTIONAL_REMOTE_SERVICES.coordinator], scope => {
    connection.patch({ coordinator: coordinatorApiOf(optional(scope).remote.orkestCoordinator ?? {}) })
    return () => { connection.patch({ coordinator: undefined }) }
  })
  host.inject(['remote', OPTIONAL_REMOTE_SERVICES.capabilities], scope => {
    connection.patch({ capabilities: capabilitiesApiOf(optional(scope).remote.orkestCapabilities ?? {}) })
    return () => { connection.patch({ capabilities: undefined }) }
  })
  // F018：审批策略服务（档位 / 红线 / 规则 / 记录）同样可选——缺席时任务头徽标照常显示，面板写明未就绪。
  host.inject(['remote', OPTIONAL_REMOTE_SERVICES.policy], scope => {
    connection.patch({ policy: policyApiOf(optional(scope).remote.orkestPolicy ?? {}) })
    return () => { connection.patch({ policy: undefined }) }
  })
  // F012：项目与代码仓服务同样可选——缺席时项目面写明未就绪，新建页只是选不了项目。
  host.inject(['remote', OPTIONAL_REMOTE_SERVICES.projects], scope => {
    connection.patch({ projects: projectsApiOf(optional(scope).remote.orkestProjects ?? {}) })
    return () => { connection.patch({ projects: undefined }) }
  })
  // F055：运行时 CLI 生命周期与模型级推荐参与服务（可选，旧 Host 缺席时退回只读浏览）。
  host.inject(['remote', OPTIONAL_REMOTE_SERVICES.runtime], scope => {
    connection.patch({ runtime: runtimeManagementApiOf(optional(scope).remote.orkestRuntime ?? {}) })
    return () => { connection.patch({ runtime: undefined }) }
  })
  // BUG-20261109002：dsh 宿主的目录选择 Remote（上游 workspace-controller 提供）——缺席时新建项目只能粘贴路径。
  host.inject(['remote', 'remote.directoryPicker'], scope => {
    connection.patch({ directoryPicker: directoryPickerApiOf((scope as { remote: { directoryPicker?: Record<string, (...args: never[]) => Promise<unknown>> } }).remote.directoryPicker ?? {}) })
    return () => { connection.patch({ directoryPicker: undefined }) }
  })
}
