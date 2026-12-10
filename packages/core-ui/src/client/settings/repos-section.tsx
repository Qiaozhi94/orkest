/**
 * F013 T021（`FR-006`、`UX-004`；design §6「代码仓」）——「代码仓」设置页：按项目分组的只读表；行点击跳到该项目的设置 tab；
 * 空态「还没有项目」+「去项目」。读取有自己的读取中 / 失败态，不阻塞设置弹窗（NFR-004）。
 * @module @qiaozhi/orkest-core-ui/client/settings/repos-section
 */
import { useEffect, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'

import { isRejection } from '../data/api.ts'
import { projectFocus, surfaceState } from '../surface-state.ts'
import { T, muted, stateBox } from '../views/styles.ts'
import type { SectionDeps } from './install-settings.ts'
import { REPOS_COPY, jumpToProject, repoGroupsOf } from './repos-model.ts'
import type { RepoGroup } from './repos-model.ts'

type Loaded = { readonly status: 'loading' } | { readonly status: 'error'; readonly message: string } | { readonly status: 'ready'; readonly groups: readonly RepoGroup[] }

const cell = { padding: '6px 8px', borderBottom: `1px solid ${T.border}`, textAlign: 'left', verticalAlign: 'top' } as const

export function reposSectionOf(deps: SectionDeps): (props: { close?: () => void }) => ReactNode {
  return function ReposSection({ close }): ReactNode {
    const session = useSyncExternalStore(deps.connection.subscribe, deps.connection.get)
    const projects = session?.projects
    const [loaded, setLoaded] = useState<Loaded>({ status: 'loading' })
    useEffect(() => {
      if (projects === undefined) return
      let live = true
      projects.listRepos({}).then(
        out => { if (live) setLoaded(isRejection(out) ? { status: 'error', message: out.message } : { status: 'ready', groups: repoGroupsOf(out) }) },
        (e: unknown) => { if (live) setLoaded({ status: 'error', message: e instanceof Error ? e.message : String(e) }) },
      )
      return () => { live = false }
    }, [projects])
    const jump = (projectId: string | undefined): void => { jumpToProject({ close, focus: projectFocus, surface: surfaceState, selectPanel: deps.selectOrkest }, projectId) }
    if (projects === undefined) return <div data-settings-repos="unavailable" style={stateBox}>{REPOS_COPY.unavailable}</div>
    if (loaded.status === 'loading') return <div data-settings-repos="loading" style={stateBox}>{REPOS_COPY.loading}</div>
    if (loaded.status === 'error') return <div data-settings-repos="error" role="alert" style={{ ...stateBox, color: T.error }}>{loaded.message}</div>
    if (loaded.groups.length === 0) {
      return (
        <div data-settings-repos="empty" style={stateBox}>
          <span>{REPOS_COPY.empty}</span>
          <Button size="sm" variant="outline" data-settings-repos-go="" onClick={() => { jump(undefined) }}>{REPOS_COPY.goProjects}</Button>
        </div>
      )
    }
    return (
      <div data-settings-repos="ready" style={{ display: 'flex', flexDirection: 'column', gap: 16, padding: '0 4px' }}>
        {loaded.groups.map(g => (
          <section key={g.projectId} data-settings-repo-project={g.projectId}>
            <h4 style={{ margin: '0 0 6px', color: T.label, fontSize: 15 }}>{g.title}{g.archived && <small style={{ ...muted, marginLeft: 6 }}>{REPOS_COPY.archived}</small>}</h4>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead><tr style={{ color: T.tertiary }}>{[REPOS_COPY.name, REPOS_COPY.path, REPOS_COPY.purpose, REPOS_COPY.status].map(h => <th key={h} style={{ ...cell, fontWeight: 400 }}>{h}</th>)}</tr></thead>
              <tbody>
                {g.repos.map(r => (
                  <tr key={r.repoId} data-settings-repo={r.repoId} data-settings-repo-missing={r.missing ? 'true' : 'false'} onClick={() => { jump(g.projectId) }} style={{ cursor: 'pointer' }} title="在项目设置里管理">
                    <td style={cell}>{r.name}</td>
                    <td style={{ ...cell, wordBreak: 'break-all', color: T.secondary }}><code>{r.path}</code></td>
                    <td style={cell}>{r.purpose}</td>
                    <td style={{ ...cell, color: r.missing ? T.error : T.secondary }}>{r.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        ))}
        <p style={muted}>{REPOS_COPY.footer}</p>
      </div>
    )
  }
}
