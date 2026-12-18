/**
 * F012 T017（`FR-001`、`FR-011`、`UX-003` / `UX-005`）—— 项目工作面：左栏项目列表（含归档视图），主栏 tab 文件 / 项目记忆（置灰）/ Skills（置灰）/ 设置。
 * 与运行时、会话一样是工作台里的一个 `Surface`。新建项目走对话框（BUG-20261109002：名称、描述、目录浏览 / 粘贴路径、选中即检查），见 `project-new-dialog.tsx`。
 * F056：项目身份和动作在首行，主目录、Git 和视图标签在下方，
 * 样式表见 `project-style.ts`；归档视图切换与空态是 F012 要求、基线没画的部分，沿用同一套类。
 * @module @qiaozhi/orkest-core-ui/client/views/project/project-surface
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Menu } from '@deepseek-ai/dsh-client-ui-primitives'

import type { ProjectView, RoomListRow, TaskListRow } from '@qiaozhi/orkest-core-service/types'
import type { Loadable } from '../../data/store-types.ts'

import { isRejection } from '../../data/api.ts'
import type { WorkbenchHost } from '../../plugin-host.ts'
import type { CapabilitiesApi, CoreApi, ProjectsApi } from '../../data/api.ts'
import type { DirectoryPickerApi } from '../../data/directory-picker-api.ts'
import { projectFocus } from '../../surface-state.ts'
import { ProjectFilesTab } from './project-files-tab.tsx'
import type { ProjectTaskTarget } from '../open-task.ts'
import { ProjectOverviewTab } from './project-overview-tab.tsx'
import { NewProjectDialog } from './project-new-dialog.tsx'
import { PROJECT_COPY, projectSubtitleOf } from './project-model.ts'
import { projectRevision, useProjectRevision } from './project-refresh.ts'
import { copyOrSelect, COPY_COPY, selectContents, type CopyOutcome } from './project-copy.ts'
import { ProjectSettingsTab } from './project-settings-tab.tsx'
import { WorkbenchIcon } from '../workbench-icon.tsx'
import { PROJECT_CSS } from './project-style.ts'
import { useGitLines } from './project-git-lines.ts'
import { ProjectBadge } from './project-icon.tsx'
import { GIT_COPY } from './project-git-model.ts'
import type { GitLine } from './project-git-model.ts'

type Tab = 'overview' | 'files' | 'settings'
type Loaded = { readonly status: 'loading' } | { readonly status: 'error'; readonly message: string } | { readonly status: 'ready'; readonly projects: readonly ProjectView[] }

// F056 T030 (FR-010)：项目默认进入「概览」，保留文件、记忆、默认 Skills、工作区和设置。
const TABS: readonly { readonly key: string; readonly label: string; readonly real?: Tab }[] = [
  { key: 'overview', label: '概览', real: 'overview' },
  { key: 'files', label: PROJECT_COPY.tabFiles, real: 'files' },
  { key: 'knowledge', label: PROJECT_COPY.tabMemory },
  { key: 'skills', label: PROJECT_COPY.tabSkills },
  { key: 'spaces', label: '工作区' },
  { key: 'settings', label: PROJECT_COPY.tabSettings, real: 'settings' },
]

/** 基线 `[data-project-refresh]` 的线框图标。 */
/** 左栏头「看已归档」：基线 VS-26 同款线框图标（`.sp-head > button svg`，14px、描边 1.7），按下态由 `aria-pressed` 着色。 */
const ArchiveIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="5" rx="1" /><path d="M5 9v9a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9M10 13h4" /></svg>
)

const RefreshIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7" /><path d="M20 4v7h-7" /></svg>
)

/** 左栏 git 副行（基线「main · 3 个改动」）：不是仓库、没有 git 时不渲染。 */
const gitSubline = (line: GitLine | undefined) => (line === undefined ? null : <small data-project-git={line.kind} data-project-git-line="">{line.text}</small>)

