/**
 * 工作面 store 的选中任务读取与对账（自 `store.ts` 拆出，文件行数上限）：首次读取（回 loading）、静默重读、与 Room 推送的对账，
 * 以及本页写回。F011-CODE-007 / 013 / 015。
 * @module @qiaozhi/orkest-core-ui/client/data/task-sync
 */
import type { RoomView, Task } from '@qiaozhi/orkest-core-service/types'

import type { WorkbenchState } from './store-types.ts'

/** 选中任务与推送不一致时，每条推送至多静默重读几次（F011-CODE-007）。 */
const TASK_REFRESH_LIMIT = 3

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

export interface TaskSyncDeps {
  readonly getTask: (taskId: string) => Promise<Task | null>
  readonly state: () => WorkbenchState
  readonly set: (patch: Partial<WorkbenchState>) => void
  readonly disposed: () => boolean
  readonly retryMs: number
}

export interface TaskSync {
  /** 切到一个任务：回 loading 读一次，落地后与推送对账。 */
  load(taskId: string): void
  /** 切到独立会话：清掉任务记录、作废在途读取。 */
  clear(): void
  /** 静默重读（`reloadTask`）。 */
  refresh(): Promise<Task | undefined>
  /** 收到 Room 推送。 */
  noteRoom(view: RoomView): void
  /** 本页写回了最新记录。 */
  updated(task: Task): void
  /** 切任务 / 卸载：清掉对账状态。 */
  reset(): void
}

export function createTaskSync(deps: TaskSyncDeps): TaskSync {
  let taskRun = 0

  function load(taskId: string): void {
    const run = ++taskRun
    deps.set({ task: { status: 'loading' } })
    deps.getTask(taskId)
      .then(task => { if (!deps.disposed() && run === taskRun) { deps.set({ task: task === null ? { status: 'error', message: `任务不存在：${taskId}` } : { status: 'ready', value: task } }); reconcile() } })
      .catch((error: unknown) => { if (!deps.disposed() && run === taskRun) deps.set({ task: { status: 'error', message: messageOf(error) } }) })
  }

  /**
   * F011-CODE-007 / 013：选中任务与 Room 推送的对账。记下选中任务最近一次推送的 `taskLifecycle`（`pushed`），在推送到达、
   * 首次读取落地、本页写回记录后各对一次：推送领先（版本更高，或同版本而生命周期不同）即静默重读，不回 loading。
   * 失败或读回仍落后时按间隔重试，每条推送至多 {@link TASK_REFRESH_LIMIT} 次（下一条推送重新计数）。
   * 读取锁（`reading`）属于具体的一次读取：切任务即释放；任何重读（自动或手动 `reloadTask`）结束后，只要仍是同一选中任务，
   * 都排一次对账——读取期间到达的推送不会被吞掉（F011-CODE-015）。旧读取的收尾不清新锁、不动计数。
   * 版本只进不退：读回的版本低于正在显示的（本页刚保存了更新的），不覆盖；本页写回记录也作废在途读取。
   */
  let pushed: RoomView['taskLifecycle']
  let refreshAttempts = 0
  let reading: number | undefined
  let refreshTimer: ReturnType<typeof setTimeout> | undefined
  const revisionOf = (t: Task): number => t.goal_revision ?? 1
  const shownTask = (): Task | undefined => {
    const { task, selection } = deps.state()
    return task?.status === 'ready' && task.value.task_id === selection?.taskId ? task.value : undefined
  }

  function taskBehind(): boolean {
    const shown = shownTask()
    if (pushed === undefined || shown === undefined) return false
    return pushed.goalRevision > revisionOf(shown) || (pushed.goalRevision === revisionOf(shown) && pushed.lifecycle !== shown.lifecycle)
  }

  function reconcile(): void {
    if (deps.disposed() || reading !== undefined || !taskBehind() || refreshAttempts >= TASK_REFRESH_LIMIT) return
    refreshAttempts += 1
    void refresh()
  }

  function scheduleReconcile(): void {
    if (refreshTimer !== undefined) clearTimeout(refreshTimer)
    refreshTimer = setTimeout(() => { refreshTimer = undefined; reconcile() }, deps.retryMs)
  }

  function reset(): void {
    pushed = undefined
    refreshAttempts = 0
    reading = undefined
    if (refreshTimer !== undefined) { clearTimeout(refreshTimer); refreshTimer = undefined }
  }

  /** 静默重读选中任务：不回到 loading（概览不闪）；过期、卸载或版本回退即丢弃（但仍把读到的最新记录返回给调用方）。 */
  async function refresh(): Promise<Task | undefined> {
    const taskId = deps.state().selection?.taskId
    if (taskId === undefined) return undefined
    const run = ++taskRun
    reading = run
    try {
      const task = await deps.getTask(taskId)
      if (deps.disposed() || run !== taskRun || task === null) return task ?? undefined
      const shown = shownTask()
      if (shown === undefined || shown.task_id !== task.task_id || revisionOf(task) >= revisionOf(shown)) deps.set({ task: { status: 'ready', value: task } })
      return task
    } catch { return undefined } finally {
      if (reading === run) reading = undefined
      if (!deps.disposed() && deps.state().selection?.taskId === taskId) scheduleReconcile()
    }
  }

  function noteRoom(view: RoomView): void {
    if (view.room?.task_id === undefined || view.room.task_id !== deps.state().selection?.taskId) return
    pushed = view.taskLifecycle
    refreshAttempts = 0
    reconcile()
  }

  return {
    load, refresh, noteRoom, reset,
    clear() { taskRun += 1; deps.set({ task: undefined }) },
    updated(task) {
      // 本页写回的记录是最新的：作废在途的静默重读（F011-CODE-013），再与推送对账。
      const current = deps.state().task
      if (current?.status === 'ready' && current.value.task_id === task.task_id) { taskRun += 1; reading = undefined; deps.set({ task: { status: 'ready', value: task } }); reconcile() }
    },
  }
}
