/**
 * F056 T017 / T018（`FR-002`, `AC-001`, `AC-002`）—— 跨页统一项目范围选择器（全部项目 / 具体项目 / 未归属）。
 * 使用宿主 `Button` + `Menu`（禁止原生 `<select>`），并与 `navigationState` 同步；当选中项目已归档或消失时自动提示并退回全部。
 * @module @qiaozhi/orkest-core-ui/client/views/project-scope-bar
 */
import { useEffect, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { WorkbenchIcon } from './workbench-icon.tsx'
import { Button, IconFolderOpenOutlineRegular, Menu } from '@deepseek-ai/dsh-client-ui-primitives'
import type { MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ProjectView } from '@qiaozhi/orkest-core-service/types'

import { isRejection } from '../data/api.ts'
import type { ProjectsApi } from '../data/api.ts'
import { navigationState } from '../navigation-state.ts'
import { useProjectRevision } from './project/project-refresh.ts'
import { T } from './styles.ts'

/** 订阅当前活跃项目列表（用于范围选择与失效核对）。 */
export function useActiveProjects(projects: ProjectsApi | undefined): { readonly loaded: boolean; readonly list: readonly ProjectView[] } {
  const [state, setState] = useState<{ readonly loaded: boolean; readonly list: readonly ProjectView[] }>({ loaded: false, list: [] })
  const revision = useProjectRevision()

  useEffect(() => {
    if (projects === undefined) { setState({ loaded: true, list: [] }); return undefined }
    let live = true
    const load = async (): Promise<void> => {
      try {
        const res = await projects.list({})
        if (!live) return
        if (!isRejection(res)) {
          const active = res.filter(p => p.state === 'active')
          setState({ loaded: true, list: active })
          navigationState.reconcileActiveProjects(new Set(active.map(p => p.project_id)))
        }
      } catch {
        if (live) setState(prev => ({ ...prev, loaded: true }))
      }
    }
    void load()
    const timer = setInterval(() => { void load() }, 2000)
    return () => { live = false; clearInterval(timer) }
  }, [projects, revision])

  return state
}

export function ProjectScopeBar({ projects, listing }: { readonly listing?: boolean; readonly projects: ProjectsApi | undefined }): ReactNode {
  const nav = useSyncExternalStore(navigationState.subscribe, navigationState.get)
  const { list } = useActiveProjects(projects)
  const [open, setOpen] = useState(false)

  const currentLabel = nav.scope === 'all'
    ? '全部项目'
    : nav.scope === 'unowned'
      ? '未归属'
      : list.find(p => p.project_id === nav.scope)?.title ?? '指定项目'

  const items: MenuEntry[] = [
    { id: 'all', label: <span data-project-scope-option="all">全部项目{nav.scope === 'all' ? ' ✓' : ''}</span> },
    { id: 'unowned', label: <span data-project-scope-option="unowned">未归属{nav.scope === 'unowned' ? ' ✓' : ''}</span> },
    ...list.map(p => ({
      id: p.project_id,
      label: <span data-project-scope-option={p.project_id}>{p.title}{nav.scope === p.project_id ? ' ✓' : ''}</span>,
    })),
  ]

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0, flex: '1 1 auto', alignItems: 'flex-start' }}>
      <Menu
        open={open}
        portal
        align="start"
        onClose={() => { setOpen(false) }}
        onSelect={id => { navigationState.setScope(id); setOpen(false) }}
        items={items}
        anchor={listing ? (
          <button type="button" className="dsh-btn dsh-btn--outline dsh-btn--sm" data-project-scope=""
            data-project-scope-value={nav.scope} aria-label={`项目范围：${currentLabel}`} aria-expanded={open}
            onClick={() => { setOpen(o => !o) }}>
            <WorkbenchIcon name="folder" /><span>{currentLabel}</span><WorkbenchIcon name="down" />
          </button>
        ) : (
          <Button
            size="sm"
            variant="ghost"
            data-project-scope=""
            data-project-scope-value={nav.scope}
            aria-label={`项目范围：${currentLabel}`}
            aria-expanded={open}
            onClick={() => { setOpen(o => !o) }}
            style={{ maxWidth: '100%', gap: 6, padding: '0 10px', height: 26, color: T.secondary, border: `1px solid ${T.border3}`, borderRadius: 5 }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              <IconFolderOpenOutlineRegular size={14} />
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{currentLabel}</span>
            </span>
            <span aria-hidden="true">▾</span>
          </Button>
        )}
      />
      {nav.scopeInvalidNotice !== undefined && (
        <div role="alert" data-scope-invalid-notice="" style={{ fontSize: 12, color: T.warnLabel, background: T.warnBg, padding: '4px 8px', borderRadius: 6, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
          <span>{nav.scopeInvalidNotice}</span>
          <button type="button" aria-label="关闭范围提示" onClick={() => { navigationState.dismissInvalidNotice() }} style={{ border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer' }}>×</button>
        </div>
      )}
    </div>
  )
}
