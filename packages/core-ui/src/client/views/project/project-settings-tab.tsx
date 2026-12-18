/**
 * F012 T017（`FR-001` / `FR-002` / `FR-003`、`UX-001` / `UX-002`）—— 设置 tab：项目信息、代码仓、文件访问说明、项目管理。
 * 代码仓只从这里添加（用户 2026-11-05）。锁定与校验都在服务端判定，这里只呈现结果；主目录「改路径」按 `primaryChangeOf` 分四态（F012-CODE-001；BUG-20261202002 加「改用真实路径」）。
 * BUG-20261110003：结构照基线稿 VS-26 设置 tab（`.sp-form` 四段 `.fm-sec`：信息卡、代码仓数据表〔名称 / 路径 / 用途 / 访问 / 状态 / 操作〕、
 * 文件访问说明卡、`.fm-danger` 危险操作卡）。F042：「＋ 添加参考仓库」与「改路径」打开与新建项目同一个目录选择（`project-dir-dialog.tsx`）。
 * @module @qiaozhi/orkest-core-ui/client/views/project/project-settings-tab
 */
import { useCallback, useEffect, useRef, useState } from 'react'

import type { ProjectRepoView, ProjectView } from '@qiaozhi/orkest-core-service/types'

import { isRejection } from '../../data/api.ts'
import type { OrRejection, ProjectsApi } from '../../data/api.ts'
import type { DirectoryPickerApi } from '../../data/directory-picker-api.ts'
import { homeShortOf } from '../runtime/runtime-model.ts'
import { PROJECT_COPY, primaryChangeOf, relinkedHintOf } from './project-model.ts'
import type { PrimaryChange } from './project-model.ts'
import { RepoDirDialog } from './project-dir-dialog.tsx'
import { IconPicker, IconPreview } from './project-icon.tsx'
import { ICON_COPY, iconUpdateOf } from './project-icon-model.ts'
import type { RepoDirEntry } from './project-dir-dialog.tsx'

import type { GitLine } from './project-git-model.ts'
import { copyOrSelect, COPY_COPY, selectContents } from './project-copy.ts'
import type { CopyOutcome } from './project-copy.ts'
import { WorkbenchIcon } from '../workbench-icon.tsx'

function ProjectDirectory({ path, locked, git }: { path: string; locked: boolean; git: GitLine | undefined }) {
  const pathText = useRef<HTMLElement>(null)
  const [outcome, setOutcome] = useState<CopyOutcome>()
  const copy = async () => setOutcome(await copyOrSelect(path, navigator.clipboard, () => selectContents(pathText.current)))
  return <>
    <section className="fm-sec" data-project-directory="">
      <h2>项目目录</h2>
      <div className="fm-card">
        <strong ref={pathText}>{path}</strong>
        <p>{locked ? '已有派工，主目录已锁定。' : '当前主目录'}</p>
        <button type="button" className="pane-action" data-project-copy-path="" onClick={() => { void copy() }}>
          <WorkbenchIcon name="copy" size={15} />{PROJECT_COPY.copyPath}
        </button>
        {outcome !== undefined && <span role="status">{COPY_COPY[outcome]}</span>}
      </div>
    </section>
    {git !== undefined && <section className="fm-sec" data-project-version-control="">
      <h2>版本控制</h2>
      <div className="fm-card"><WorkbenchIcon name="branch" /><span>{git.text}</span></div>
    </section>}
  </>
}

