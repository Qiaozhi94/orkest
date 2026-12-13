/**
 * F009 T014 — 任务头（spec FR-008；基线 §B1 任务头，标签归 F013；项目 F012 `UX-004`）。
 * F018 T030（`UX-003`）：审批档徽标「审批 · 标准档 · 红线 2」，点开任务内「审批规则」面板（改档、规则、红线、放行记录）。
 * @module @qiaozhi/orkest-core-ui/client/views/task/task-header
 */
import { useTaskKeyDisplay } from '../../settings/task-key-display.ts'
import type { TaskActionView } from '@qiaozhi/orkest-contracts/client'
import type { Room, Task, TaskListRow } from '@qiaozhi/orkest-core-service/types'

import { tierBadgeText, tierOfTask } from '../../approval-policy-model.ts'

import type { CoreApi, ProjectsApi } from '../../data/api.ts'
import { muted, T } from '../styles.ts'
import { TaskProjectLine } from './task-project.tsx'
import { WorkspaceLine } from '../workspace-line.tsx'
import { taskHeaderOf, headerStatusTextOf } from './task-header-model.ts'

export function TaskHeader({ row, room, task, onOpenRules, actions = [], onAction, api, projects }: {
  row: TaskListRow | undefined; room: Room | null | undefined; task?: Task | undefined; onOpenRules?: () => void
  /** F012 `UX-004`：所属项目的跳转与更换。 */
  api?: CoreApi; projects?: ProjectsApi | undefined
  /** F016 T009：能力登记的任务头动作（只做导航）。 */
  actions?: readonly TaskActionView[]; onAction?: (action: TaskActionView) => void
}) {
  const showKey = useTaskKeyDisplay()
  if (row === undefined) return null
  const h = taskHeaderOf(row, room)
  return (
    <div data-task-header="" style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'baseline' }}>
        {showKey && h.key !== undefined && <span data-task-key="" style={{ color: T.secondary }}>{h.key}</span>}
        <span data-task-title="" style={{ fontWeight: 600 }}>{h.title}</span>
        {actions.map(a => (
          <button key={`${a.capabilityId}:${a.id}`} type="button" data-task-action={a.id} onClick={() => { onAction?.(a) }}
            style={{ marginLeft: 'auto', padding: '0 10px', borderRadius: 9, border: `1px solid ${T.border2}`, background: 'transparent', color: T.label, font: 'inherit', fontSize: 12, cursor: 'pointer' }}>
            {a.title}
          </button>
        ))}
      </div>
      <div data-task-meta="" style={muted}>
        {headerStatusTextOf(h)}{h.createdText === undefined ? '' : ` · ${h.createdText}`}
        <TaskProjectLine row={row} api={api} projects={projects} />
        <WorkspaceLine view={row.workspace} />
        {task !== undefined && (
          <button type="button" data-task-tier-badge={tierOfTask(task)} title="审批规则" onClick={onOpenRules}
            style={{ marginLeft: 8, padding: '0 8px', borderRadius: 9, border: `1px solid ${T.border2}`, background: 'transparent', color: T.secondary, font: 'inherit', fontSize: 11, cursor: 'pointer' }}>
            {tierBadgeText(task)}
          </button>
        )}
      </div>
    </div>
  )
}
