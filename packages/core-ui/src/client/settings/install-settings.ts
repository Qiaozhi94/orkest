/**
 * F013（`FR-001`；design §2「架构与模块边界」）—— 把 Orkest 的设置页挂进 dsh 设置壳（`settings.section`，排在 dsh 自带页之后）。
 *
 * 编辑某个命名空间的页按该命名空间**在服务**注册（`configForms.whileServed`，`up:client/ui-settings/src/client/config-form.ts:300-306`）：
 * 插件没装、被停用或宿主不在本机（settings 为 memory 模式，`whileServed` 不触发）时页面不出现。不停用设置壳、不重声明它的座位。
 * `configForms` 与 `remote.settings` 都经可选注入：缺了它们只是没有设置页，工作面照常。
 * @module @qiaozhi/orkest-core-ui/client/settings/install-settings
 */
import type { CoreConnection } from '../connection.ts'
import type { OrkestSlots } from '../install.ts'
import { COLLAB_NS, COLLAB_SECTION } from './collab-model.ts'
import { EXECUTORS_SECTION, EXECUTOR_NAMESPACES } from './executors-model.ts'
import { REPOS_SECTION } from './repos-model.ts'
import { ABOUT_ITEM } from './about-model.ts'
import { PLUGIN_ROWS, rowConfigKey } from '../plugin-bundles.ts'
import type { RowKind } from '../plugin-bundles.ts'
import type { CoreReadiness } from '../core-readiness.ts'
import { writeDepsOf } from './settings-host.ts'
import { publishSettingsAccess } from './settings-access.ts'
import type { ConfigFormsLike, SettingsWriteDeps } from './settings-host.ts'
import type { SettingsMutateLike } from '@qiaozhi/orkest-contracts'

export interface SettingsScope {
  readonly slots: OrkestSlots
  readonly configForms: ConfigFormsLike
  readonly remote: { readonly settings: SettingsMutateLike }
}

export interface SettingsInjector {
  inject(deps: readonly string[], fn: (scope: SettingsScope) => () => void): void
}

/** 各页组件的工厂（由客户端入口传入：组件是 .tsx，这里保持纯 .ts、可在 node 下测）。 */
export interface SectionDeps {
  readonly forms: ConfigFormsLike
  readonly write: SettingsWriteDeps
  readonly connection: CoreConnection
  /**
   * 打开 dsh 插件面板里某个 bundle（经可选的 `pluginNavigation`）。能打开时先调 `beforeOpen`（设置页里是 `close()`）再跳；
   * 面板不在返回 false、什么都不做（设置页留着写明原因）。
   */
  readonly openPluginBundle: (packageName: string, beforeOpen?: () => void) => boolean
  /** 选中 Orkest 工作面（与竖栏同口径，`selectPanel(ORKEST_PANEL_KEY)`）。 */
  readonly selectOrkest: () => void
}

export interface SettingsSectionFactories {
  readonly collab: (deps: SectionDeps) => unknown
  readonly executors: (deps: SectionDeps) => unknown
  readonly repos: (deps: SectionDeps) => unknown
  /** 常规页「Orkest」一行（`settings.general.item`）。 */
  readonly about: (deps: SectionDeps & { readonly readiness?: CoreReadiness }) => unknown
  /** 插件面板行详情的配置页（`plugins.row.config`）。 */
  readonly rowConfig: (deps: SectionDeps, row: { readonly rowId: string; readonly kind: RowKind }) => unknown
}

export interface InstallSettingsDeps {
  readonly connection: CoreConnection
  readonly sections: SettingsSectionFactories
  readonly frame?: unknown
  readonly workbenchAvailability?: unknown
  readonly icons?: Readonly<Record<string, unknown>>
  readonly openPluginBundle: (packageName: string, beforeOpen?: () => void) => boolean
  readonly selectOrkest: () => void
  /** Core 是否在跑（常规页 Orkest 行的 Core 状态）；缺省按「检查中」。 */
  readonly readiness?: CoreReadiness
}

