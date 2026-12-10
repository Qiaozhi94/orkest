/**
 * F038（FR-006；CODE-032）—— 跨面「打开某任务的某会话」：切到任务面，并在**工作台根部的** store 上选中它。
 * 会话面里的组件（会话头「随任务」、搜索结果）不能用会话面自己的局部 store 选中——切面后任务面（`Main`）读的是工作台 store，
 * 局部 store 随会话面销毁，选中就丢了，任务面落在旧选中项。
 * @module @qiaozhi/orkest-core-ui/client/views/open-task
 */
import type { Surface } from '../surface-state.ts'

export interface OpenTaskDeps {
  readonly surface: { set(next: Surface): void }
  /** 工作台根部的 store（任务面 `Main` 读的那一个）。 */
  readonly store: { select(selection: { taskId: string; roomId: string }): void }
}

export function openTaskIn(deps: OpenTaskDeps, target: { readonly taskId: string; readonly roomId: string }): void {
  deps.surface.set('tasks')
  deps.store.select({ taskId: target.taskId, roomId: target.roomId })
}

/** 工作台根部交给会话面 / 搜索的回调。 */
export type OnOpenTask = (target: { readonly taskId: string; readonly roomId: string }) => void
