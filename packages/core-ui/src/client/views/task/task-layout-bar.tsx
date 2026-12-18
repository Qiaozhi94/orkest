/**
 * F056 T017 / T020（`FR-001`, `FR-004`, `AC-004`, `AC-005`）—— 任务详情顶部控制条：
 * 返回来源入口（`[data-detail-back]`）、跨范围临时访问横幅（`[data-temp-visit-banner]`）、
 * 以及标准 / 检视 / 专注三模式切换与专注退出按钮。
 * @module @qiaozhi/orkest-core-ui/client/views/task/task-layout-bar
 */
import type { ReactNode } from 'react'

import type { TempVisit } from '../../navigation-state.ts'
import type { LayoutMode, LayoutPref } from '../layout-mode.ts'
import { WorkbenchIcon } from '../workbench-icon.tsx'
import { T } from '../styles.ts'

export interface TaskLayoutBarProps {
  readonly children: ReactNode
  readonly menu: ReactNode
  readonly canBack: boolean
  readonly onBack: () => void
  readonly tempVisit?: TempVisit
  readonly pref: LayoutPref
  readonly onMode: (mode: LayoutMode) => void
  readonly onExitFocus: () => void
  readonly listAsDrawer: boolean
  readonly onOpenListDrawer: () => void
  readonly sideAsDrawer?: boolean
  readonly sideDrawerOpen?: boolean
  readonly onOpenSideDrawer?: () => void
}

export function TaskLayoutBar({
  children, menu, canBack, onBack, tempVisit, pref, onMode, onExitFocus, listAsDrawer, onOpenListDrawer, sideAsDrawer, sideDrawerOpen, onOpenSideDrawer,
}: TaskLayoutBarProps): ReactNode {
  const inspecting = pref.mode === 'inspect'
  const focus = pref.mode === 'focus'
  const drawer = sideAsDrawer && onOpenSideDrawer
  const inspect = drawer || (() => { onMode(inspecting ? 'standard' : 'inspect') })
  const icon = 'dsh-btn dsh-btn--ghost dsh-btn--icon-sm'
  return <>
    {tempVisit !== undefined && <div data-temp-visit-banner="" style={{ fontSize: 12, padding: '2px 8px', background: T.warnBg, color: T.warnLabel }}>
      临时查看：{tempVisit.projectTitle}（不改变当前项目范围）
    </div>}
    <div className="line wrap" data-layout-bar="" data-layout-pinned={String(pref.pinned)}>
      {listAsDrawer && !focus && <button type="button" className={icon} data-list-drawer-open="" aria-label="展开任务列表" onClick={onOpenListDrawer}><WorkbenchIcon name="list" /></button>}
      {canBack && <button type="button" className={icon} data-detail-back="" aria-label="返回来源" onClick={onBack}><WorkbenchIcon name="back" /></button>}
      {children}
      <div className="line end actions">
        <button type="button" className="dsh-btn dsh-btn--ghost dsh-btn--sm" data-layout-mode={inspecting ? 'standard' : 'inspect'}
          data-side-drawer-open={drawer ? '' : undefined} aria-pressed={drawer ? sideDrawerOpen : inspecting}
          title={inspecting && !drawer ? '返回标准布局' : '成员与过程'} onClick={inspect}>
          <WorkbenchIcon name="panel" />成员与过程
        </button>
        <button type="button" className={icon} data-layout-mode={focus ? undefined : 'focus'} data-layout-focus-exit={focus ? '' : undefined}
          aria-label={focus ? '退出专注' : '专注'} title={focus ? '退出专注' : '专注'} onClick={focus ? onExitFocus : () => { onMode('focus') }}>
          <WorkbenchIcon name={focus ? 'collapse' : 'expand'} />
        </button>
        {menu}
      </div>
    </div>
  </>
}
