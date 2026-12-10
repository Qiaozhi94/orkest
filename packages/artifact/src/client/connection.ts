/**
 * F015 T024 —— 资源视图的连接状态：各 Remote 命名空间异步就绪 / 撤下时更新，视图经 `useSyncExternalStore` 订阅。
 * 本插件的命名空间未就绪时「产出」区显示读取中；Core 的工作区命名空间未就绪时「变更」区显示读取中——不留空白。
 * @module @qiaozhi/orkest-artifact/client/connection
 */
import type { ArtifactsApi, LabelsApi, WorkspaceApi } from './api.ts'

export interface ResourcesConnection {
  readonly artifacts?: ArtifactsApi
  readonly workspace?: WorkspaceApi
  readonly labels?: LabelsApi
}

export interface ConnectionStore {
  getSnapshot(): ResourcesConnection
  subscribe(listener: () => void): () => void
  patch(next: Partial<Record<keyof ResourcesConnection, ResourcesConnection[keyof ResourcesConnection] | undefined>>): void
}

export function createConnectionStore(): ConnectionStore {
  let snapshot: ResourcesConnection = {}
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => snapshot,
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener) } },
    patch(next) {
      const merged: Record<string, unknown> = { ...snapshot }
      for (const [k, value] of Object.entries(next)) {
        if (value === undefined) delete merged[k]
        else merged[k] = value
      }
      snapshot = merged as ResourcesConnection
      for (const l of listeners) l()
    },
  }
}
