/**
 * Orkest 竖栏（`sidebar` single slot 的占用者）—— F033 T023 按基线 `VS-05` 重写（`FR-007`、`UX-002`，D-005）。
 *
 * - 九项固定区：工作台 / 任务 / 会话 / 项目 ┆ 自动化 / 记忆 / 能力 ┆ 运行时 / 统计；两类置灰文案见 `rail-model.ts`，点击只提示不跳转。
 * - 插件区：`main` 的 keyed 面板 ∪ `sidebar.panellist` 图标条目，排除 Orkest 自己的工作面；有图标条目的逐面板
 *   `renderSlot(…, { only })`，没有的渲染带名字的兜底按钮——不对它调 renderSlot，免得落成空 div（静默失效 #3）。
 * - 底部：`sidebar.footer.action`、`sidebar.settings`（竖栏形态，打开 dsh 原设置，Q-003）、`sidebar.toggle.badge`。
 * - `sidebar.workspaces` 只声明不渲染（见 `install.ts` 的 `SIDEBAR_CHILDREN`）：dsh 工作区浏览器不进竖栏（ADR-0007）。
 * - 竖栏恒为 dsh 收起轨道（56px）：看到展开态时收起一次（`createCollapseGuard`），竖栏内不提供展开切换；
 *   窄屏抽屉（< 768px，dsh 0.2.2）除外：收起即不可见，由 `shell.leading` 的打开按钮展开，选中条目后 dsh 自己收回抽屉。
 * 内联样式，只用 `--dsw-*` token（视觉以 dsh 为准，ADR-0007）。
 * @module @qiaozhi/orkest-core-ui/client/rail
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import type { SnapshotSelectorHook } from '@deepseek-ai/dsh-client-store'
import type { PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
// Type-only：上游 ui-sidebar 的内层座位契约（本竖栏重声明并渲染它们），构建时擦除，运行时不依赖 ui-sidebar。
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { UsePanelInfo } from '@deepseek-ai/dsh-client-ui-layout/client'

import { ORKEST_PANEL_KEY } from './panel-key.ts'
import { WorkbenchIcon } from './views/workbench-icon.tsx'
import { navigationState } from './navigation-state.ts'
import { collapsedColumnHiddenOf, createCollapseGuard, createInitialPanelGuard, RAIL_ITEMS, railActive, railTarget, railWidthOf, RAIL_TRACK_WIDTH } from './rail-model.ts'
import { surfaceState } from './surface-state.ts'
import { RAIL_STYLE_CSS } from './rail-style.ts'
import type { InitialPanelGuard, PluginPanel, RailItem } from './rail-model.ts'

/** 竖栏注册的 `inject` 工厂给出的面（`hooks.panels` 由框架绑定成 `usePanels`）。 */
export interface RailInjected {
  /** 激活一个 main 面板；`null` 回到 dsh 会话。 */
  selectPanel: (key: string | null) => void
  /** 切换侧栏列（只用于把展开态收回竖栏）。 */
  toggleSidebar: () => void
  usePanels: SnapshotSelectorHook<readonly PluginPanel[]>
}

export type RailProps =
  & PropsRuntime<'sidebar'>
  & PropsRenderSlots<'sidebar.settings' | 'sidebar.workspaces' | 'sidebar.panellist' | 'sidebar.footer.action' | 'sidebar.toggle.badge'>
  & RailInjected
  & { usePanelInfo: UsePanelInfo }
  /** F046 T003：插件级的启动期回选守卫（程序化导航也要能解除它）；缺省时竖栏自建一个。 */
  & { initialGuard?: InitialPanelGuard }

const RAIL_WIDTH = RAIL_TRACK_WIDTH
const label = 'var(--dsw-alias-label-primary, #e6e6e6)'

