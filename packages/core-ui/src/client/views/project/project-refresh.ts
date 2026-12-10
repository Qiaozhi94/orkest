/**
 * F012-CODE-004 / 008 —— 项目数据刷新信号的单例与 hook（纯逻辑见 `project-refresh-model.ts`）。
 * @module @qiaozhi/orkest-core-ui/client/views/project/project-refresh
 */
import { useEffect, useSyncExternalStore } from 'react'

import type { WorkbenchStore } from '../../data/store.ts'
import { createProjectRevision, projectSignatureOf } from './project-refresh-model.ts'

export const projectRevision = createProjectRevision(bump => {
  const doc = (globalThis as { document?: { visibilityState?: string; addEventListener?(type: string, fn: () => void): void } }).document
  doc?.addEventListener?.('visibilitychange', () => { if (doc.visibilityState === 'visible') bump() })
})

export function useProjectRevision(): number {
  return useSyncExternalStore(projectRevision.subscribe, projectRevision.get)
}

/** 任务的项目归属或锁定变了（派工改变主目录锁定）就 bump：项目面与各处项目选项重读（F012-CODE-004）。工作台挂一次。 */
export function useProjectLockWatch(store: Pick<WorkbenchStore, 'getState' | 'subscribe'> | undefined): void {
  useEffect(() => {
    if (store === undefined) return undefined
    let last: string | undefined
    const check = (): void => {
      const list = store.getState().taskList
      if (list.status !== 'ready') return
      const signature = projectSignatureOf(list.value)
      if (signature === last) return
      if (last !== undefined) projectRevision.bump()
      last = signature
    }
    check()
    return store.subscribe(check)
  }, [store])
}
