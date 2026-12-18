/**
 * F009 T021 — 工作面对 dsh 宿主的最小依赖面（不依赖 React）：`task.view` 已注册的 key、插件视图的渲染错误、面板导航。
 *
 * 渲染错误经上游 `ctx.slots.onEntryError` 捕获（ADR-0010 决策 4 第 2 条），只记在当前页面（spec DR-002：不回写服务端），
 * 只提供错误消息；「是否已崩溃」看条目是否被上游退位（F009-CODE-001，见 plugin-view-model `pageFactsOf`）。
 * @module @qiaozhi/orkest-core-ui/client/plugin-host
 */
import type { PluginCapabilityAvailability, PluginCapabilityState } from '@qiaozhi/orkest-contracts'
import type { OrkestWorkbenchTarget, TaskActionView } from '@qiaozhi/orkest-contracts/client'

import type { ArchiveKeeper } from './archive-keeper.ts'
import type { InitialPanelGuard } from './rail-model.ts'
import type { CoreReadiness, InventoryEntry } from './core-readiness.ts'
import { pageFactsOf } from './views/task/plugin-view-model.ts'
import type { AvailabilityQuery } from './views/task/plugin-view-model.ts'
import type { PageFacts } from '@qiaozhi/orkest-core-domain'

export interface SlotEntryLike { readonly options: { readonly key?: string } }

/** 上游 `ctx.sessions` 用到的成员（结构类型，定义在轨迹模型里，这里只转出）。 */
import type { NativeServices } from './views/threads/native-services.ts'
export type { SessionsLike } from './views/task/trajectory-model.ts'
import type { SessionsLike } from './views/task/trajectory-model.ts'

import type { ShortcutService } from './views/shortcuts.ts'

export interface WorkbenchHost {
  shortcuts?(): ShortcutService | undefined
  subscribeShortcuts?(listener: () => void): () => void
  /** 原始登记（`ctx.slots.entries`），含已被崩溃退位的条目。 */
  entriesOf(slot: string): readonly (SlotEntryLike & { readonly options: { readonly id?: string } })[]
  /** 实际参与渲染的条目（`ctx.slots.entriesOfSlot`）：退位条目不在其中（F009-CODE-001）。 */
  liveEntriesOf(slot: string): readonly SlotEntryLike[]
  /** 座位登记变化（`ctx.slots.subscribe`，微任务合批；退位也经它通知）。F009-CODE-007。 */
  subscribeSlot(slot: string, listener: () => void): () => void
  /** 重新加载页面：退位的插件视图只有重新挂载客户端才会复活。 */
  reload(): void
  /** F009 T023：`ctx.sessions` 可选注入；缺席时轨迹副栏给说明文字。 */
  sessions(): SessionsLike | undefined
  /** F011：会话面 dsh 分类用的 dsh 客户端服务（`sessions` / `workspaces` / `uiWorkspace`，各自可选注入）；变化经 `subscribeSessions` 通知。 */
  native?(): NativeServices
  subscribeSessions(listener: () => void): () => void
  /** F009 T024：插件状态可能变了（尽力通知）。 */
  subscribeCapabilityChanges(listener: () => void): () => void
  onEntryError(fn: (slot: string, registration: SlotEntryLike, error: unknown) => void): () => void
  /** 打开 dsh 的某个 main 面板（未注册的面板上游会抛错）。 */
  selectPanel(key: string): void
  /** F038 UX-004：快捷键按当前激活面板判归属。 */
  activePanel?(): string | null
  /** F011-CODE-012：归档 dsh 会话后的回选器（插件级，工作面卸载后仍能选回）；缺席时不回选。 */
  archiveKeeper?: ArchiveKeeper
  /** F046 T003：竖栏启动期回选守卫（BUG-20261007004，插件级）；程序化跳到 dsh 会话页前调 `userSelected()` 解除，免得被弹回工作面。 */
  initialPanelGuard?: InitialPanelGuard
  /** BUG-20261012001：Core 服务是否真的在跑（缺 dsh 运行前置时弹阻断说明）；缺席时不检测。 */
  readiness?: CoreReadiness
  /** F014：dsh 插件清单（运行时 tab 三态用）；读不到为 undefined。 */
  inventory?(): Promise<readonly InventoryEntry[] | undefined>
  /**
   * F013 T024（DOC-017）：打开 dsh 插件面板里某个 bundle（经可选的 `pluginNavigation`，不在时退回插件面板）；打不开返回 false。
   * 能打开时先调 `beforeOpen`。包名取 `plugin-bundles.ts` 的 `ORKEST_BUNDLES`。
   */
  openPluginBundle?(packageName: string, beforeOpen?: () => void): boolean
  /** F014：打开某个 Room / 派工（运行中清单）。 */
  openTarget?(target: OrkestWorkbenchTarget & { readonly dispatchId?: string }): void
}

export interface RenderErrors {
  get(): Readonly<Record<string, string>>
  subscribe(listener: () => void): () => void
  dispose(): void
}

