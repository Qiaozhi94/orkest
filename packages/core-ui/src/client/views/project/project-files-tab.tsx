/**
 * F012 T018（`FR-010`、`UX-005`）—— 文件 tab：主目录与各参考仓的目录树（按需展开）+ 只读预览。
 * 只读（Q-001）：写入不经派工，不提供新建。接口的路径校验在服务端（`project-files.ts`），这里只呈现结果。
 * 切根目录、切预览时只认最新一次请求（F012-CODE-005）；预览见 `project-file-preview.tsx`。
 * BUG-20261110003：结构照基线稿 VS-26（`.project-pane.files` = 290px `.file-tree`〔`.tree-toolbar` 全部折叠 + 过滤，`.tree-node` 按深度缩进〕
 * + `.file-main`）。多个代码仓时的根目录切换是 F012 要求、基线没画的部分。
 * F042 T015：工具栏「显示隐藏」（默认不列 node_modules 与 . 开头的目录，.git 始终不列）。
 * F042 T013：树行的改动标记（文件 A / M / D / U、祖先目录打点，`data-tree-change`）与预览的行级着色；页头刷新时重读目录与 git 信息。
 * F042-CODE-002：页头刷新时已打开的预览也经 `previewRound` 重读正文；重读期间预览标 `stale`、不取 diff，正文到了再按新正文取 diff
 * （否则新 diff 画在旧正文上）。
 * @module @qiaozhi/orkest-core-ui/client/views/project/project-files-tab
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'

import type { ProjectDirEntry, ProjectFileDiffView, ProjectGitStatus, ProjectView, RepoRef } from '@qiaozhi/orkest-core-service/types'

import { isRejection } from '../../data/api.ts'
import type { ProjectsApi } from '../../data/api.ts'
import { WorkbenchIcon } from '../workbench-icon.tsx'
import { FilePreview } from './project-file-preview.tsx'
import type { Preview } from './project-file-preview.tsx'
import { TREE_MARK_TITLE, treeMarksOf } from './project-git-model.ts'
import type { TreeMark } from './project-git-model.ts'
import { createLatest, PROJECT_COPY, treeRowsOf } from './project-model.ts'
import type { LoadedDir, TreeRow } from './project-model.ts'

type DirState = LoadedDir | { readonly error: string } | 'loading'

const depthStyle = (depth: number): CSSProperties => ({ ['--tn-depth' as string]: depth })
const MARK_CLASS: Readonly<Record<TreeMark, string>> = { A: 'a', M: 'm', D: 'd', U: 'u', dot: 'dot' }

/** 基线 `.tt-icon[data-tree-collapse-all]` 的线框图标。 */
const CollapseAllIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4v6H3" /><path d="M15 20v-6h6" /><path d="M3 21l6-6" /><path d="M21 3l-6 6" /></svg>
)

/** 基线 `.tt-icon[data-tree-show-hidden]` 的眼睛图标（F042 FR-008）。 */
const ShowHiddenIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></svg>
)

