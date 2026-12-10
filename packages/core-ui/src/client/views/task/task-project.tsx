/**
 * F012 T019（`UX-004`）—— 任务头的所属项目：显示并可跳到项目面；能改时给选择入口，锁定时写明原因。
 * 能不能改只看服务端派生的 `projectLocked`；并发下服务端拒绝时原样写出原因。
 * @module @qiaozhi/orkest-core-ui/client/views/task/task-project
 */
import { useEffect, useState } from 'react'

import type { ProjectView, TaskListRow } from '@qiaozhi/orkest-core-service/types'

import { isRejection } from '../../data/api.ts'
import type { CoreApi, ProjectsApi } from '../../data/api.ts'
import { projectFocus, surfaceState } from '../../surface-state.ts'
import { ChipMenu } from '../new-entry/chip-menu.tsx'
import { useProjectRevision } from '../project/project-refresh.ts'
import { T } from '../styles.ts'
import { TASK_PROJECT_COPY, taskProjectOf } from './task-header-model.ts'

const NO_PROJECT = '__no_project__'

export function TaskProjectLine({ row, api, projects }: { row: TaskListRow; api: CoreApi | undefined; projects: ProjectsApi | undefined }) {
  const model = taskProjectOf(row)
  const [choices, setChoices] = useState<readonly ProjectView[]>([])
  const [error, setError] = useState<string | undefined>()
  const canChange = !model.locked && api !== undefined && projects !== undefined
  // F012-CODE-008：选项随刷新信号重读（新建 / 归档项目之后不必重开任务）。
  const revision = useProjectRevision()
  useEffect(() => {
    if (!canChange) return undefined
    let live = true
    void (async () => {
      try {
        const out = await projects.list({})
        if (!live) return
        if (isRejection(out)) setError(out.message)
        else setChoices(out.filter(p => p.state === 'active'))
      } catch (e) {
        if (live) setError(e instanceof Error ? e.message : String(e))
      }
    })()
    return () => { live = false }
  }, [canChange, projects, revision])
  const change = async (id: string): Promise<void> => {
    if (api === undefined) return
    setError(undefined)
    try {
      const out = await api.setTaskProject(row.taskId, id === NO_PROJECT ? undefined : id)
      if (isRejection(out)) setError(out.message)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }
  const { projectId } = model
  return (
    <span data-task-project={projectId ?? ''} data-task-project-locked={model.locked ? 'true' : 'false'} style={{ marginLeft: 8 }}>
      {projectId === undefined
        ? <span data-task-project-name="">{model.text}</span>
        : (
          <button type="button" data-task-project-link={projectId} onClick={() => { projectFocus.set({ projectId }); surfaceState.set('projects') }}
            style={{ padding: 0, border: 'none', background: 'transparent', color: T.link, font: 'inherit', fontSize: 12, cursor: 'pointer' }}>{model.text}</button>
        )}
      {model.locked && <small data-task-project-reason="" style={{ marginLeft: 6 }}>{TASK_PROJECT_COPY.locked}</small>}
      {canChange && (
        <span style={{ marginLeft: 4 }}>
          <ChipMenu attr="data-task-project-change" attrValue={projectId ?? ''} variant="ghost" text={TASK_PROJECT_COPY.change} ariaLabel={TASK_PROJECT_COPY.change}
            items={[{ id: NO_PROJECT, label: TASK_PROJECT_COPY.clear }, ...choices.map(p => ({ id: p.project_id, label: <span data-task-project-option={p.project_id}>{p.title}</span> }))]}
            selectedId={projectId ?? NO_PROJECT} onSelect={id => { void change(id) }} />
        </span>
      )}
      {error !== undefined && <span data-task-project-error="" role="alert" style={{ marginLeft: 6, color: T.error }}>{error}</span>}
    </span>
  )
}
