/**
 * F020-CODE-001 —— 任务面 `Main` 发布「此刻真正显示的 Room」到 `tasksViewing`（判定见 `tasks-viewing.ts`）。
 * 单列一个文件：判定与单例不依赖 react，单测可直接导入。
 * @module @qiaozhi/orkest-core-ui/client/use-tasks-viewing
 */
import { useEffect } from 'react'

import type { Selection } from './data/store-types.ts'
import { tasksViewing, tasksViewingOf } from './tasks-viewing.ts'
import type { TasksShown } from './tasks-viewing.ts'

/** `Main` 按实际显示发布；卸载（切到会话面、断开连接）时撤回。 */
export function usePublishTasksViewing(shown: TasksShown, selection: Selection | undefined): void {
  const at = tasksViewingOf(shown, selection)
  useEffect(() => { tasksViewing.set(at) }, [at?.roomId, at?.taskId])
  useEffect(() => () => { tasksViewing.set(undefined) }, [])
}
