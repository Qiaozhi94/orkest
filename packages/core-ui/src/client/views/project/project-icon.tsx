/**
 * F042 T016（`FR-009`）—— 项目徽标与图标选择。徽标：左栏行与页头（`data-project-badge` + `data-project-badge-kind` = icon / symbol）。
 * 图标选择：预置一行常用 emoji（`data-project-icon-option`）、粘贴框（`data-project-icon-input`，回车确定，只收一个 emoji）、清除
 * （`data-project-icon-clear`）；新建对话框与设置 tab 项目信息卡共用。纯逻辑在 `project-icon-model.ts`。
 * @module @qiaozhi/orkest-core-ui/client/views/project/project-icon
 */
import { useState } from 'react'

import type { ProjectView } from '@qiaozhi/orkest-core-service/types'

import { ICON_COPY, PROJECT_ICON_PRESETS, iconInputOf, projectBadgeOf } from './project-icon-model.ts'

/** 左栏行与页头的项目徽标（基线 `.scope-symbol.project` / `.emoji`）。 */
export function ProjectBadge({ project }: { project: Pick<ProjectView, 'title' | 'icon'> }) {
  const badge = projectBadgeOf(project)
  return <span className={badge.kind === 'icon' ? 'scope-symbol emoji' : 'scope-symbol'} data-project-badge="" data-project-badge-kind={badge.kind} aria-hidden="true">{badge.text}</span>
}

/** 选择中的图标预览（不是徽标锚点）。 */
export function IconPreview({ icon, title }: { icon: string | undefined; title: string }) {
  const badge = projectBadgeOf({ title, ...(icon === undefined ? {} : { icon }) })
  return <span className={badge.kind === 'icon' ? 'scope-symbol emoji' : 'scope-symbol'} data-project-icon-preview={badge.kind} aria-hidden="true">{badge.text}</span>
}

export function IconPicker({ value, onChange }: { value: string | undefined; onChange: (icon: string | undefined) => void }) {
  const [paste, setPaste] = useState('')
  const [invalid, setInvalid] = useState(false)
  const take = (): void => {
    const out = iconInputOf(paste)
    setInvalid(!out.ok)
    if (out.ok) { onChange(out.icon); setPaste('') }
  }
  return (
    <div className="project-icon-picker" data-project-icon-picker="">
      <div className="project-icon-options" role="group" aria-label={ICON_COPY.presets}>
        {PROJECT_ICON_PRESETS.map(e => (
          <button key={e} type="button" aria-pressed={e === value} data-project-icon-option={e} onClick={() => { setInvalid(false); onChange(e) }}>{e}</button>
        ))}
        <button className="pane-action" type="button" data-project-icon-clear="" disabled={value === undefined} onClick={() => { setInvalid(false); onChange(undefined) }}>{ICON_COPY.clear}</button>
      </div>
      <input type="text" data-project-icon-input="" placeholder={ICON_COPY.paste} aria-label={ICON_COPY.pasteLabel} value={paste}
        onChange={e => { setPaste(e.target.value); setInvalid(false) }}
        onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); take() } }} />
      {invalid && <small className="fm-hint error" role="alert" data-project-icon-error="">{ICON_COPY.invalid}</small>}
    </div>
  )
}
