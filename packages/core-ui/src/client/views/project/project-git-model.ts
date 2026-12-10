/**
 * F042 T013（`FR-006`、`AC-006`）—— 项目面只读 git 信息的纯模型：左栏副行、文件树改动标记、预览行级着色与删除标记、限并发的逐个读取。
 * 文案不写内部术语（BUG-20261017008）。不是仓库、没有 git 时什么都不显示，不报错；超时写「git 读取超时」。
 * @module @qiaozhi/orkest-core-ui/client/views/project/project-git-model
 */
import type { ProjectFileDiffView, ProjectGitChangeKind, ProjectGitStatus } from '@qiaozhi/orkest-core-service/types'

import { isRejection } from '../../data/api.ts'
import type { OrRejection } from '../../data/api.ts'

export const GIT_COPY = {
  unborn: '尚无提交',
  timeout: 'git 读取超时',
  detached: '分离的 HEAD',
  above: '（仓库在上级目录）',
  changes: (n: number) => (n === 0 ? '没有改动' : `${String(n)} 个改动`),
  dirMark: '里面有改动',
  refresh: '刷新',
  refreshTitle: '刷新：重读文件与 git 信息',
  /** 修改行悬停（基线 VS-26「修改前：…」）。 */
  modBefore: (before: string) => `修改前：${before}`,
} as const

/** 左栏副行；`undefined` = 不显示（不是仓库、没有 git、读失败）。`kind` 写在 `data-project-git` 上（基线 VS-26 同名取值）。 */
export interface GitLine { readonly kind: 'ok' | 'above' | 'unborn' | 'timeout'; readonly text: string }

export function gitLineOf(result: OrRejection<ProjectGitStatus> | undefined): GitLine | undefined {
  if (result === undefined) return undefined
  if (isRejection(result)) return result.code === 'timeout' ? { kind: 'timeout', text: GIT_COPY.timeout } : undefined
  const above = result.repoRootAbove ? GIT_COPY.above : ''
  if (result.unborn) return { kind: 'unborn', text: `${GIT_COPY.unborn}${above}` }
  return { kind: result.repoRootAbove ? 'above' : 'ok', text: `${result.branch ?? GIT_COPY.detached} · ${GIT_COPY.changes(result.count)}${above}` }
}

/** 树行的改动标记：文件 A / M / D / U，有改动后代的目录 `dot`。 */
export type TreeMark = 'A' | 'M' | 'D' | 'U' | 'dot'
const MARK: Readonly<Record<ProjectGitChangeKind, TreeMark>> = { added: 'A', modified: 'M', deleted: 'D', untracked: 'U' }
export const TREE_MARK_TITLE: Readonly<Record<TreeMark, string>> = { A: '新增', M: '已修改', D: '已删除', U: '未跟踪', dot: GIT_COPY.dirMark }

/** 改动清单 → 路径到标记（树按磁盘列：已删除的文件不出现在树里，只让祖先目录打点）。 */
export function treeMarksOf(changed: ProjectGitStatus['changed']): ReadonlyMap<string, TreeMark> {
  const marks = new Map<string, TreeMark>()
  for (const c of changed) {
    marks.set(c.path, MARK[c.kind])
    const parts = c.path.split('/')
    for (let i = 1; i < parts.length; i++) {
      const dir = parts.slice(0, i).join('/')
      if (!marks.has(dir)) marks.set(dir, 'dot')
    }
  }
  return marks
}

/** 源码视图的一行，或行间的删除标记。 */
export type CodeRow =
  | { readonly type: 'line'; readonly n: number; readonly text: string; readonly diff?: 'add' | 'mod'; readonly before?: string }
  | { readonly type: 'deleted'; readonly afterLine: number; readonly text: string; readonly count: number }

/**
 * 按行编号（末尾换行不多出空行），并按 diff 着色、在被删处插入删除标记（`afterLine = 0` 在文件开头）。
 * 修改行带被替换的旧行原文 `before`（预览悬停「修改前：…」，基线 VS-26 `.cl.mod[title]`）。
 */
export function codeRowsOf(content: string, diff?: ProjectFileDiffView): readonly CodeRow[] {
  const lines = content.split('\n')
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
  const kinds = new Map(diff?.lines.map(l => [l.line, l] as const) ?? [])
  const dels = new Map<number, string[]>()
  for (const d of diff?.deletions ?? []) dels.set(d.afterLine, [...(dels.get(d.afterLine) ?? []), d.text])
  const rows: CodeRow[] = []
  const pushDel = (after: number): void => {
    const texts = dels.get(after)
    if (texts === undefined) return
    const text = texts.join('\n').replace(/\n$/u, '')
    rows.push({ type: 'deleted', afterLine: after, text, count: text.split('\n').length })
  }
  pushDel(0)
  lines.forEach((text, i) => {
    const change = kinds.get(i + 1)
    if (change === undefined) rows.push({ type: 'line', n: i + 1, text })
    else rows.push(change.kind === 'mod' ? { type: 'line', n: i + 1, text, diff: 'mod', before: change.before } : { type: 'line', n: i + 1, text, diff: 'add' })
    pushDel(i + 1)
  })
  // 删除点在文件末尾之后（如删掉了最后几行）：标在最后
  for (const after of [...dels.keys()].filter(a => a > lines.length).sort((a, b) => a - b)) pushDel(after)
  return rows
}

/** 预览头的改动摘要（基线「未提交：+4 ~1 −1」）；没有改动为 undefined。 */
export function diffSummaryOf(diff: ProjectFileDiffView | undefined): string | undefined {
  if (diff === undefined) return undefined
  const add = diff.lines.filter(l => l.kind === 'add').length
  const mod = diff.lines.filter(l => l.kind === 'mod').length
  const del = diff.deletions.reduce((n, d) => n + d.text.replace(/\n$/u, '').split('\n').length, 0)
  if (add + mod + del === 0) return undefined
  return `未提交：+${String(add)} ~${String(mod)} −${String(del)}`
}

/** 逐个跑，同时最多 `limit` 个（左栏多个项目的 git 读取：FR-006「同时最多 2 个」）。 */
export async function runLimited(jobs: readonly (() => Promise<void>)[], limit: number): Promise<void> {
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < jobs.length) {
      const job = jobs[next++]!
      try { await job() } catch { /* 单个失败不影响其它 */ }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, jobs.length) }, worker))
}