/** 版式；颜色、底色与悬停在 `RAIL_STYLE_CSS`（BUG-20261025003：照基线 VS-05，内联样式会压过样式表，这里不写颜色与光标）。 */
const buttonStyle: Readonly<Record<string, string | number>> = {
  position: 'relative', display: 'grid', justifyItems: 'center', gap: 3, width: '100%', padding: '7px 2px 6px', flexShrink: 0,
  border: '1px solid transparent', borderRadius: 8, font: 'inherit',
}

const ICONS = {
  home: 'home', task: 'task', session: 'chat', project: 'folder',
  automation: 'zap', memory: 'book', library: 'box', runtime: 'server', stats: 'stat',
} as const

function FixedItem({ item, active, onOpen, onHint }: { item: RailItem; active: boolean; onOpen: () => void; onHint: (text: string) => void }) {
  const off = item.kind === 'future_version'
  return (
    <button
      type="button" data-rail-item={item.key} data-rail-off={off ? item.kind : undefined} aria-disabled={off ? 'true' : undefined}
      aria-current={active ? 'page' : undefined} aria-label={item.label} title={item.title} style={buttonStyle}
      onClick={() => { if (off) onHint(item.title); else onOpen() }}
    >
      <WorkbenchIcon name={ICONS[item.key]} size={17} />
      <small>{item.label}</small>
    </button>
  )
}

