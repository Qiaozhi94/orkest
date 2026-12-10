/**
 * F015 T024 —— 派工标签与时刻（资源视图的组头「实现 · gpt-5.6 · high」「派工 #2 · 10:20:15 → 10:48:30」）。
 *
 * 派工事实来自 Core 的 Room 投影（`orkestProjection.roomView`，经 Remote 取得，只做类型导入）：行为标签取投影里的
 * `behaviors`、组合取派工的 `combo_snapshot.combo_label`、序号按派工创建先后。投影拿不到时（Core 未就绪、派工不在主 Room）
 * 退回以派工 id 尾段标注——不留空白。
 * @module @qiaozhi/orkest-artifact/client/labels
 */
import type { WorkspaceChangeSet } from '@qiaozhi/orkest-contracts'

export interface DispatchFact {
  readonly dispatch_id: string
  readonly created_at: string
  readonly mode?: string
  /** 派工状态（Room 投影原样带出；资源视图据「在跑」决定轮询，F015-CODE-006）。 */
  readonly state?: string
  readonly combo_snapshot: Readonly<Record<string, string>>
}

export interface DispatchLabelSource {
  readonly dispatches: readonly DispatchFact[]
  readonly behaviors?: readonly { readonly mode: string; readonly label: string }[]
}

export interface DispatchLabel {
  /** 「行为 · 组合」。 */
  readonly title: string
  /** 「派工 #n」。 */
  readonly ordinal: string
  /** 「行为 · 组合 · 派工 #n」。 */
  readonly full: string
  /** 「行为 · 组合（派工 #n）」：重叠标注里指代对方派工。 */
  readonly ref: string
}

export type LabelOf = (dispatchId: string) => DispatchLabel

function labelOf(title: string, ordinal: string): DispatchLabel {
  return { title, ordinal, full: `${title} · ${ordinal}`, ref: `${title}（${ordinal}）` }
}

export function dispatchLabelsOf(source: DispatchLabelSource | undefined): LabelOf {
  const ordered = [...(source?.dispatches ?? [])].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.dispatch_id.localeCompare(b.dispatch_id))
  const behaviors = new Map((source?.behaviors ?? []).map(b => [b.mode, b.label]))
  const known = new Map<string, DispatchLabel>()
  ordered.forEach((d, i) => {
    const behavior = d.mode === undefined ? undefined : behaviors.get(d.mode) ?? d.mode
    const combo = d.combo_snapshot.combo_label ?? d.combo_snapshot.combo_ref ?? d.combo_snapshot.executor_id
    const title = [behavior, combo].filter((x): x is string => x !== undefined && x !== '').join(' · ') || '派工'
    known.set(d.dispatch_id, labelOf(title, `派工 #${String(i + 1)}`))
  })
  return id => known.get(id) ?? labelOf('派工', `派工 ${id.slice(-6)}`)
}

const pad = (n: number): string => String(n).padStart(2, '0')

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
}

/** 本地时刻：同日「HH:MM:SS」、前一天「昨天 HH:MM:SS」、更早「MM-DD HH:MM」。 */
export function clockText(iso: string, now: Date): string {
  const t = new Date(iso)
  if (Number.isNaN(t.getTime())) return iso
  const hms = `${pad(t.getHours())}:${pad(t.getMinutes())}:${pad(t.getSeconds())}`
  if (sameDay(t, now)) return hms
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  if (sameDay(t, yesterday)) return `昨天 ${hms}`
  return `${pad(t.getMonth() + 1)}-${pad(t.getDate())} ${pad(t.getHours())}:${pad(t.getMinutes())}`
}

/** 执行还在跑：前快照已拍（或正在拍）、后快照未到。 */
export function isRunning(set: WorkspaceChangeSet): boolean {
  return set.state === 'pending_before' || set.state === 'before_ok'
}

/** 组头元信息：「派工 #n · 起 → 止」；执行中「派工 #n · 起 起」；没有后快照只给起点；都没有只给序号。 */
export function groupMetaOf(set: WorkspaceChangeSet, label: DispatchLabel, now: Date): string {
  if (set.before_at === undefined) return label.ordinal
  const from = clockText(set.before_at, now)
  if (set.after_at === undefined) return isRunning(set) ? `${label.ordinal} · ${from} 起` : `${label.ordinal} · ${from}`
  return `${label.ordinal} · ${from} → ${clockText(set.after_at, now)}`
}