export function createRenderErrors(host: Pick<WorkbenchHost, 'onEntryError'>): RenderErrors {
  let errors: Readonly<Record<string, string>> = {}
  const listeners = new Set<() => void>()
  const emit = (): void => { for (const l of listeners) l() }
  const off = host.onEntryError((slot, registration, error) => {
    if (slot !== 'task.view' || registration.options.key === undefined) return
    errors = { ...errors, [registration.options.key]: error instanceof Error ? `${error.name}: ${error.message}` : String(error) }
    emit()
  })
  return {
    get: () => errors,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
    dispose() { off(); listeners.clear() },
  }
}

/**
 * F009 T024：插件状态的失效通知（design §5「availability 刷新」）——上游不提供订阅，只作尽力刷新：
 * `plugin-manager/changed` 经 api/remotes 的事件转发表送到浏览器（宿主没有插件管理器时永不触发），`connection/reset` 是本地事件。
 * 不订阅 Cordis 内部事件 `internal/status`。
 */
export interface CapabilityInvalidation {
  subscribe(listener: () => void): () => void
  dispose(): void
}

export function createCapabilityInvalidation(source: {
  onRemote(event: 'plugin-manager/changed', fn: () => void): () => void
  onLocal(event: 'connection/reset', fn: () => void): () => void
}): CapabilityInvalidation {
  const listeners = new Set<() => void>()
  const fire = (): void => { for (const l of listeners) l() }
  const offs = [source.onRemote('plugin-manager/changed', fire), source.onLocal('connection/reset', fire)]
  return {
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
    dispose() { for (const off of offs) off(); listeners.clear() },
  }
}

/**
 * F009-CODE-006 / 007：插件 tab 的 availability 查询与座位观察（不依赖 React，工作面经 useSyncExternalStore 读取）。
 * - `select(tab, capabilities)`：tab 或服务变化即重新查询（验收 ↔ 资源互切也算变化）；`tab` 为空 = 不在插件 tab。
 * - `task.view` 登记变化（插件在页卸载 / 条目退位）：`slotVersion` 加一让界面重算页面事实，同时刷新 availability；
 *   插件管理器变化同样刷新。读取失败进 `error` 态；先发后到的旧结果丢弃。
 */
export interface PluginTabSnapshot {
  readonly query: AvailabilityQuery
  readonly slotVersion: number
}

export interface PluginTabWatch {
  get(): PluginTabSnapshot
  subscribe(listener: () => void): () => void
  select(tab: string | undefined, capabilities: { list(): Promise<readonly PluginCapabilityAvailability[]> } | undefined): void
  refresh(): void
  dispose(): void
}

export function createPluginTabWatch(host: Partial<Pick<WorkbenchHost, 'subscribeSlot' | 'subscribeCapabilityChanges'>> | undefined): PluginTabWatch {
  let snap: PluginTabSnapshot = { query: { status: 'idle' }, slotVersion: 0 }
  const listeners = new Set<() => void>()
  let tab: string | undefined
  let caps: { list(): Promise<readonly PluginCapabilityAvailability[]> } | undefined
  let seq = 0
  const set = (next: Partial<PluginTabSnapshot>): void => { snap = { ...snap, ...next }; for (const l of listeners) l() }
  const query = (): void => {
    const mine = ++seq
    if (tab === undefined || caps === undefined) { if (snap.query.status !== 'idle') set({ query: { status: 'idle' } }); return }
    set({ query: { status: 'loading' } })
    caps.list().then(
      list => { if (mine === seq) set({ query: { status: 'ready', list } }) },
      (error: unknown) => { if (mine === seq) set({ query: { status: 'error', message: error instanceof Error ? error.message : String(error) } }) },
    )
  }
  const offs = [
    host?.subscribeSlot?.('task.view', () => { set({ slotVersion: snap.slotVersion + 1 }); if (tab !== undefined) query() }),
    host?.subscribeCapabilityChanges?.(() => { if (tab !== undefined) query() }),
  ]
  return {
    get: () => snap,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
    select(nextTab, nextCaps) {
      if (nextTab === tab && nextCaps === caps) return
      tab = nextTab
      caps = nextCaps
      query()
    },
    refresh: query,
    dispose() { for (const off of offs) off?.(); listeners.clear(); seq++ },
  }
}

/**
 * 按「key + 能力服务」取一次能力目录上的结果，并在能力可用性可能变了（`subscribeCapabilityChanges` = 插件管理器变化 / 连接重置）
 * 或 `task.view` 登记变化时重取（F016-CODE-050 / 067）。`select(capabilities, key)` 在 key 或服务变化时重取；
 * 先发后到的旧结果丢弃；读取失败或服务不在按 `empty`。
 */
export interface CapabilityQueryWatch<C, T> {
  get(): T
  subscribe(listener: () => void): () => void
  select(capabilities: C | undefined, key: string): void
  dispose(): void
}

type CapabilityHost = Partial<Pick<WorkbenchHost, 'subscribeSlot' | 'subscribeCapabilityChanges'>> | undefined

