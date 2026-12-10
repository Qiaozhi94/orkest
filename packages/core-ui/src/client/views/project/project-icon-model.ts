/**
 * F042 T016（`FR-009`、`AC-009`）—— 项目图标的纯模型：预置一行常用 emoji、粘贴输入的判定（与服务端同一个 `isProjectIcon`：
 * 恰好一个字素且整体是 RGI emoji）、徽标（有图标用图标，否则两字母项目符号）。
 * @module @qiaozhi/orkest-core-ui/client/views/project/project-icon-model
 */
import { isProjectIcon } from '@qiaozhi/orkest-core-domain'
import type { ProjectView } from '@qiaozhi/orkest-core-service/types'

import { scopeSymbolOf } from './project-model.ts'

/** 基线 VS-26 的预置一行。 */
export const PROJECT_ICON_PRESETS: readonly string[] = ['🎨', '🧭', '📦', '🛠️', '🧪', '📚', '🚀', '🌱']

export const ICON_COPY = {
  label: '项目图标',
  hint: '可选；不设时显示项目名的两个字母。',
  presets: '常用图标',
  paste: '或粘贴一个 emoji，回车确定',
  pasteLabel: '粘贴 emoji',
  invalid: '只能是一个 emoji',
  clear: '清除图标',
} as const

/** 粘贴框的输入：去掉首尾空白后恰好一个 emoji 才收。 */
export function iconInputOf(raw: string): { readonly ok: true; readonly icon: string } | { readonly ok: false } {
  const icon = raw.trim()
  return isProjectIcon(icon) ? { ok: true, icon } : { ok: false }
}

/** 项目徽标：有图标显示图标，否则两字母项目符号（BUG-20261110003 `scopeSymbolOf`）。 */
export function projectBadgeOf(project: Pick<ProjectView, 'title' | 'icon'>): { readonly kind: 'icon' | 'symbol'; readonly text: string } {
  const icon = project.icon
  return typeof icon === 'string' && icon !== '' ? { kind: 'icon', text: icon } : { kind: 'symbol', text: scopeSymbolOf(project.title) }
}

/**
 * 设置 tab 保存时 `icon` 怎么传：没动不传；设了传字符串；清除传 `null`（服务端删字段，IR-004）。
 * `draft` 为 `undefined` 表示没有图标。
 */
export function iconUpdateOf(saved: string | undefined, draft: string | undefined): { readonly icon?: string | null } {
  if (draft === saved) return {}
  return { icon: draft ?? null }
}
