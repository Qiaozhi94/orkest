/**
 * F015 T024 —— 带行号的 hunk 视图的行模型（基线稿 VS-40；design §4 `diff`）。
 *
 * 输入是 Core `diff` / `restorePreview` 给出的 hunk（上游 `WorkspaceDiffHunk` 同形，`lines` 每行带 `+` / `-` / 空格前缀），
 * **不重新求差**：按 `oldStart` / `newStart` 逐行累加出新旧行号——上下文两侧都进一、删除只进旧侧、新增只进新侧。
 * 相邻 hunk 之间画折叠行（隐藏的未改动行数 = 下一段 oldStart − 上一段旧侧末行 − 1）。不复用 dsh `DiffBlock`：它没有行号列且会重新求差。
 * @module @qiaozhi/orkest-artifact/client/hunk-model
 */
import type { WorkspaceDiffHunk } from '@qiaozhi/orkest-contracts'

export type HunkLineKind = 'add' | 'del' | 'ctx'

/**
 * 一行：`head`（`@@ -a,b +c,d @@`）只有 text；`gap`（折叠行）多 `hidden`；代码行多 `old` / `new`（该侧没有行号时为 undefined）。
 * 平铺成一个接口而不是判别联合：调用方按 `kind` 过滤后直接读行号。
 */
export interface HunkRow {
  readonly kind: 'head' | 'gap' | HunkLineKind
  readonly text: string
  readonly hidden?: number
  readonly old?: number | undefined
  readonly new?: number | undefined
}

const SIGN: Readonly<Record<HunkLineKind, string>> = { add: '+', del: '−', ctx: ' ' }

function kindOf(line: string): HunkLineKind {
  if (line.startsWith('+')) return 'add'
  if (line.startsWith('-')) return 'del'
  return 'ctx'
}

export function hunkRowsOf(hunks: readonly WorkspaceDiffHunk[]): HunkRow[] {
  const rows: HunkRow[] = []
  hunks.forEach((h, i) => {
    const prev = i > 0 ? hunks[i - 1] : undefined
    if (prev !== undefined) {
      const hidden = h.oldStart - (prev.oldStart + prev.oldLines)
      rows.push({ kind: 'gap', hidden, text: `⋯ ${String(hidden)} 行未改动` })
    }
    rows.push({ kind: 'head', text: `@@ -${String(h.oldStart)},${String(h.oldLines)} +${String(h.newStart)},${String(h.newLines)} @@` })
    let o = h.oldStart
    let n = h.newStart
    for (const line of h.lines) {
      const kind = kindOf(line)
      const oldNo = kind === 'add' ? undefined : o
      const newNo = kind === 'del' ? undefined : n
      if (kind !== 'add') o += 1
      if (kind !== 'del') n += 1
      rows.push({ kind, old: oldNo, new: newNo, text: `${SIGN[kind]} ${line.slice(1)}` })
    }
  })
  return rows
}
