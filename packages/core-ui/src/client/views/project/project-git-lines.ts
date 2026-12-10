/**
 * F042 T013（`FR-006`）—— 左栏 git 副行的读取：逐个请求、同时最多 2 个；打开项目面、列表变化（写入、窗口重新可见）、点页头刷新时重读，不轮询。
 * 重读期间保留上一次的结果（不闪）；不是仓库、没有 git、读失败的项目不显示副行。
 * @module @qiaozhi/orkest-core-ui/client/views/project/project-git-lines
 */
import { useEffect, useState } from 'react'

import type { ProjectView } from '@qiaozhi/orkest-core-service/types'

import type { ProjectsApi } from '../../data/api.ts'
import { gitLineOf, runLimited } from './project-git-model.ts'
import type { GitLine } from './project-git-model.ts'

export const GIT_READ_CONCURRENCY = 2

export function useGitLines(projects: ProjectsApi | undefined, rows: readonly ProjectView[], reload: string): ReadonlyMap<string, GitLine | undefined> {
  const [lines, setLines] = useState<ReadonlyMap<string, GitLine | undefined>>(new Map())
  const targets = rows.flatMap(p => (p.primary === undefined ? [] : [[p.project_id, p.primary.repo_id] as const]))
  const key = `${targets.map(t => t.join(':')).join(',')}|${reload}`
  useEffect(() => {
    if (projects === undefined) return
    const ctl = new AbortController()
    void runLimited(targets.map(([projectId, repoId]) => async () => {
      if (ctl.signal.aborted) return
      const out = await projects.gitStatus({ projectId, repoId }, ctl.signal).catch(() => undefined)
      if (!ctl.signal.aborted) setLines(prev => new Map(prev).set(projectId, gitLineOf(out)))
    }), GIT_READ_CONCURRENCY)
    return () => { ctl.abort() }
  }, [projects, key])
  return lines
}
