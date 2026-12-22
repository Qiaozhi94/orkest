/**
 * F015 T015 / BUG-20261215007 — Room 派工结果下方的精简产出行模型（spec FR-008 / UX-004）。
 * - 按派工列出 OutputRef：文件名、目录路径、kind、revision、工作区变更行数统计（`OutputDiffStat`）；
 * - 点击整行 = 切到资源 tab 并带 focus（output）；能力不可用时行仍在（ADR-0010 决策 4）；
 * - 超过 3 个产出文件时默认展示前 3 行，支持展开全部与收起。
 * @module @qiaozhi/orkest-core-ui/client/views/output-row-model
 */
import type { OutputRef, PluginCapabilityState } from '@qiaozhi/orkest-contracts'
import type { TaskViewFocus } from '@qiaozhi/orkest-contracts/client'
import type { OutputDiffStat } from '@qiaozhi/orkest-core-service/types'

/** 超过此阈值时默认展示前 3 行，其余折叠在展开按钮下。 */
export const OUTPUT_PREVIEW_LIMIT = 3

export interface OutputRow {
  readonly id: string
  readonly title: string
  readonly kind: string
  readonly rev?: number
  readonly sourcePath?: string
  /** 主显示名（优先文件名或自定义标题）。 */
  readonly fileName: string
  /** 辅助路径（所在目录或完整来源路径），不与主显示名重复。 */
  readonly dirPath?: string
  /** 该产出在对应执行中的工作区变更行数统计；无快照差异时缺省（不伪造 0）。 */
  readonly diffStat?: OutputDiffStat
  readonly open: { readonly kind: 'focus'; readonly focus: TaskViewFocus } | { readonly kind: 'unavailable'; readonly text: string }
}

export interface OutputGroupSummary {
  readonly count: number
  readonly totalAdded: number
  readonly totalDeleted: number
  /** 至少有一条非二进制文件带有真实 diff 行数统计。 */
  readonly hasDiffStats: boolean
}

const OPENABLE = new Set<PluginCapabilityState>(['available', 'degraded'])

function splitPath(path: string): { readonly base: string; readonly dir?: string } {
  const normalized = path.replace(/^\.\/+/u, '')
  const slash = normalized.lastIndexOf('/')
  if (slash < 0) return { base: normalized }
  return { base: normalized.slice(slash + 1), dir: normalized.slice(0, slash + 1) }
}

function displayNamesOf(title: string, sourcePath: string | undefined): { readonly fileName: string; readonly dirPath?: string } {
  const trimmedTitle = title.trim()
  if (sourcePath !== undefined && sourcePath.trim() !== '') {
    const cleanSource = sourcePath.trim().replace(/^\.\/+/u, '')
    const { base, dir } = splitPath(cleanSource)
    if (trimmedTitle === '' || trimmedTitle === base || trimmedTitle === cleanSource) {
      return dir === undefined ? { fileName: base } : { fileName: base, dirPath: dir }
    }
    return { fileName: trimmedTitle, dirPath: cleanSource }
  }
  const { base, dir } = splitPath(trimmedTitle)
  return dir === undefined ? { fileName: base } : { fileName: base, dirPath: dir }
}

export function outputRowsOf(
  view: { readonly outputs?: readonly OutputRef[]; readonly outputStats?: Readonly<Record<string, OutputDiffStat>> },
  dispatchId: string,
  state: PluginCapabilityState,
): readonly OutputRow[] {
  return (view.outputs ?? [])
    .filter(o => o.dispatch_id === dispatchId)
    .map(o => outputRowOf(o, state, view.outputStats?.[o.id]))
}

export function outputRowOf(o: OutputRef, state: PluginCapabilityState, diffStat?: OutputDiffStat): OutputRow {
  const rev = /@(\d+)$/u.exec(o.target_ref)?.[1]
  const names = displayNamesOf(o.title, o.source_path)
  return {
    id: o.id,
    title: o.title,
    kind: o.kind,
    ...(rev === undefined ? {} : { rev: Number(rev) }),
    ...(o.source_path === undefined ? {} : { sourcePath: o.source_path }),
    ...names,
    ...(diffStat === undefined ? {} : { diffStat }),
    open: OPENABLE.has(state) ? { kind: 'focus', focus: { kind: 'output', outputRefId: o.id } } : { kind: 'unavailable', text: '能力当前不可用' },
  }
}

export function outputGroupSummaryOf(rows: readonly OutputRow[]): OutputGroupSummary {
  let totalAdded = 0
  let totalDeleted = 0
  let hasDiffStats = false
  for (const r of rows) {
    if (r.diffStat === undefined || r.diffStat.binary === true) continue
    hasDiffStats = true
    totalAdded += r.diffStat.added
    totalDeleted += r.diffStat.deleted
  }
  return { count: rows.length, totalAdded, totalDeleted, hasDiffStats }
}

export function visibleOutputRowsOf(
  rows: readonly OutputRow[],
  expandedAll: boolean,
): { readonly visible: readonly OutputRow[]; readonly hiddenCount: number } {
  if (expandedAll || rows.length <= OUTPUT_PREVIEW_LIMIT) return { visible: rows, hiddenCount: 0 }
  return { visible: rows.slice(0, OUTPUT_PREVIEW_LIMIT), hiddenCount: rows.length - OUTPUT_PREVIEW_LIMIT }
}

export function diffStatusGlyphOf(status: OutputDiffStat['status']): 'A' | 'M' | 'D' | 'R' {
  switch (status) {
    case 'added': return 'A'
    case 'deleted': return 'D'
    case 'renamed': return 'R'
    case 'modified': return 'M'
  }
}