function ProjectPath({ path }: { path: string }) {
  const text = useRef<HTMLButtonElement>(null)
  const [result, setResult] = useState<CopyOutcome>()
  const copy = async () => setResult(await copyOrSelect(path, navigator.clipboard, () => selectContents(text.current)))
  return <>
    <button type="button" className="pane-action" data-project-header-path="" ref={text} title={path} aria-label={PROJECT_COPY.copyPath}
      onClick={() => { void copy() }} onBlur={() => { setResult(undefined) }}>{path}</button>
    {result && <span role="status">{COPY_COPY[result]}</span>}
  </>
}

export function ProjectSurface({ api, host, capabilities, projects, directoryPicker, taskList, rooms = [], onOpenTask, onOpenRoom, onNewTask, onNewSession, onRetryTasks }: {
  host?: WorkbenchHost | undefined
  capabilities?: CapabilitiesApi | undefined
  api?: CoreApi
  projects: ProjectsApi | undefined
  directoryPicker?: DirectoryPickerApi | undefined
  taskList?: Loadable<readonly TaskListRow[]>
  rooms?: readonly RoomListRow[]
  onOpenTask?: (target: ProjectTaskTarget) => void
  onOpenRoom?: (room: RoomListRow) => void
  onNewTask?: (projectId: string) => void
  onNewSession?: (projectId: string) => void
  onRetryTasks?: () => void
}) {
  const [loaded, setLoaded] = useState<Loaded>({ status: 'loading' })
  const [archived, setArchived] = useState(false)
  const [creating, setCreating] = useState(false)
  const [menu, setMenu] = useState<string>()
  const [projectError, setProjectError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [selectedTab, setTab] = useState<Tab | 'manage'>('overview')
  const tab = selectedTab === 'manage' ? 'settings' : selectedTab
  const focused = useSyncExternalStore(projectFocus.subscribe, projectFocus.get)
  const revision = useProjectRevision()
  const [selected, setSelected] = useState<string | undefined>(focused?.projectId)
  // 取走焦点后清空：用户改选别的项目后，从同一任务头还能再跳回来。F013：焦点带 tab（设置「代码仓」页跳来落到设置 tab）。
  useEffect(() => { if (focused !== undefined) { setSelected(focused.projectId); setTab(focused.tab ?? 'overview'); projectFocus.set(undefined) } }, [focused])

  const load = useCallback(async (): Promise<void> => {
    if (projects === undefined) return
    try {
      const out = await projects.list({ includeArchived: true })
      setLoaded(isRejection(out) ? { status: 'error', message: out.message } : { status: 'ready', projects: out })
    } catch (e) {
      setLoaded({ status: 'error', message: e instanceof Error ? e.message : String(e) })
    }
  }, [projects])
  // F012-CODE-004：随刷新信号重读（本页写入、任务的项目锁定变化、窗口重新可见）。
  useEffect(() => { void load() }, [load, revision])
  // F042 FR-006：页头刷新重读文件与 git 信息（左栏副行逐个读、同时最多 2 个）。
  const [refresh, setRefresh] = useState(0)
  const all = loaded.status === 'ready' ? loaded.projects : []
  const rows = all.filter(p => (p.state === 'archived') === archived)
  const gitLines = useGitLines(projects, rows, `${String(revision)}:${String(refresh)}`)

  // F012-CODE-006：项目服务不在（Core 行没起来等）时说明读不到，不一直显示「正在读取」。
  if (projects === undefined) {
    return (
      <div data-project-surface="">
        <style>{PROJECT_CSS}</style>
        <p className="pj-state error" data-project-state="unavailable" role="alert">{PROJECT_COPY.unavailable}</p>
      </div>
    )
  }
  // 带着焦点进来的项目可能已归档：选中项不受列表视图限制，读不到才算没有。
  const current = all.find(p => p.project_id === selected) ?? rows[0]
  const afterProjectAction = (projectId: string, restored = false): void => {
    if (restored) { setArchived(false); setSelected(projectId) }
    else if (current?.project_id === projectId) { setSelected(undefined); setTab('files') }
    projectRevision.bump()
  }
  const changeProject = async (project: ProjectView, action: string): Promise<void> => {
    setMenu(undefined)
    if (action === 'manage') {
      setSelected(project.project_id)
      setTab('manage')
      setProjectError(undefined)
      return
    }
    if (action === 'delete' && !window.confirm(`删除项目「${project.title}」？只移除 Orkest 中的项目记录，磁盘目录和文件会保留。`)) return
    setBusy(true)
    setProjectError(undefined)
    try {
      const result = action === 'delete'
        ? await projects.deleteProject({ projectId: project.project_id })
        : await projects.setArchived({ projectId: project.project_id, archived: action === 'archive' })
      if (isRejection(result)) { setProjectError(result.message); return }
      afterProjectAction(project.project_id, action === 'restore')
    } catch (error) {
      setProjectError(error instanceof Error ? error.message : String(error))
    } finally { setBusy(false) }
  }
  const notFound = loaded.status === 'ready' && selected !== undefined && !all.some(p => p.project_id === selected)
  return (
    <div data-project-surface="">
      <style>{PROJECT_CSS}</style>
      <aside className="sp-list" data-project-list="">
        <div className="sp-head">
          <p title={PROJECT_COPY.countOf(rows.length)}>{archived ? PROJECT_COPY.showArchived : PROJECT_COPY.title}</p>
          <button type="button" data-project-archived-toggle="" aria-pressed={archived} aria-label={archived ? PROJECT_COPY.showActiveTitle : PROJECT_COPY.showArchivedTitle} title={archived ? PROJECT_COPY.showActiveTitle : PROJECT_COPY.showArchivedTitle}
            onClick={() => { setArchived(v => !v); setSelected(undefined) }}><ArchiveIcon /></button>
          <button type="button" data-project-new="" aria-label={PROJECT_COPY.newProject} title={PROJECT_COPY.newProject} onClick={() => { setCreating(true) }}>＋</button>
        </div>
        {creating && <NewProjectDialog projects={projects} directoryPicker={directoryPicker} known={loaded.status === 'ready' ? all : undefined} onCancel={() => { setCreating(false) }} onCreated={p => { setCreating(false); setArchived(false); setSelected(p.project_id); projectRevision.bump() }} />}
        <div className="sp-scroll">
          {rows.map(p => (
            <div key={p.project_id} style={{ display: 'flex', alignItems: 'center' }}>
            <button type="button" style={{ flex: '1 1 auto', minWidth: 0 }} className={p.project_id === current?.project_id ? 'sp-item active' : 'sp-item'} data-project-pick={p.project_id} aria-current={p.project_id === current?.project_id} onClick={() => { setSelected(p.project_id); if (selectedTab === 'manage') setTab('settings') }}>
              <ProjectBadge project={p} />
              <span><strong>{p.title}</strong><small data-project-path="" title={p.primary?.resolved_path}>{projectSubtitleOf(p)}</small>{gitSubline(gitLines.get(p.project_id))}</span>
            </button>
            <Menu open={menu === p.project_id} portal align="end" onClose={() => { setMenu(undefined) }}
              onSelect={action => { void changeProject(p, action) }}
              items={[
                { id: 'manage', label: <span data-project-quick-manage="">管理项目</span> },
                p.state === 'active' ? { id: 'archive', label: <span data-project-quick-archive="">归档</span> }
                  : { id: 'restore', label: <span data-project-quick-restore="">恢复</span> },
                { id: 'delete', label: <span data-project-quick-delete="">删除</span> },
              ]}
              anchor={<button type="button" className="tt-icon" aria-label={`操作项目 ${p.title}`} aria-expanded={menu === p.project_id} disabled={busy}
                data-project-row-menu={p.project_id} onClick={() => { setMenu(menu === p.project_id ? undefined : p.project_id) }}>•••</button>} />
            </div>
          ))}
        </div>
      </aside>
      <section className="sp-main project-main">
        {projectError !== undefined && <p className="pj-state error" role="alert" data-project-action-error="">{projectError}</p>}
        {loaded.status === 'loading' && <p className="pj-state" data-project-state="loading">{PROJECT_COPY.loading}</p>}
        {loaded.status === 'error' && <p className="pj-state error" data-project-state="error" role="alert">{loaded.message}</p>}
        {loaded.status === 'ready' && notFound && <p className="pj-state error" data-project-state="not-found" role="alert">读不到这个项目，它的记录可能已损坏。</p>}
        {loaded.status === 'ready' && !notFound && current === undefined && (
          <div className="empty-feature" data-project-state="empty" data-project-empty="">
            <h2>{PROJECT_COPY.empty}</h2><p>{PROJECT_COPY.emptyHint}</p>
            <button type="button" data-project-empty-new="" onClick={() => { setCreating(true) }}>{PROJECT_COPY.newProject}</button>
          </div>
        )}
        {loaded.status === 'ready' && !notFound && current !== undefined && (
          <>
            <div className="pane-bar project-bar" data-project-bar="" data-project-header="">
              <p className="pane-task" data-project-identity=""><ProjectBadge project={current} /><strong data-project-name="">{current.title}</strong>{current.state === 'archived' && <small data-project-archived-badge="">已归档</small>}</p>
              <button type="button" className="pane-action" data-project-home="" disabled title="工作台尚未开放">在工作台查看</button>
              {onNewTask !== undefined && current.state === 'active' && (
                <button type="button" className="primary-button" data-project-new-task="" onClick={() => { onNewTask(current.project_id) }}><WorkbenchIcon name="plus" />新建任务</button>
              )}
              <div className="project-detail">
                {current.primary ? <ProjectPath key={current.primary.resolved_path} path={current.primary.resolved_path} /> : <span>{projectSubtitleOf(current)}</span>}
                {gitLines.has(current.project_id) && <WorkbenchIcon name="branch" size={14} />}
                {gitSubline(gitLines.get(current.project_id))}
                <button className="tt-icon" type="button" data-project-refresh="" aria-label={GIT_COPY.refresh} title={GIT_COPY.refreshTitle} onClick={() => { setRefresh(n => n + 1) }}><RefreshIcon /></button>
              </div>
              <nav className="pane-tabs" role="tablist" aria-label="项目视图" data-project-tabs="">
                {TABS.map(({ key, label, real }) => real === undefined
                  ? <button key={key} type="button" role="tab" data-project-tab={key} disabled aria-disabled="true" aria-selected="false" title={`${label} · ${PROJECT_COPY.later}`}>{label}</button>
                  : <button key={key} type="button" role="tab" data-project-tab={key} className={tab === real ? 'active' : undefined} aria-selected={tab === real} onClick={() => { setTab(real) }}>{label}</button>)}
              </nav>
            </div>
            {tab === 'overview'
              ? <ProjectOverviewTab key={current.project_id} host={host} capabilities={capabilities} api={api} project={current} taskList={taskList ?? { status: 'ready', value: [] }} rooms={rooms} {...(onOpenTask === undefined ? {} : { onOpenTask })} {...(onOpenRoom === undefined ? {} : { onOpenRoom })} {...(onNewSession === undefined ? {} : { onNewSession })} {...(onRetryTasks === undefined ? {} : { onRetryTasks })} />
              : tab === 'files'
                ? <ProjectFilesTab key={current.project_id} project={current} projects={projects} refresh={refresh} />
                : <ProjectSettingsTab key={current.project_id} manage={selectedTab === 'manage'} git={gitLines.get(current.project_id)} project={current} projects={projects} known={all} directoryPicker={directoryPicker} revision={revision} onLifecycleChanged={archived => { afterProjectAction(current.project_id, !archived) }} onChanged={() => { projectRevision.bump() }} />}
          </>
        )}
      </section>
    </div>
  )
}