export const SETTINGS_DEPS = ['slots', 'configForms', 'remote', 'remote.settings'] as const

/** 登记一个设置页：`settings.section` 的条目（owner props 只有 `close()`，`up:client/ui-settings/src/client/contract/slots.ts:57,126`）。 */
export function registerSection(slots: OrkestSlots, section: { readonly id: string; readonly order: number; readonly label: string }, component: unknown): () => void {
  return slots.inject('settings.section', () => slots.register({ name: 'settings.section', id: section.id, order: section.order, label: () => section.label } as never, component))
}

/** 「代码仓」页不编辑配置命名空间：随 Core 的项目服务在而注册、撤销即注销（Core 未就绪时项目服务不在，页面不出现）。 */
export function whileProjectsServed(connection: CoreConnection, register: () => () => void): () => void {
  let off: (() => void) | undefined
  const sync = (): void => {
    const served = connection.get()?.projects !== undefined
    if (served && off === undefined) off = register()
    else if (!served && off !== undefined) { off(); off = undefined }
  }
  const unsubscribe = connection.subscribe(sync)
  sync()
  return () => { unsubscribe(); off?.(); off = undefined }
}

/** 按命名空间在服务注册的各页：「任务与协作」随 Core 服务行；「执行器」随任一执行器行（页内再按在服务的命名空间增减分组）。 */
export function installSettingsSections(scope: SettingsScope, deps: InstallSettingsDeps): () => void {
  const forms = scope.configForms
  const write = writeDepsOf(forms, scope.remote.settings)
  const section: SectionDeps = { forms, write, connection: deps.connection, openPluginBundle: deps.openPluginBundle, selectOrkest: deps.selectOrkest }
  const offs = [
    ...(!deps.workbenchAvailability ? [] : [registerSection(scope.slots, {
      id: 'orkest-brief', order: 90, label: '工作台',
    }, deps.workbenchAvailability)]),
    ...Object.entries(deps.icons ?? {}).map(([id, component]) => scope.slots.inject('settings.section.icon', () =>
      scope.slots.register({ name: 'settings.section.icon', id } as never, component))),
    ...(!deps.frame ? [] : [scope.slots.inject('settings.action', () =>
      scope.slots.register({ name: 'settings.action', id: 'orkest-settings-frame', order: -1 } as never, deps.frame))]),
    // F050：同一份配置读写入口给运行时页 agy tab 的账号小节用（设置服务在才有）。
    publishSettingsAccess({ forms, write }),
    // 常规页「Orkest」一行：常驻（不编辑配置命名空间；Core 未就绪时照样出现并写明原因）。
    scope.slots.inject('settings.general.item', () => scope.slots.register({ name: 'settings.general.item', id: ABOUT_ITEM.id, order: ABOUT_ITEM.order } as never, deps.sections.about({ ...section, ...(deps.readiness === undefined ? {} : { readiness: deps.readiness }) }))),
    // 插件面板行详情的配置页：常驻登记（行停用时页面写明没在运行），键 `<包名>#<行 id>`。
    ...PLUGIN_ROWS.map(row => scope.slots.inject('plugins.row.config', () => scope.slots.register({ name: 'plugins.row.config', key: rowConfigKey(row.bundle, row.rowId) }, deps.sections.rowConfig(section, row)))),
    whileProjectsServed(deps.connection, () => registerSection(scope.slots, REPOS_SECTION, deps.sections.repos(section))),
    forms.whileServed([COLLAB_NS], () => registerSection(scope.slots, COLLAB_SECTION, deps.sections.collab(section))),
    forms.whileServed(EXECUTOR_NAMESPACES, () => registerSection(scope.slots, EXECUTORS_SECTION, deps.sections.executors(section))),
  ]
  return () => { for (const off of offs.reverse()) off() }
}

export function installSettings(ctx: SettingsInjector, deps: InstallSettingsDeps): void {
  ctx.inject(SETTINGS_DEPS, scope => installSettingsSections(scope, deps))
}
