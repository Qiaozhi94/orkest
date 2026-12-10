/**
 * F012-CODE-004 / 008 —— 项目数据的刷新信号。Core 不为项目单独推送（design §4：不新增事件），界面在这三种时刻重读：
 * - 本页写过项目（建项目、改信息、增删参考仓、改主目录、归档 / 恢复）；
 * - 任务列表推送里任务的项目归属或锁定变了（派工改变主目录锁定，设置 tab 的「改路径」三态要跟上）；
 * - 窗口重新可见（别的标签页改过项目）。
 * 订阅方：项目面（列表与设置 tab 的代码仓）、任务头的项目选项、新建页的项目选择。
 * 纯逻辑；单例与 hook 在 `project-refresh.ts`。
 * @module @qiaozhi/orkest-core-ui/client/views/project/project-refresh-model
 */
import type { TaskListRow } from '@qiaozhi/orkest-core-service/types'

export interface ProjectRevision {
  get(): number
  bump(): void
  subscribe(listener: () => void): () => void
}

export function createProjectRevision(onFirstSubscribe?: (bump: () => void) => void): ProjectRevision {
  let revision = 0
  let attached = false
  const listeners = new Set<() => void>()
  const bump = (): void => { revision += 1; for (const l of listeners) l() }
  return {
    get: () => revision,
    bump,
    subscribe(listener) {
      if (!attached) { attached = true; onFirstSubscribe?.(bump) }
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}

/** 任务列表里与项目有关的部分：只有它变了才重读项目（运行中任务列表推送频繁，不逐次重读）。 */
export function projectSignatureOf(rows: readonly Pick<TaskListRow, 'taskId' | 'projectId' | 'projectLocked'>[]): string {
  return rows.filter(r => r.projectId !== undefined).map(r => `${r.taskId}:${r.projectId ?? ''}:${r.projectLocked === true ? 1 : 0}`).sort().join('|')
}
