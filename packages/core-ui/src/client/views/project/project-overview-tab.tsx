/**
 * F056 T030 / F056-CODE-015（`FR-010`, `AC-006`, `AC-012`）—— 项目概览页签：
 * 展示本项目身份、项目内「新建任务 / 新建会话」入口、基于 Evidence 真实事实的唯一「验收」列表与最近会话入口，
 * 严格按 `project.project_id` 过滤，绝不混入其他项目任务，绝不用任务运行状态猜测修复阶段。
 * 样式走 `project-style.ts` 类名，按钮复用 `.sp-item` / `.pane-action` / `.primary-button` 基线控件类。
 * @module @qiaozhi/orkest-core-ui/client/views/project/project-overview-tab
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import type { ProjectView, RoomListRow, TaskListRow } from '@qiaozhi/orkest-core-service/types'

import { WorkbenchIcon } from '../workbench-icon.tsx'
import { useTaskInbox } from '../out-of-scope-pending.tsx'
import { inboxRequestRowsOf } from '../out-of-scope-model.ts'
import { capabilityFactsOf, createCapabilityListWatch } from '../../plugin-host.ts'
import type { WorkbenchHost } from '../../plugin-host.ts'
import type { CapabilitiesApi, CoreApi } from '../../data/api.ts'
import { agoText, TASK_STATUS_COPY } from '../../copy.ts'
import type { Loadable } from '../../data/store-types.ts'
import { acceptanceStageOf, fetchTaskEvidenceView, projectTasksRefreshKeyOf } from './project-overview-model.ts'
import type { EvidenceLoadResult } from './project-overview-model.ts'
import type { ProjectTaskTarget } from '../open-task.ts'

export function ProjectOverviewTab({ api, host, capabilities, project, taskList, rooms = [], onOpenTask, onOpenRoom, onNewSession, onRetryTasks }: {
  readonly host?: WorkbenchHost | undefined
  readonly capabilities?: CapabilitiesApi | undefined
  readonly api: CoreApi | undefined
  readonly project: ProjectView
  readonly taskList: Loadable<readonly TaskListRow[]>
  readonly rooms?: readonly RoomListRow[]
  readonly onOpenTask?: (target: ProjectTaskTarget) => void
  readonly onOpenRoom?: (room: RoomListRow) => void
  readonly onNewSession?: (projectId: string) => void
  readonly onRetryTasks?: () => void
}): ReactNode {
  const ownTasks = useMemo(
    () => (taskList.status === 'ready' ? taskList.value.filter(t => t.projectId === project.project_id && t.lifecycle === 'open') : []),
    [taskList, project.project_id],
  )
  const ownRooms = useMemo(
    () => rooms.filter(r => r.projectId === project.project_id && r.archivedAt === undefined && r.taskLifecycle !== 'archived'),
    [rooms, project.project_id],
  )
  const [expanded, setExpanded] = useState(false)
  const watch = useMemo(() => createCapabilityListWatch(host), [host])
  useEffect(() => () => { watch.dispose() }, [watch])
  useEffect(() => { watch.select(capabilities, project.project_id) }, [watch, capabilities, project.project_id])
  const { artifact } = capabilityFactsOf(useSyncExternalStore(watch.subscribe, watch.get))
  const canOpen = onOpenTask && (artifact.state === 'available' || artifact.state === 'degraded')
  const deliveries = useMemo(() => ownRooms.flatMap(({ roomId, taskId, recentOutputs }) =>
    taskId ? (recentOutputs ?? []).map(file => ({ file, roomId, taskId })) : [])
    .sort((a, b) => b.file.createdAt.localeCompare(a.file.createdAt) || a.file.title.localeCompare(b.file.title)).slice(0, 3), [ownRooms])
  const [evidenceByTask, setEvidenceByTask] = useState<ReadonlyMap<string, EvidenceLoadResult>>(() => new Map())
  const [reloadTick, setReloadTick] = useState(0)
  const pending = useRef(new Map<string, symbol>())
  const taskRefreshKey = projectTasksRefreshKeyOf(ownTasks)

  useEffect(() => {
    const bump = (): void => { setReloadTick(n => n + 1) }
    const onVis = (): void => { if (globalThis.document?.visibilityState === 'visible') bump() }
    globalThis.addEventListener?.('focus', bump)
    globalThis.document?.addEventListener('visibilitychange', onVis)
    const timer = setInterval(bump, 3000)
    return () => {
      globalThis.removeEventListener?.('focus', bump)
      globalThis.document?.removeEventListener('visibilitychange', onVis)
      clearInterval(timer)
    }
  }, [project.project_id])

  useEffect(() => {
    const requests = pending.current
    setEvidenceByTask(new Map())
    return () => { requests.clear() }
  }, [project.project_id])

  useEffect(() => {
    const requests = pending.current
    const liveIds = new Set(ownTasks.map(t => t.taskId))
    for (const id of requests.keys()) if (!liveIds.has(id)) requests.delete(id)
    setEvidenceByTask(prev => new Map([...prev].filter(([id]) => liveIds.has(id))))
    for (const { taskId } of ownTasks) {
      // 定时器、窗口聚焦和活动事件共享在途请求，避免慢响应被每轮轮询作废。
      if (requests.has(taskId)) continue
      const token = Symbol()
      requests.set(taskId, token)
      void fetchTaskEvidenceView(taskId).then(res => {
        if (requests.get(taskId) !== token) return
        requests.delete(taskId)
        setEvidenceByTask(prev => new Map(prev).set(taskId, res))
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- taskRefreshKey 覆盖任务集合、状态与活动时间变化，确保任务 ID 不变时也能刷新
  }, [project.project_id, taskRefreshKey, reloadTick])

  const inbox = useTaskInbox(api, ownTasks.some(t => t.needsAttention))
  const byTask = new Map(ownTasks.map(t => [t.taskId, t]))
  const entries = inbox.streamStatus === 'live'
    ? inbox.entries.filter(entry => entry.taskId !== undefined && byTask.get(entry.taskId)?.needsAttention === true)
    : []
  const requests = inboxRequestRowsOf(entries)
  const withRequests = new Set(requests.map(request => request.taskId))

  const anyEvidenceError = [...evidenceByTask.values()].some(v => v.status === 'error')

  const tasksSection = (label: string, rows: readonly TaskListRow[], actions = false) => {
    const running = label === '执行中'
    const count = rows.length + (actions ? requests.length : 0)
    return count > 0 && (
      <section className="ov-sec" data-project-group={label}>
        <div className="ov-sec-head"><h4>{label}</h4><span className={actions ? 'ov-count pending' : 'ov-count'}>{count}</span></div>
        <div className="ov-list">
          {actions && requests.map(({ key, taskId, roomId, request, text, member, at, question }) => {
            const task = taskId === undefined ? undefined : byTask.get(taskId)
            if (task === undefined) return null
            const target = { taskId: task.taskId, roomId, request: { ...request, projectId: project.project_id, projectTitle: project.title } }
            const approval = !question
            return <button key={key} type="button" className="sp-item workrow ov-request" disabled={!onOpenTask}
              data-project-request={target.request?.requestId} onClick={() => { onOpenTask?.(target) }}>
              <span className={approval ? 'ov-symbol pending' : 'ov-symbol'}><WorkbenchIcon name={approval ? 'shield' : 'chat'} size={19} /></span>
              <span className="ov-row-meta"><strong>{text}</strong>
                <span className="ov-muted">{task.key && task.key + '　'}{task.title}{member && ' · ' + member}</span>
              </span>
              <span className="ov-muted">{at && agoText(at)}</span>
              <span className="ov-action">{approval ? '审批' : '答复'}</span>
            </button>
          })}
          {rows.map(t => (
            <button key={t.taskId} type="button" className={running ? 'sp-item workrow' : 'sp-item recent'} disabled={t.roomId === undefined || !onOpenTask}
              onClick={() => { if (t.roomId !== undefined) onOpenTask?.({ taskId: t.taskId, roomId: t.roomId }) }}>
              {running ? <span className="ov-symbol"><WorkbenchIcon name="run" size={19} /></span> : <WorkbenchIcon name="task" />}
              <span className="ov-row-meta"><strong>{t.title}</strong>
                <small className="ov-muted">{t.key && t.key + ' · '}{TASK_STATUS_COPY[t.status] ?? t.status} · {project.title}</small>
              </span>
              <span className="ov-muted">{agoText(t.lastActivityAt)}</span>
              {running && <WorkbenchIcon name="next" size={14} />}
            </button>
          ))}
        </div>
      </section>
    )
  }
  return (
    <div className="project-pane overview board" data-project-overview="">
      <div className="ov-column">
        {project.description && <p>{project.description}</p>}
        {tasksSection('待我处理', ownTasks.filter(t => t.needsAttention && !withRequests.has(t.taskId)), true)}
        {tasksSection('执行中', ownTasks.filter(t => t.status === 'running' || t.status === 'waiting_approval' || t.status === 'waiting_input'))}
        <section className="ov-sec">
          <div className="ov-sec-head">
            <h4>验收</h4>
            <span className="ov-count">
              {taskList.status === 'ready' ? ownTasks.length : taskList.status === 'loading' ? '读取中…' : '读取失败'}
            </span>
          </div>
          {anyEvidenceError && (
            <div className="ov-actions">
              <button type="button" className="pane-action" data-project-accept-retry="" onClick={() => { setReloadTick(n => n + 1) }}>重试读取验收</button>
            </div>
          )}
          <div className="ov-list" data-project-overview-accept-list="">
            {taskList.status === 'loading' ? (
              <div className="ov-muted" data-project-overview-state="loading">正在读取项目任务与验收事实…</div>
            ) : taskList.status === 'error' ? (
              <div className="ov-sec" data-project-overview-state="error" role="alert">
                <span className="ov-muted">任务列表读取失败：{taskList.message}</span>
                {onRetryTasks !== undefined && <button type="button" className="pane-action" data-project-tasks-retry="" onClick={onRetryTasks}>重试</button>}
              </div>
            ) : ownTasks.length === 0 ? (
              <div className="ov-muted">当前项目暂无进行中的任务</div>
            ) : (
              ownTasks.map(t => {
                const info = acceptanceStageOf(evidenceByTask.get(t.taskId) ?? { status: 'loading' })
                return (
                  <button
                    key={t.taskId}
                    type="button"
                    className="sp-item workrow project-check"
                    data-project-accept-row={t.taskId}
                    data-accept-stage={info.stage}
                    onClick={() => { if (t.roomId !== undefined) onOpenTask?.({ taskId: t.taskId, roomId: t.roomId }) }}
                  >
                    <span className="ov-row-meta">
                      <strong>{t.title}</strong>
                      <small className="ov-muted" data-accept-summary="">{t.key && t.key + ' · '}{info.summary}</small>
                    </span>
                    <span className={info.cls} data-accept-badge={info.stage}>
                      {info.stage === 'fix' && <WorkbenchIcon name="alert" size={15} />}
                      {info.stage === 'reverify' && <WorkbenchIcon name="clock" size={15} />}
                      {info.stage === 'confirm' && <WorkbenchIcon name="done" size={15} />}
                      {info.label}
                    </span>
                    <WorkbenchIcon name="next" size={14} />
                  </button>
                )
              })
            )}
          </div>
        </section>

      </div>
      <aside className="ov-column">
        {tasksSection('活跃任务', [...ownTasks].sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt)).slice(0, 6))}
        <section className="ov-sec">
          <div className="ov-sec-head">
            <h4>最近会话</h4>
            {ownRooms.length > 2 && <button type="button" className="pane-action" aria-expanded={expanded}
              onClick={() => { setExpanded(!expanded) }}>{expanded ? '收起' : '展开'}</button>}
            {onNewSession !== undefined && project.state === 'active' && (
              <button type="button" className="tt-icon" aria-label="新建会话" title="新建会话" data-project-new-session="" onClick={() => { onNewSession(project.project_id) }}>＋</button>
            )}
          </div>
          <div className="ov-list" data-project-recent-rooms="">
            {ownRooms.length === 0 ? (
              <div className="ov-muted">当前项目暂无活跃会话</div>
            ) : (
              (expanded ? ownRooms : ownRooms.slice(0, 2)).map(r => (
                <button key={r.roomId} type="button" className="sp-item recent" data-project-room-row={r.roomId} onClick={() => { onOpenRoom?.(r) }}>
                  <WorkbenchIcon name={r.taskId ? 'task' : 'chat'} />
                  <span className="ov-row-meta">
                    <strong>{r.title}</strong>
                    <span className="ov-muted">{r.taskTitle === undefined ? '独立会话' : `任务 · ${r.taskTitle}`}</span>
                  </span>
                  <span className="ov-badge">{r.state === 'ended' ? '已结束' : r.inFlight ? '进行中' : '活跃'}</span>
                </button>
              ))
            )}
          </div>
        </section>
        <section className="ov-sec">
          <div className="ov-sec-head"><h4>最近交付</h4></div>
          <div className="ov-list panel">
            {!deliveries.length && <span className="ov-muted">暂无交付记录</span>}
            {deliveries.map(({ file, roomId, taskId }) => (
              <button type="button" className="sp-item recent" data-project-output={file.id} key={file.id}
                disabled={!canOpen} title={canOpen ? file.title : artifact.reason}
                onClick={() => { onOpenTask?.({ taskId, roomId, delivery: {
                  projectId: project.project_id, projectTitle: project.title, outputRefId: file.id,
                } }) }}>
                <WorkbenchIcon name="file" /><span className="ov-row-meta grow">{file.title}</span><small>v{file.revision}</small>
              </button>
            ))}
          </div>
        </section>
      </aside>
    </div>
  )
}
