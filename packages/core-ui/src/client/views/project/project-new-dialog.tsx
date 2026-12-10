/**
 * BUG-20261109002 —— 新建项目对话框：项目名称（必填，缺省跟随目录名）、描述、代码目录。
 * F042 T011：代码目录用三入口共用的目录选择（`project-dir-picker.tsx`，entry = create）；建成后记进最近目录。
 * BUG-20261112004：对话框本身不出滚动条——图标选择收进名称左边的图标按钮（`[data-project-icon-button]`，点开是弹出面板），
 * 描述改单行，目录区「最近目录」与浏览二选一。纯逻辑在 `project-new-model.ts`。
 * @module @qiaozhi/orkest-core-ui/client/views/project/project-new-dialog
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'

import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ProjectDirInspection, ProjectView } from '@qiaozhi/orkest-core-service/types'

import { isRejection } from '../../data/api.ts'
import type { ProjectsApi } from '../../data/api.ts'
import type { DirectoryPickerApi } from '../../data/directory-picker-api.ts'
import { WIDE_MODAL, WideModalStyle } from '../wide-modal.tsx'
import { DirectoryPicker } from './project-dir-picker.tsx'
import { IconPicker, IconPreview } from './project-icon.tsx'
import type { Mode } from './project-dir-picker.tsx'
import { NEW_PROJECT_COPY as C, canCreateProject, titleAfterInspect } from './project-new-model.ts'
import { PROJECT_NEW_CSS, PROJECT_NEW_MODAL_CLASS } from './project-new-style.ts'
import { readRecentDirs, recentCandidatesOf, recordRecentDir } from './project-recent-dirs.ts'
import { randomId } from '../../random-id.ts'

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/**
 * 名称行：输入框左边的图标按钮与弹出面板（预置 emoji、粘贴、清除，与设置 tab 同一个 `IconPicker`）。点外面、Escape、选定后关闭；
 * Escape 在捕获阶段处理并 preventDefault——dsh `Modal` 的 Escape 监听在冒泡阶段、见 defaultPrevented 即不关，只关面板不关对话框。
 */
function NameRow({ icon, title, onChange, children }: { icon: string | undefined; title: string; onChange: (icon: string | undefined) => void; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const pop = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const doc = button.current?.ownerDocument ?? document
    const keydown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.isComposing) return
      e.preventDefault(); e.stopPropagation()
      setOpen(false); button.current?.focus()
    }
    const pointerdown = (e: Event): void => {
      const t = e.target as Node | null
      if (t !== null && (pop.current?.contains(t) === true || button.current?.contains(t) === true)) return
      setOpen(false)
    }
    doc.addEventListener('keydown', keydown, true)
    doc.addEventListener('pointerdown', pointerdown, true)
    return () => { doc.removeEventListener('keydown', keydown, true); doc.removeEventListener('pointerdown', pointerdown, true) }
  }, [open])
  return (
    <div className="project-name-row">
      <button ref={button} type="button" data-project-icon-button="" aria-label={C.iconButton} title={C.iconButton} aria-expanded={open} onClick={() => { setOpen(o => !o) }}>
        <IconPreview icon={icon} title={title} />
      </button>
      {open && (
        <div ref={pop} className="project-icon-pop" role="group" aria-label={C.iconButton} data-project-icon-pop="">
          <IconPicker value={icon} onChange={next => { onChange(next); setOpen(false); button.current?.focus() }} />
        </div>
      )}
      {children}
    </div>
  )
}

export function NewProjectDialog({ projects, directoryPicker, known, onCreated, onCancel }: {
  projects: ProjectsApi
  directoryPicker: DirectoryPickerApi | undefined
  /** 已知的项目（含归档），最近目录按它排除已被占作主目录的目录；还没读到为 undefined（最近目录先不列）。 */
  known: readonly ProjectView[] | undefined
  onCreated: (project: ProjectView) => void
  onCancel: () => void
}) {
  const [mode, setMode] = useState<Mode>(directoryPicker === undefined ? 'none' : 'browse')
  const [title, setTitle] = useState({ title: '', edited: false })
  const [description, setDescription] = useState('')
  const [icon, setIcon] = useState<string | undefined>()
  const [inspection, setInspection] = useState<ProjectDirInspection | undefined>()
  const [error, setError] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const [stored] = useState(readRecentDirs)
  const recent = useMemo(() => (known === undefined ? undefined : recentCandidatesOf('create', stored, known)), [stored, known])

  const picked = (next: ProjectDirInspection | undefined): void => {
    setInspection(next); setError(undefined)
    if (next !== undefined) setTitle(t => ({ ...t, title: titleAfterInspect(t, next.name) }))
  }

  const submit = async (): Promise<void> => {
    if (inspection === undefined || !canCreateProject({ title: title.title, inspection, busy })) return
    setBusy(true); setError(undefined)
    try {
      const desc = description.trim()
      const out = await projects.createProject({ title: title.title.trim(), ...(desc === '' ? {} : { description: desc }), ...(icon === undefined ? {} : { icon }), path: inspection.resolved_path, idempotencyKey: randomId() })
      if (isRejection(out)) { setError(out.message); return }
      recordRecentDir(out.primary?.resolved_path ?? inspection.resolved_path)
      onCreated(out)
    } catch (e) {
      setError(errorText(e))
    } finally { setBusy(false) }
  }

  const footer = (
    <>
      <Button data-project-new-cancel="" disabled={busy} onClick={onCancel}>{C.cancel}</Button>
      <Button variant="primary" data-project-new-submit="" disabled={!canCreateProject({ title: title.title, inspection, busy })} onClick={() => { void submit() }}>{busy ? C.creating : C.create}</Button>
    </>
  )
  return (
    <Modal {...WIDE_MODAL} className={PROJECT_NEW_MODAL_CLASS} open onClose={() => { if (!busy) onCancel() }} title={C.dialogTitle} closeLabel={C.closeLabel} footer={footer}>
      <form data-project-dialog="" data-project-new-form="" data-project-new-mode={mode} onSubmit={e => { e.preventDefault(); void submit() }}>
        <WideModalStyle />
        <style>{PROJECT_NEW_CSS}</style>
        <div className="fm-field" data-project-icon-field="">
          <span>{C.titleLabel}<em aria-hidden="true">*</em></span>
          <NameRow icon={icon} title={title.title} onChange={setIcon}>
            <input type="text" data-project-new-title="" data-modal-autofocus="" required aria-label={C.titleLabel} placeholder={C.titlePlaceholder} value={title.title}
              onChange={e => { setTitle({ title: e.target.value, edited: true }) }} />
          </NameRow>
        </div>
        <label className="fm-field"><span>{C.descriptionLabel}</span>
          <input type="text" data-project-new-description="" placeholder={C.descriptionPlaceholder} value={description} onChange={e => { setDescription(e.target.value) }} /></label>
        <DirectoryPicker entry="create" projects={projects} directoryPicker={directoryPicker} recent={recent} label={C.dirLabel} onChange={picked} onModeChange={setMode} />
        {error !== undefined && <p className="fm-hint error" data-project-new-error="" role="alert">{error}</p>}
      </form>
    </Modal>
  )
}