export function ProjectSettingsTab({ manage, git, project, projects, known, directoryPicker, revision, onChanged, onLifecycleChanged }: {
  manage: boolean
  project: ProjectView
  git: GitLine | undefined
  projects: ProjectsApi
  /** 已知的项目（含归档）：目录选择的最近目录按入口排除。 */
  known: readonly ProjectView[] | undefined
  directoryPicker: DirectoryPickerApi | undefined
  revision: number
  onChanged: () => void
  onLifecycleChanged?: (archived: boolean) => void
}) {
  const [title, setTitle] = useState(project.title)
  const [description, setDescription] = useState(project.description ?? '')
  /** F042 FR-009：图标草稿（随「保存更改」写入；清除即删字段）。 */
  const [icon, setIcon] = useState<string | undefined>(project.icon)
  const [repos, setRepos] = useState<readonly ProjectRepoView[] | undefined>()
  const [reposError, setReposError] = useState<string | undefined>()
  const [error, setError] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  /** F042 T011：添加参考仓 / 改主目录打开同一个目录选择对话框（替换 F012 的粘贴路径表单）。 */
  const [dialog, setDialog] = useState<RepoDirEntry | undefined>()
  const primaryChange: PrimaryChange | undefined = repos?.map(primaryChangeOf).find(c => c !== undefined)

  const loadRepos = useCallback(async (): Promise<void> => {
    try {
      const out = await projects.listRepos({ projectId: project.project_id })
      if (isRejection(out)) setReposError(out.message)
      else { setRepos(out); setReposError(undefined) }
    } catch (e) {
      setReposError(e instanceof Error ? e.message : String(e))
    }
  }, [project.project_id, projects])
  useEffect(() => { setTitle(project.title); setDescription(project.description ?? ''); setIcon(project.icon); setError(undefined); setDialog(undefined) }, [project.project_id, project.title, project.description, project.icon])
  // F012-CODE-004：锁定状态随派工变化，随刷新信号重读代码仓。
  useEffect(() => { void loadRepos() }, [loadRepos, revision])

  /** 跑一次写操作：拒绝原样显示，成功后刷新。 */
  const run = async (work: () => Promise<OrRejection<unknown>>, after?: () => void): Promise<void> => {
    setBusy(true); setError(undefined)
    try {
      const out = await work()
      if (isRejection(out)) { setError(out.message); return }
      after?.()
      onChanged()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally { setBusy(false) }
  }

  // v2.0 的设置只展示目录与版本控制。主目录异常时仍直接给出修复入口。
  const directory = project.primary
  if (!manage && directory && !reposError && !repos?.some(r => r.status === 'missing' || r.relinked_to !== undefined)) {
    return <div className="project-pane sp-form" data-project-settings="">
      <ProjectDirectory key={directory.resolved_path} path={directory.resolved_path} locked={primaryChange === 'locked'} git={git} />
    </div>
  }
  return (
    <div className="project-pane sp-form" data-project-settings="" data-project-management="">
      {error !== undefined && <p className="fm-hint error" data-project-error="" role="alert">{error}</p>}
      <section className="fm-sec" data-project-info="" data-project-settings-section="info">
        <h2>项目信息</h2>
        <div className="fm-card">
          <label className="fm-field"><span>{PROJECT_COPY.nameLabel}</span>
            <input type="text" data-project-title-input="" value={title} onChange={e => { setTitle(e.target.value) }} /></label>
          <div className="fm-field" data-project-icon-field="">
            <span>{ICON_COPY.label}</span>
            <div className="fm-avatar"><IconPreview icon={icon} title={project.title} /><small className="fm-hint">{ICON_COPY.hint}</small></div>
            <IconPicker value={icon} onChange={setIcon} />
          </div>
          <label className="fm-field"><span>{PROJECT_COPY.descriptionLabel}</span>
            <textarea data-project-description-input="" rows={2} value={description} onChange={e => { setDescription(e.target.value) }} /></label>
          <div className="fm-actions"><button className="primary-button" type="button" data-project-save="" disabled={busy} onClick={() => { void run(() => projects.updateProject({ projectId: project.project_id, title, description, ...iconUpdateOf(project.icon, icon) })) }}>{PROJECT_COPY.save}</button></div>
        </div>
      </section>

      <section className="fm-sec" data-project-repos="" data-project-settings-section="repos">
        <div className="pane-h-row project-settings-section-head">
          <h2>代码仓</h2>
          <button className="pane-action" type="button" data-repo-add-open="" onClick={() => { setDialog('add_repo') }}>{PROJECT_COPY.addReferenceOpen}</button>
        </div>
        <div className="fm-card fm-card-flush">
          {reposError !== undefined && <p className="fm-hint error" data-repos-error="">{reposError}</p>}
          {repos === undefined && reposError === undefined && <p className="fm-hint">{PROJECT_COPY.loading}</p>}
          {repos !== undefined && (
            <div className="data-list project-repo-list" role="table" aria-label="项目代码仓">
              <div className="dl-head" role="row"><span>{PROJECT_COPY.colName}</span><span>{PROJECT_COPY.colPath}</span><span>{PROJECT_COPY.colRole}</span><span>{PROJECT_COPY.colAccess}</span><span>{PROJECT_COPY.colStatus}</span><span /></div>
              {repos.map(r => (
                <div key={r.repo_id} className="dl-row" role="row" data-repo-row={r.repo_id} data-repo-role={r.role} data-repo-status={r.status}>
                  <span className="dl-title">{r.display_name}</span>
                  <span className="dl-dim" title={r.resolved_path}><code>{homeShortOf(r.resolved_path)}</code></span>
                  <span className={r.role === 'primary' ? 'pill success' : 'pill'}>{r.role === 'primary' ? PROJECT_COPY.rolePrimary : PROJECT_COPY.roleRef}</span>
                  <span className={r.role === 'primary' ? 'pill success' : 'pill'} data-repo-access="">{r.role === 'primary' ? PROJECT_COPY.roleWriter : PROJECT_COPY.roleReference}</span>
                  <span className={r.status === 'available' ? 'pill success' : 'pill warn'} data-repo-state="">{r.status === 'available' ? PROJECT_COPY.statusOk : PROJECT_COPY.statusMissing}</span>
                  <span className="dl-act">
                    {r.role === 'reference' && <button className="pane-action" type="button" data-repo-remove={r.repo_id} disabled={busy} onClick={() => { void run(() => projects.removeRepo({ projectId: project.project_id, repoId: r.repo_id })) }}>{PROJECT_COPY.remove}</button>}
                    {r.role === 'primary' && r.relinked_to !== undefined && <button className="pane-action" type="button" data-repo-relink={r.relinked_to} disabled={busy} onClick={() => { const path = r.relinked_to; if (path !== undefined) void run(() => projects.setPrimaryRepo({ projectId: project.project_id, path })) }}>{PROJECT_COPY.relinkPrimary}</button>}
                    {r.role === 'primary' && primaryChange !== 'locked' && primaryChange !== 'relinked' && <button className="pane-action" type="button" data-repo-change="" data-repo-change-kind={primaryChange} onClick={() => { setDialog('set_primary') }}>{PROJECT_COPY.changePrimary}</button>}
                  </span>
                </div>
              ))}
            </div>
          )}
          {primaryChange === 'locked' && <small className="fm-hint repo-locked" data-repo-change-locked="">{PROJECT_COPY.primaryLocked}</small>}
          {repos?.map(r => { const hint = relinkedHintOf(r); return hint === undefined ? null : <small key={`relinked-${r.repo_id}`} className="fm-hint warn" data-repo-relinked={r.repo_id}>{hint}</small> })}
          {dialog !== undefined && (
            <RepoDirDialog entry={dialog} project={project} known={known} projects={projects} directoryPicker={directoryPicker} primaryChange={primaryChange}
              onCancel={() => { setDialog(undefined) }} onDone={() => { setDialog(undefined); onChanged() }} />
          )}
          <small className="fm-hint" data-repo-note="">{PROJECT_COPY.repoNote}</small>
        </div>
      </section>

      <section className="fm-sec" data-project-settings-section="access">
        <h2>文件访问</h2>
        <div className="fm-card fm-note" data-file-access-note="">
          <p>{PROJECT_COPY.fileAccess}</p>
          <small className="fm-hint">{PROJECT_COPY.fileAccessLater}</small>
        </div>
      </section>

      <section className="fm-sec fm-sec-danger" data-project-manage="" data-project-settings-section="manage">
        <h2>项目管理</h2>
        <div className="fm-card fm-danger" data-project-danger="">
          <p><b>{project.state === 'active' ? PROJECT_COPY.archive : PROJECT_COPY.restore}</b><small className="fm-hint">{PROJECT_COPY.archiveNote}</small></p>
          {project.state === 'active'
            ? <button className="danger-button" type="button" data-project-archive="" disabled={busy} onClick={() => { void run(() => projects.setArchived({ projectId: project.project_id, archived: true }), () => { onLifecycleChanged?.(true) }) }}>{PROJECT_COPY.archive}</button>
            : <button className="primary-button" type="button" data-project-restore="" disabled={busy} onClick={() => { void run(() => projects.setArchived({ projectId: project.project_id, archived: false }), () => { onLifecycleChanged?.(false) }) }}>{PROJECT_COPY.restore}</button>}
        </div>
      </section>
    </div>
  )
}