function createCapabilityQueryWatch<C, T>(host: CapabilityHost, empty: T, run: (capabilities: C) => Promise<T>): CapabilityQueryWatch<C, T> {
  let value = empty
  const listeners = new Set<() => void>()
  let caps: C | undefined
  let key: string | undefined
  let seq = 0
  const set = (next: T): void => { if (next === value) return; value = next; for (const l of listeners) l() }
  const query = (): void => {
    const mine = ++seq
    if (caps === undefined) { set(empty); return }
    run(caps).then(next => { if (mine === seq) set(next) }, () => { if (mine === seq) set(empty) })
  }
  const offs = [host?.subscribeCapabilityChanges?.(query), host?.subscribeSlot?.('task.view', query)]
  return {
    get: () => value,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
    select(nextCaps, nextKey) {
      if (nextCaps === caps && nextKey === key) return
      caps = nextCaps
      key = nextKey
      query()
    },
    dispose() { for (const off of offs) off?.(); listeners.clear(); seq++ },
  }
}

/**
 * F016 T009 / DOC-009（F016-CODE-050）：任务头的能力动作。key（任务 + tab）或服务变化时重取；能力可用性变化或 `task.view` 登记变化
 * 时也重取——停在同一 tab 时停用 Evidence，「验收」随之消失。读取失败按没有动作。
 */
export type TaskActionsWatch = CapabilityQueryWatch<{ actions(): Promise<readonly TaskActionView[]> }, readonly TaskActionView[]>

const NO_ACTIONS: readonly TaskActionView[] = []

export function createTaskActionsWatch(host: CapabilityHost): TaskActionsWatch {
  return createCapabilityQueryWatch(host, NO_ACTIONS, caps => caps.actions())
}

/**
 * F016-CODE-067：工作台的能力目录（概览 facet 注记、Room 产出行的 Artifact 可用性）。与任务头动作同一失效源——停在概览时停用
 * Evidence / Artifact，注记与产出行随之更新。`undefined` = 状态未知（还没读到 / 读取失败 / 服务不在）。
 */
export type CapabilityListWatch = CapabilityQueryWatch<{ list(): Promise<readonly PluginCapabilityAvailability[]> }, readonly PluginCapabilityAvailability[] | undefined>

export function createCapabilityListWatch(host: CapabilityHost): CapabilityListWatch {
  return createCapabilityQueryWatch<{ list(): Promise<readonly PluginCapabilityAvailability[]> }, readonly PluginCapabilityAvailability[] | undefined>(host, undefined, caps => caps.list())
}

/** 能力目录 → 工作台用的两份事实：Artifact 的状态与原因（产出行），各能力的状态（概览 facet）。查不到按不可用。 */
export function capabilityFactsOf(list: readonly PluginCapabilityAvailability[] | undefined): {
  readonly artifact: { readonly state: PluginCapabilityState; readonly reason: string }
  readonly states: Readonly<Record<string, PluginCapabilityState>>
} {
  if (list === undefined) return { artifact: { state: 'absent', reason: '状态未知' }, states: {} }
  const a = list.find(c => c.capability_id === 'artifact')
  return {
    artifact: { state: a?.state ?? 'absent', reason: a?.detail ?? (a === undefined || a.state === 'absent' ? '当前未安装' : `当前为 ${a.state}`) },
    states: Object.fromEntries(list.map(c => [c.capability_id, c.state])),
  }
}

/** 上游 `ctx.slots` 用到的成员（结构类型）。 */
export interface SlotsLike {
  entries(key: string): readonly SlotEntryLike[]
  entriesOfSlot(key: string): readonly SlotEntryLike[]
  subscribe(key: string, fn: () => void): () => void
  onEntryError: WorkbenchHost['onEntryError']
}

/**
 * F009-CODE-026：`ctx.slots` → 宿主座位接口的接线。`liveEntriesOf` 必须走 `entriesOfSlot`（退位条目不在其中，CODE-001）；
 * 写成独立函数以便用真实 SlotCore 测到。
 */
export function slotHostOf(slots: SlotsLike): Pick<WorkbenchHost, 'entriesOf' | 'liveEntriesOf' | 'subscribeSlot' | 'onEntryError'> {
  return {
    entriesOf: key => slots.entries(key),
    liveEntriesOf: key => slots.entriesOfSlot(key),
    subscribeSlot: (key, fn) => slots.subscribe(key, fn),
    onEntryError: fn => slots.onEntryError(fn),
  }
}

/** F009-CODE-026：插件 tab 的页面事实——原始登记与参与渲染的登记都从宿主取，交给 `pageFactsOf` 判退位。 */
export function pluginPageFactsOf(host: Pick<WorkbenchHost, 'entriesOf' | 'liveEntriesOf'> | undefined, viewKey: string, renderErrors: Readonly<Record<string, string>>): PageFacts {
  return pageFactsOf(viewKey, host?.entriesOf('task.view') ?? [], host?.liveEntriesOf('task.view') ?? [], renderErrors)
}
