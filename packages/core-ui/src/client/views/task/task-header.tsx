import { useTaskKeyDisplay } from '../../settings/task-key-display.ts'
import { TaskStatus } from '../task-list.tsx'
import { WorkbenchIcon } from '../workbench-icon.tsx'
import type { Room, Task, TaskListRow } from '@qiaozhi/orkest-core-service/types'

import { tierBadgeText, tierOfTask, tierOption } from '../../approval-policy-model.ts'

import type { CoreApi, ProjectsApi } from '../../data/api.ts'
import { TaskProjectLine } from './task-project.tsx'
import { WorkspaceLine } from '../workspace-line.tsx'
import { taskHeaderOf, headerStatusTextOf } from './task-header-model.ts'

export function TaskHeading({ row, room }: { row: TaskListRow | undefined; room: Room | null | undefined }) {
  if (!row) return null
  const h = taskHeaderOf(row, room)
  return <>
    <h1 data-task-title="" title={[h.title, headerStatusTextOf(h), h.createdText].filter(Boolean).join(' · ')}>{h.title}</h1>
    <TaskStatus row={row} />
  </>
}

export function TaskMeta({ row, task, onOpenRules, api, projects }: {
  row: TaskListRow | undefined; task: Task | undefined; onOpenRules: () => void; api: CoreApi; projects: ProjectsApi | undefined
}) {
  const showKey = useTaskKeyDisplay()
  if (!row) return null
  const tier = tierOfTask(task)
  return (
    <div className="meta line wrap" data-task-meta="">
      {showKey && row.key && <><span data-task-key="">{row.key}</span><span>·</span></>}
      {row.lifecycle !== 'open' && <><span>{row.lifecycle === 'closed' ? '已关闭' : '已归档'}</span><span>·</span></>}
      <TaskProjectLine row={row} api={api} projects={projects} />
      <WorkspaceLine view={row.workspace} />
      {task && <>
        <span>·</span>
        <button type="button" className="plain" data-task-tier-badge={tier} title={tierBadgeText(task)} aria-description={tierBadgeText(task)} onClick={onOpenRules}>
          <WorkbenchIcon name="shield" size={14} />{tierOption(tier).label}审批
        </button>
      </>}
    </div>
  )
}
