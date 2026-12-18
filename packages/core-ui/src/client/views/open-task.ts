/**
 * F038（FR-006；CODE-032）—— 跨面「打开某任务的某会话」：切到任务面，并在**工作台根部的** store 上选中它。
 * 会话面里的组件（会话头「随任务」、搜索结果）不能用会话面自己的局部 store 选中——切面后任务面（`Main`）读的是工作台 store，
 * 局部 store 随会话面销毁，选中就丢了，任务面落在旧选中项。
 * @module @qiaozhi/orkest-core-ui/client/views/open-task
 */
import { matchesProjectScope, navigationState } from '../navigation-state.ts'
import type { Surface } from '../surface-state.ts'

/** 列表和按列表语义打开的链接共用同一条待办定位规则。 */
export function taskAttention(row: { needsAttention?: boolean; attentionDispatchId?: string }): { focusDispatchId?: string } {
  return row.needsAttention && row.attentionDispatchId !== undefined ? { focusDispatchId: row.attentionDispatchId } : {}
}

export interface OpenTaskDeps {
  readonly surface: { set(next: Surface): void }
  /** 工作台根部的 store（任务面 `Main` 读的那一个）。 */
  readonly store: { select(selection: { taskId: string; roomId: string; openRoom?: true }): void }
}

export function openTaskIn(deps: OpenTaskDeps, target: { readonly taskId: string; readonly roomId: string }): void {
  deps.surface.set('tasks')
  deps.store.select({ taskId: target.taskId, roomId: target.roomId })
}

export interface ProjectTaskTarget {
  taskId: string
  roomId: string
  delivery?: { projectId: string; projectTitle: string; outputRefId: string }
  request?: { projectId: string; projectTitle: string; kind: 'approval' | 'input'; executionId: string; requestId: string }
}

/** 定位请求或指定版本的交付。返回时恢复原项目与范围。 */
export function openProjectTaskIn(deps: OpenTaskDeps, target: ProjectTaskTarget): void {
  const { taskId, roomId, request, delivery } = target
  const source = request ?? delivery
  if (!source) { openTaskIn(deps, target); return }
  const { scope } = navigationState.get()
  const { projectId, projectTitle } = source
  navigationState.pushReturn({ surface: 'projects', sourceProjectId: projectId, scope },
    matchesProjectScope(projectId, scope) ? undefined :
      { projectId, projectTitle, targetRoomId: roomId, ...(request && { targetRequestId: request.requestId }) })
  if ('outputRefId' in source) {
    navigationState.setFocusTarget(undefined)
    deps.store.select({ taskId, roomId })
    navigationState.setPendingReturnRestore({ surface: 'tasks', scope, taskId, roomId, tab: 'resources',
      pluginFocus: { tab: 'resources', focus: { kind: 'output', outputRefId: source.outputRefId } } })
    deps.surface.set('tasks')
    return
  }
  navigationState.setFocusTarget({ roomId, kind: source.kind, executionId: source.executionId, requestId: source.requestId })
  deps.surface.set('tasks')
  deps.store.select({ taskId, roomId, openRoom: true })
}

/** 工作台根部交给会话面 / 搜索的回调。 */
export type OnOpenTask = (target: { readonly taskId: string; readonly roomId: string }) => void
