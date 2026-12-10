/**
 * F016 T029 — 验收视图的连接状态：`remote.orkestEvidence` 异步就绪 / 撤下时更新，视图经 `useSyncExternalStore` 订阅；
 * 未就绪时视图显示读取中（不留空白）。同 F015 `artifact/src/client/connection.ts`（插件之间不共享实现，#5）。
 * @module @qiaozhi/orkest-evidence/client/connection
 */
import type { EvidenceApi } from './api.ts'

export interface EvidenceConnection { readonly evidence?: EvidenceApi }

export interface ConnectionStore {
  getSnapshot(): EvidenceConnection
  subscribe(listener: () => void): () => void
  set(evidence: EvidenceApi | undefined): void
}

export function createConnectionStore(): ConnectionStore {
  let snapshot: EvidenceConnection = {}
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => snapshot,
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener) } },
    set(evidence) {
      snapshot = evidence === undefined ? {} : { evidence }
      for (const l of listeners) l()
    },
  }
}