function PluginRow({ panel, usePanelInfo, selectPanel, renderSlot }: { panel: PluginPanel; usePanelInfo: UsePanelInfo; selectPanel: (key: string) => void; renderSlot: RailProps['renderSlot'] }) {
  const active = usePanelInfo(info => info.activePanelId === panel.id)
  return (
    <button type="button" data-rail-plugin={panel.id} data-rail-plugin-icon={panel.hasIcon ? 'slot' : 'fallback'} aria-label={panel.label} title={panel.label}
      aria-current={active ? 'page' : undefined} style={buttonStyle} onClick={() => { selectPanel(panel.id) }}>
      {panel.hasIcon
        ? renderSlot('sidebar.panellist', { size: 18, active }, { only: panel.id })
        : <span style={{ fontSize: 11, maxWidth: RAIL_WIDTH - 8, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{panel.label}</span>}
    </button>
  )
}

/**
 * 渲染 Orkest 竖栏。
 * @param props - 组合后的 sidebar props（owner 状态 + 子座位 + 注入面）。
 */
export function Rail({ collapsed, drawer, selectPanel: selectRaw, toggleSidebar, renderSlot, usePanels, usePanelInfo, initialGuard }: RailProps) {
  const guard = useRef(createCollapseGuard())
  // F052：收起态整列隐藏时不收起——抽屉（< 768px）、macOS 桌面端、Windows 自绘标题栏（F052-CODE-010，照上游 AppFrame 的 collapsedWidth）；
  // 竖栏由 `shell.leading` 的打开按钮打开（`rail-opener.tsx`），收回去就只闪一下。
  const hiddenWhenCollapsed = collapsedColumnHiddenOf(drawer === true, globalThis.document?.documentElement)
  useEffect(() => { if (guard.current.observe(collapsed, hiddenWhenCollapsed)) toggleSidebar() }, [collapsed, hiddenWhenCollapsed, toggleSidebar])
  const activePanel = usePanelInfo(info => info.activePanelId)
  // BUG-20261007004：加载初期 dsh 恢复会话会把主区顶回会话页；不是用户经竖栏选的，就切回工作面
  const initial = useRef(initialGuard ?? createInitialPanelGuard())
  useEffect(() => { if (initial.current.observe(activePanel)) selectRaw(ORKEST_PANEL_KEY) }, [activePanel, selectRaw])
  const selectPanel = (key: string | null): void => { initial.current.userSelected(); selectRaw(key) }
  const panels = usePanels(snapshot => snapshot)
  const [hint, setHint] = useState<string | undefined>()
  useEffect(() => {
    if (hint === undefined) return undefined
    const timer = setTimeout(() => { setHint(undefined) }, 2500)
    return () => { clearTimeout(timer) }
  }, [hint])
  const surface = useSyncExternalStore(surfaceState.subscribe, surfaceState.get)
  // F011 FR-001：任务 / 会话都进 Orkest 工作台面板，分别切任务面 / 会话面。
  const open = (item: RailItem): void => {
    const target = railTarget(item)
    if (target === undefined) return
    navigationState.switchPrimarySurface(target.surface)
    surfaceState.set(target.surface)
    selectPanel(target.panel)
  }
  const activeOf = (item: RailItem): boolean => railActive(item, activePanel, surface)
  const item = (i: RailItem) => <FixedItem key={i.key} item={i} active={activeOf(i)} onOpen={() => { open(i) }} onHint={setHint} />
  const primaryItems = RAIL_ITEMS.filter(i => i.group === 'primary')
  const plannedItems = RAIL_ITEMS.filter(i => i.group === 'planned')
  const systemItems = RAIL_ITEMS.filter(i => i.group === 'system')
  return (
    <nav
      data-orkest-rail="" aria-label="Orkest 主切换"
      style={{
        position: 'relative', display: 'flex', flexDirection: 'column', gap: 2, boxSizing: 'border-box', width: railWidthOf(hiddenWhenCollapsed), height: '100%', padding: '8px 0', borderRight: '1px solid var(--dsw-alias-border-l2)',
        background: 'var(--dsw-specific-sidebar-fill, #16181d)', color: label,
      }}
    >
      <style>{RAIL_STYLE_CSS}</style>
      <div data-rail-main="" style={{ display: 'flex', flexDirection: 'column', flex: '1 1 0', minHeight: 0, gap: 2, paddingInline: 5, overflowY: 'auto', scrollbarWidth: 'none' }}>
        <div data-rail-group="primary" style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>{primaryItems.map(item)}</div>
        <span className="rail-gap" />
        <div data-rail-group="planned" style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>{plannedItems.map(item)}</div>
        <span className="rail-gap" data-rail-gap="" />
        <div data-rail-group="system" style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>{systemItems.map(item)}</div>
        {panels.length > 0 && (
          <div data-rail-plugins="" aria-label="插件入口" style={{ display: 'flex', flexDirection: 'column', gap: 2, flex: '0 1 auto', minHeight: 48, paddingTop: 6, overflowY: 'auto', borderTop: '1px solid var(--dsw-alias-border-l1, #2a2d34)' }}>
            {panels.map(p => <PluginRow key={p.id} panel={p} usePanelInfo={usePanelInfo} selectPanel={selectPanel} renderSlot={renderSlot} />)}
          </div>
        )}
      </div>
      <div data-rail-foot="" style={{ display: 'flex', flexDirection: 'column', alignItems: 'stretch', gap: 2, flexShrink: 0, paddingInline: 5 }}>
        {renderSlot('sidebar.footer.action', { wide: false })}
        {/* 设置仍由宿主按钮承接键盘、账号菜单和焦点，入口外观与主导航共用。 */}
        <div data-rail-settings="">
          {renderSlot('sidebar.settings', { wide: false })}
          <span data-settings-face="" aria-hidden="true" style={buttonStyle}><WorkbenchIcon name="gear" size={17} /><small>设置</small></span>
        </div>
        {renderSlot('sidebar.toggle.badge', {})}
      </div>
      {hint !== undefined && (
        <span data-rail-hint="" role="status" style={{ position: 'absolute', left: RAIL_WIDTH + 4, bottom: 12, padding: '4px 8px', borderRadius: 6, background: 'var(--dsw-alias-bg-elevated, #22252b)', color: label, fontSize: 12, whiteSpace: 'nowrap', zIndex: 10 }}>{hint}</span>
      )}
    </nav>
  )
}

/** F046 T003：绑定插件级守卫的竖栏（`index.ts` 安装用；守卫实例同时挂在 `workbenchHost.initialPanelGuard`）。 */
export function railWith(initialGuard: InitialPanelGuard): (props: RailProps) => ReactNode {
  return function OrkestRail(props: RailProps) { return <Rail {...props} initialGuard={initialGuard} /> }
}
