/**
 * F042 T011（`FR-003`、`UX-002`）—— 添加参考仓与改主目录的对话框：与新建项目同一个目录选择（浏览、粘贴、选中即检查、最近目录），
 * 替换 F012 的粘贴路径表单。检查带入口（`add_repo` / `set_primary`）与项目，冲突在提交前就写明；提交成功记进最近目录。
 * 锚点沿用 F012：添加 `[data-repo-add]`、改主目录 `[data-repo-change-submit]` / `[data-repo-change-cancel]` / `[data-repo-change-warning]`。
 * @module @qiaozhi/orkest-core-ui/client/views/project/project-dir-dialog
 */
import { useMemo, useState } from 'react'

import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ProjectDirInspection, ProjectView, RepoRef } from '@qiaozhi/orkest-core-service/types'

import { isRejection } from '../../data/api.ts'
import type { OrRejection, ProjectsApi } from '../../data/api.ts'
import type { DirectoryPickerApi } from '../../data/directory-picker-api.ts'
import { WIDE_MODAL, WideModalStyle } from '../wide-modal.tsx'
import { DirectoryPicker } from './project-dir-picker.tsx'
import { PROJECT_COPY } from './project-model.ts'
import type { PrimaryChange } from './project-model.ts'
import { PROJECT_NEW_CSS } from './project-new-style.ts'
import { readRecentDirs, recentCandidatesOf, recordRecentDir } from './project-recent-dirs.ts'

export type RepoDirEntry = 'add_repo' | 'set_primary'

const COPY = {
  add_repo: { title: '添加参考仓库', label: '参考仓目录', submit: '添加' },
  set_primary: { title: '修改主目录', label: '新的主目录', submit: '改到这个目录' },
} as const

export function RepoDirDialog({ entry, project, known, projects, directoryPicker, primaryChange, onDone, onCancel }: {
  entry: RepoDirEntry
  project: ProjectView
  /** 已知的项目（含归档）：最近目录按入口排除。 */
  known: readonly ProjectView[] | undefined
  projects: ProjectsApi
  directoryPicker: DirectoryPickerApi | undefined
  /** 改主目录的三态（`after_missing` 先提示老成员换新会话）。 */
  primaryChange?: PrimaryChange | undefined
  onDone: () => void
  onCancel: () => void
}) {
  const [inspection, setInspection] = useState<ProjectDirInspection | undefined>()
  const [error, setError] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const [stored] = useState(readRecentDirs)
  const recent = useMemo(() => (known === undefined ? undefined : recentCandidatesOf(entry, stored, known, project.project_id)), [stored, known, entry, project.project_id])
  const copy = COPY[entry]

  const submit = async (): Promise<void> => {
    if (inspection === undefined || busy) return
    setBusy(true); setError(undefined)
    try {
      const input = { projectId: project.project_id, path: inspection.resolved_path }
      const out: OrRejection<RepoRef> = entry === 'add_repo' ? await projects.addRepo(input) : await projects.setPrimaryRepo(input)
      if (isRejection(out)) { setError(out.message); return }
      recordRecentDir(out.resolved_path)
      onDone()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally { setBusy(false) }
  }

  const submitAnchor = entry === 'add_repo' ? { 'data-repo-add': '' } : { 'data-repo-change-submit': '' }
  const cancelAnchor = entry === 'add_repo' ? { 'data-repo-add-cancel': '' } : { 'data-repo-change-cancel': '' }
  const footer = (
    <>
      <Button {...cancelAnchor} disabled={busy} onClick={onCancel}>{PROJECT_COPY.cancel}</Button>
      <Button variant="primary" {...submitAnchor} disabled={busy || inspection === undefined} onClick={() => { void submit() }}>{copy.submit}</Button>
    </>
  )
  return (
    <Modal {...WIDE_MODAL} open onClose={() => { if (!busy) onCancel() }} title={copy.title} closeLabel={`关闭${copy.title}`} footer={footer}>
      <form data-project-dialog="" data-repo-dir-form={entry} onSubmit={e => { e.preventDefault(); void submit() }}>
        <WideModalStyle />
        <style>{PROJECT_NEW_CSS}</style>
        {entry === 'set_primary' && (
          <p className={primaryChange === 'after_missing' ? 'fm-hint warn' : 'fm-hint'} data-repo-change-warning={primaryChange ?? ''}>
            {primaryChange === 'after_missing' ? PROJECT_COPY.changePrimaryConfirm : PROJECT_COPY.changePrimaryFree}
          </p>
        )}
        <DirectoryPicker entry={entry} projectId={project.project_id} projects={projects} directoryPicker={directoryPicker} recent={recent} label={copy.label} onChange={setInspection} />
        {error !== undefined && <p className="fm-hint error" data-project-error="" role="alert">{error}</p>}
      </form>
    </Modal>
  )
}
