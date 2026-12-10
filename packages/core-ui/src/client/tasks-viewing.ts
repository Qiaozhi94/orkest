/**
 * F020-CODE-001（FR-002 第 2 条「正显示该 Room」、US-002）—— 任务面「此刻真正显示的 Room」（浏览器半边单例，与会话面的
 * `threadsViewing` 同形）。任务面的 tab、「＋ 新会话」草稿、新建任务页都是 `Main` 的局部状态、不改工作台 store 的 `Selection`，
 * 所以 `orkestWorkbench.current` 不能拿选中项当「正在看」：停在概览 / 验收 / 资源 tab、开着草稿或新建页时，用户眼前并没有
 * 那个 Room 的时间线，按选中项判「正在查看」会吞掉通知并记成已读。由 `Main` 按实际显示发布，`workbench-service` 在任务面读它。
 * @module @qiaozhi/orkest-core-ui/client/tasks-viewing
 */
import type { Selection } from './data/store-types.ts'
import { createValueCell, sameViewing } from './threads-nav.ts'
import type { ThreadsViewing } from './threads-nav.ts'

/** 任务面主区的显示状态（`Main` 的局部状态）。 */
export interface TasksShown {
  /** 当前 tab：`overview` / `room` / `acceptance` / `resources`。 */
  readonly tab: string
  /** 「＋ 新会话」草稿开着（主区是草稿，不是选中的 Room）。 */
  readonly roomDraft: boolean
  /** 新建任务页开着（主区是新建页）。 */
  readonly newTask: boolean
}

/** 任务面正显示的 Room：只有会话 tab、没开草稿、不在新建页时才是选中的 Room；其它一律「没有」。 */
export function tasksViewingOf(shown: TasksShown, selection: Selection | undefined): ThreadsViewing | undefined {
  if (shown.newTask || shown.roomDraft || shown.tab !== 'room' || selection === undefined) return undefined
  return { roomId: selection.roomId, ...(selection.taskId === undefined ? {} : { taskId: selection.taskId }) }
}

/** 由 `Main` 经 `usePublishTasksViewing`（`use-tasks-viewing.ts`）发布；`Main` 未挂载时为 undefined。 */
export const tasksViewing = createValueCell<ThreadsViewing | undefined>(undefined, sameViewing)
