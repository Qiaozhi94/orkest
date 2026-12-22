/**
 * Core 连接的持有者：Remote 命名空间异步就绪后才有 store；工作面组件经它订阅「连上没有」。
 *
 * F009：协调服务（`remote.orkestCoordinator`）与插件能力服务（`remote.orkestCapabilities`）是**可选部分**，各自异步就绪、
 * 各自撤销，不拖住主连接——能力服务在没有 loader 的宿主上永远不在（spec NFR-002）。`get()` 在内容不变时返回同一个对象，
 * 满足 `useSyncExternalStore` 的快照稳定要求。
 * @module @qiaozhi/orkest-core-ui/client/connection
 */
import type { CapabilitiesApi, CoordinatorApi, CoreApi, PolicyApi, ProjectsApi } from './data/api.ts'
import type { RuntimeManagementApi } from './data/runtime-api.ts'
import type { DirectoryPickerApi } from './data/directory-picker-api.ts'
import type { WorkbenchStore } from './data/store.ts'

/** 可选部分：缺省即「该服务未就绪」。 */
export interface CoreExtras {
  readonly coordinator?: CoordinatorApi
  readonly capabilities?: CapabilitiesApi
  /** F018：审批策略服务。 */
  readonly policy?: PolicyApi
  /** F012：项目与代码仓服务。 */
  readonly projects?: ProjectsApi
  /** F055：运行时 CLI 生命周期与模型推荐参与服务。 */
  readonly runtime?: RuntimeManagementApi
  /** BUG-20261109002：dsh 宿主的目录选择（新建项目浏览目录用）；缺席时只能粘贴路径。 */
  readonly directoryPicker?: DirectoryPickerApi
}

/** 一次连上的 Core：类型化门面 + 驱动界面的 store + 可选部分。 */
export interface CoreSession extends CoreExtras {
  readonly api: CoreApi
  readonly store: WorkbenchStore
}

export interface CoreConnection {
  get(): CoreSession | undefined
  subscribe(listener: () => void): () => void
  set(session: { readonly api: CoreApi; readonly store: WorkbenchStore } | undefined): void
  /** 更新可选部分；值为 undefined 表示该服务撤销。 */
  patch(extras: { readonly [K in keyof CoreExtras]?: CoreExtras[K] | undefined }): void
}

export function createCoreConnection(): CoreConnection {
  let base: { readonly api: CoreApi; readonly store: WorkbenchStore } | undefined
  let extras: CoreExtras = {}
  let current: CoreSession | undefined
  const listeners = new Set<() => void>()
  const recompute = (): void => {
    current = base === undefined ? undefined : { ...base, ...extras }
    for (const l of listeners) l()
  }
  return {
    get: () => current,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
    set(session) { base = session; recompute() },
    patch(next) {
      const merged: Record<string, unknown> = { ...extras }
      for (const [k, v] of Object.entries(next)) { if (v === undefined) delete merged[k]; else merged[k] = v }
      extras = merged as CoreExtras
      recompute()
    },
  }
}