export function ProjectFilesTab({ project, projects, refresh }: { project: ProjectView; projects: ProjectsApi; refresh: number }) {
  const roots = useMemo<readonly RepoRef[]>(() => [...(project.primary === undefined ? [] : [project.primary]), ...project.references], [project.primary, project.references])
  const [repoId, setRepoId] = useState<string | undefined>(roots[0]?.repo_id)
  const active = roots.find(r => r.repo_id === repoId) ?? roots[0]
  const [dirs, setDirs] = useState<ReadonlyMap<string, DirState>>(new Map())
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  const [filter, setFilter] = useState('')
  const [showHidden, setShowHidden] = useState(false)
  const [preview, setPreview] = useState<Preview>({ status: 'idle' })
  const [git, setGit] = useState<ProjectGitStatus | undefined>()
  const [diff, setDiff] = useState<ProjectFileDiffView | undefined>()
  const activeId = active?.repo_id
  const rootRound = useRef(createLatest())
  const previewRound = useRef(createLatest())
  const expandedRef = useRef(expanded)
  expandedRef.current = expanded

  const load = useCallback(async (path: string): Promise<void> => {
    if (activeId === undefined) return
    const live = rootRound.current.current()
    setDirs(prev => (prev.has(path) && prev.get(path) !== 'loading' ? prev : new Map(prev).set(path, 'loading')))
    let next: DirState
    try {
      const out = await projects.listDir({ projectId: project.project_id, repoId: activeId, path })
      next = isRejection(out) ? { error: out.message } : { entries: out.entries, truncated: out.truncated }
    } catch (error) {
      next = { error: error instanceof Error ? error.message : String(error) }
    }
    if (live()) setDirs(prev => new Map(prev).set(path, next)) // 切过根目录：旧根的结果不写进新根
  }, [project.project_id, activeId, projects])

  /** git 信息：不是仓库、没有 git、超时都不标记（左栏副行写原因），不阻塞目录树。 */
  const loadGit = useCallback((signal: AbortSignal): void => {
    if (activeId === undefined) return
    projects.gitStatus({ projectId: project.project_id, repoId: activeId }, signal).then(r => {
      if (!signal.aborted) setGit(isRejection(r) ? undefined : r)
    }, () => { if (!signal.aborted) setGit(undefined) })
  }, [project.project_id, activeId, projects])

  useEffect(() => {
    rootRound.current.next(); previewRound.current.next()
    setDirs(new Map()); setExpanded(new Set()); setPreview({ status: 'idle' }); setGit(undefined); setDiff(undefined)
    void load('')
  }, [load])
  // 打开、切根、页头刷新时重读 git（不轮询，FR-006）；刷新时已展开的目录也重读。
  const firstRefresh = useRef(refresh)
  useEffect(() => {
    const ctl = new AbortController()
    loadGit(ctl.signal)
    if (refresh !== firstRefresh.current) { firstRefresh.current = refresh; void load(''); for (const p of expandedRef.current) void load(p) }
    return () => { ctl.abort() }
  }, [loadGit, refresh])

  const marks = useMemo(() => treeMarksOf(git?.changed ?? []), [git])
  const toggle = (entry: ProjectDirEntry): void => {
    const opening = !expanded.has(entry.path)
    setExpanded(prev => { const next = new Set(prev); if (opening) next.add(entry.path); else next.delete(entry.path); return next })
    if (opening && !dirs.has(entry.path)) void load(entry.path)
  }
  /** 读一个文件进预览；`keep` 为真（刷新重读）时不闪「读取中」，先把当前预览标成 stale。之后又点了别的文件或切了根：丢弃结果。 */
  const readPreview = useCallback(async (path: string, keep: boolean): Promise<void> => {
    if (activeId === undefined) return
    const live = previewRound.current.next()
    setPreview(prev => (keep ? (prev.status === 'ready' && prev.file.path === path ? { ...prev, stale: true } : prev) : { status: 'loading', path }))
    let next: Preview
    try {
      const out = await projects.readFile({ projectId: project.project_id, repoId: activeId, path })
      next = isRejection(out) ? { status: 'error', path, message: out.message } : { status: 'ready', file: out }
    } catch (error) {
      next = { status: 'error', path, message: error instanceof Error ? error.message : String(error) }
    }
    if (live()) setPreview(next)
  }, [project.project_id, activeId, projects])
  const open = (entry: ProjectDirEntry): Promise<void> => readPreview(entry.path, false)
  const readyPath = preview.status === 'ready' ? preview.file.path : undefined
  const readyPathRef = useRef(readyPath)
  readyPathRef.current = readyPath
  // 页头刷新：已打开的预览重读正文（目录与 git 在上面的 effect 里重读）。
  const firstPreviewRefresh = useRef(refresh)
  useEffect(() => {
    if (refresh === firstPreviewRefresh.current) return
    firstPreviewRefresh.current = refresh
    const path = readyPathRef.current
    if (path !== undefined) void readPreview(path, true)
  }, [refresh, readPreview])
  // 预览的行级着色与预览头的改动摘要：只在 git 说这个文件有改动（或改动清单不全）时取 diff；git 信息晚到、刷新后都重取。
  // Markdown 渲染视图不着色，但预览头同样写「Markdown · 未提交：+N ~N −N」（FR-010 返修 6a），所以也取。
  // diff 跟随这一次读到的正文（`diffFile` 是读取结果本身）：刷新重读期间（stale）先清掉，正文到了再取。
  const diffFile = preview.status === 'ready' && preview.stale !== true ? preview.file : undefined
  const previewPath = diffFile?.path
  const changed = previewPath !== undefined && git !== undefined && (marks.has(previewPath) || git.truncated)
  useEffect(() => {
    setDiff(undefined)
    if (!changed || previewPath === undefined || activeId === undefined) return
    const ctl = new AbortController()
    projects.fileDiff({ projectId: project.project_id, repoId: activeId, path: previewPath }, ctl.signal).then(r => {
      if (!ctl.signal.aborted) setDiff(isRejection(r) ? undefined : r)
    }, () => { /* 着色只是辅助：读不到就不着色 */ })
    return () => { ctl.abort() }
  }, [changed, previewPath, diffFile, git, activeId, project.project_id, projects])
  const rows = treeRowsOf({ dirs, expanded, filter, showHidden })
  const selectedPath = preview.status === 'idle' ? undefined : preview.status === 'ready' ? preview.file.path : preview.path

  const renderRow = (row: TreeRow) => {
    if (row.type === 'status') {
      return <div key={`status:${row.path}`} className={row.tone === 'error' ? 'tree-status error' : 'tree-status'} data-tree-status={row.tone} style={depthStyle(row.depth)}>{row.text}</div>
    }
    const { entry } = row
    const isDir = entry.kind === 'directory'
    const mark = marks.get(entry.path)
    const cls = ['tree-node', isDir ? 'dir' : 'file', isDir && row.expanded ? 'open' : '', !isDir && entry.path === selectedPath ? 'selected' : ''].filter(Boolean).join(' ')
    return (
      <button key={entry.path} type="button" className={cls} style={depthStyle(row.depth)} data-tree-node={entry.kind} data-tree-path={entry.path} data-tree-link={entry.link} disabled={!row.openable} title={row.hint}
        onClick={() => { if (isDir) toggle(entry); else void open(entry) }}>
        <span className="tn-twisty">{isDir ? (row.expanded ? '▾' : '▸') : ''}</span>
        <span className="tn-icon" aria-hidden="true"><WorkbenchIcon name={isDir ? 'folder' : 'file'} size={16} /></span>
        <span className="tn-name">{entry.name}{entry.kind === 'symlink' ? ' ↗' : ''}</span>
        {mark !== undefined && <span className={`tn-badge ${MARK_CLASS[mark]}`} data-tree-change={mark} data-tree-mark={mark} title={TREE_MARK_TITLE[mark]}>{mark === 'dot' ? '' : mark}</span>}
      </button>
    )
  }

  return (
    <div className="project-pane files" data-project-files="">
      <aside className="file-tree">
        {roots.length > 1 && (
          <div className="tree-roots" data-tree-roots="">
            {roots.map(r => (
              <button key={r.repo_id} type="button" data-tree-root={r.repo_id} aria-pressed={r.repo_id === activeId} onClick={() => { setRepoId(r.repo_id) }}>
                {r.display_name}{r.role === 'reference' ? `（${PROJECT_COPY.roleRef}）` : ''}
              </button>
            ))}
          </div>
        )}
        <div className="tree-toolbar">
          <button className="tt-icon" type="button" data-tree-collapse-all="" aria-label={PROJECT_COPY.collapseAll} title={PROJECT_COPY.collapseAll} onClick={() => { setExpanded(new Set()) }}><CollapseAllIcon /></button>
          <label className="tr-search"><span aria-hidden="true">⌕</span><input type="search" data-tree-filter="" aria-label={PROJECT_COPY.filter} placeholder={PROJECT_COPY.filter} value={filter} onChange={e => { setFilter(e.target.value) }} /></label>
          <button className="tt-icon" type="button" data-tree-show-hidden="" aria-pressed={showHidden} aria-label={PROJECT_COPY.showHidden} title={PROJECT_COPY.showHidden} onClick={() => { setShowHidden(v => !v) }}><ShowHiddenIcon /></button>
        </div>
        <div className="tree" data-tree="">{rows.map(renderRow)}</div>
      </aside>
      <div className="file-main" data-file-preview={preview.status}>
        <FilePreview preview={preview} diff={diff} />
      </div>
    </div>
  )
}
