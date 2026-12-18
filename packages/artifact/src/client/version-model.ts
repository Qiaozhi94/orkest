/** F056 FR-009。只比较相邻的持久版本，工作区快照差异在变更清单中单独显示。 */
import type { ArtifactView, RevisionContentView } from '../types.ts'

export function groupFiles(files: readonly ArtifactView[]) {
  const groups = new Map<string, ArtifactView[]>()
  for (const file of files) {
    const path = file.path.toLowerCase()
    const group = /\.(?:js|jsx|mjs|cjs|tsx?|py|rb|rs|java|kt|go|cpp|cc|c|h|cs|vue|swift|sh|sql|css|html)$/u.test(path)
      ? '源代码' : /(?:^|\/)(?:test[-_]report|测试报告)(?:[-_.]|$)/u.test(path)
        ? '测试报告' : /\.(?:md|txt|rst|docx?|pdf)$/u.test(path) ? '文档' : '其他文件'
    const rows = groups.get(group) ?? []
    rows.push(file)
    groups.set(group, rows)
  }
  return [...groups]
}

type Change = { kind: 'added' | 'removed' | 'same'; text: string }
type Comparison = { lines: Change[] } | { notice: string }

/** 先去掉相同首尾，再按最长公共子序列对齐多段改动。限制 DOM 行数和矩阵大小。 */
export function compareVersions(base: RevisionContentView, target: RevisionContentView): Comparison {
  if (base.status !== 'ready' || target.status !== 'ready') return { notice: '有版本无法读取，不能比较。' }
  if (base.kind === 'binary' || target.kind === 'binary') return { notice: '二进制文件不支持文本比较。' }
  if (base.truncated || target.truncated) return { notice: '预览已截断，请下载完整版本后比较。' }
  if (base.text === target.text) return { notice: '两个版本的内容相同。' }
  const a = base.text ? base.text.split('\n') : []
  const b = target.text ? target.text.split('\n') : []
  let start = 0
  let endA = a.length
  let endB = b.length
  while (start < endA && start < endB && a[start] === b[start]) start++
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB-- }
  const width = endB - start + 1
  const cells = width * (endA - start + 1)
  if (cells > 1_000_000 || a.length + b.length > 4000) return { notice: '文件行数或变更范围过大，请下载后比较。' }
  const lengths = new Uint16Array(cells)
  const at = (i: number, j: number) => (i - start) * width + j - start
  for (let i = endA - 1; i >= start; i--) {
    for (let j = endB - 1; j >= start; j--) {
      const k = at(i, j)
      lengths[k] = a[i] === b[j] ? 1 + lengths[k + width + 1]! : Math.max(lengths[k + 1]!, lengths[k + width]!)
    }
  }
  const lines: Change[] = a.slice(0, start).map(text => ({ kind: 'same', text }))
  let i = start
  let j = start
  while (i < endA || j < endB) {
    if (i < endA && j < endB && a[i] === b[j]) {
      lines.push({ kind: 'same', text: a[i++]! })
      j++
    } else if (j === endB || (i < endA && lengths[at(i + 1, j)]! >= lengths[at(i, j + 1)]!)) {
      lines.push({ kind: 'removed', text: a[i++]! })
    } else {
      lines.push({ kind: 'added', text: b[j++]! })
    }
  }
  for (const text of a.slice(endA)) lines.push({ kind: 'same', text })
  return { lines }
}
