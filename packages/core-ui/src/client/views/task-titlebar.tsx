/** v2.0 工作台标题栏。桌面使用完整入口，窄屏由宿主接管。 */
import { useState, useSyncExternalStore } from 'react'
import { UI_FONT_TEXT } from '@qiaozhi/orkest-contracts/ui-tokens'
import { openDshSettings } from '../dsh-settings-opener.ts'
import { applyTheme, readStoredTheme, subscribeTheme } from '../theme-sync.ts'
import type { CoreReadinessState } from '../core-readiness.ts'
import type { CoreConnection } from '../connection.ts'
import { navigationState } from '../navigation-state.ts'
import { ORKEST_PANEL_KEY } from '../panel-key.ts'
import type { WorkbenchHost } from '../plugin-host.ts'
import { surfaceState } from '../surface-state.ts'
import { WorkbenchIcon } from './workbench-icon.tsx'
import { userInitial } from './task/room-style.tsx'
import { ShortcutScopeContext, useShortcutHint } from './use-shortcut.ts'

declare const __ORKEST_TASK_CSS__: string
declare const __ORKEST_MARK__: string

const taskStyle = __ORKEST_TASK_CSS__ + `
[data-shell-overlay] [data-task-titlebar] { display: none; }
@media (min-width: 768px) {
  div:has(> [data-shell-overlay] [data-task-titlebar]) {
    padding-top: calc(var(--dsh-frame-chrome-top, 0px) + 42px);
  }
  [data-shell-overlay] [data-task-titlebar] {
    display: grid; position: absolute; inset: var(--dsh-frame-chrome-top, 0px) 0 auto;
    height: 42px; box-sizing: border-box;
  }
  body:has([data-task-titlebar]) { font-family: ${UI_FONT_TEXT}; }
}
[data-task-drawer-layer] { position: absolute; inset: 0; z-index: 30; }
@media (max-width: 767px) {
  [data-task-drawer-layer] { position: fixed; }
}
[data-task-mask] {
  position: absolute; inset: 0; border: 0; padding: 0; background: var(--dsw-alias-bg-mask-1);
  backdrop-filter: blur(2px);
}
[data-task-titlebar], [data-task-pane], [data-threads-pane] {
  --dsw-radius-sm: 6px; --dsh-hairline-width: 1px; --row-radius: 8px;
  & button { font-family: inherit; cursor: pointer; }
  & button:disabled { cursor: not-allowed; }
  & button:focus-visible { outline: 2px solid var(--blue); outline-offset: -2px; }
}
[data-task-titlebar] {
  & .brand { gap: 8px; font-size: 14px; }
  & .brand strong { font-weight: 600; }
  & .command-trigger { line-height: 22px; min-width: 0; }
  & .grow { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  & .local-state, & .avatar { padding: 1px 6px; line-height: 22px; }
  & .local-state.is-error i { background: var(--red); }
  & [role=alert] { position: absolute; right: 12px; top: 100%; background: var(--surface); padding: 8px 12px; }
}
[data-task-pane], [data-threads-pane] {
  background: var(--side);
  & .line { display: flex; align-items: center; box-sizing: border-box; }
  & [data-threads-tab] { padding: 0; border: 0; background: transparent; font: inherit; color: inherit; }
  & [data-thread-menu] { position: absolute; right: 10px; opacity: 0; }
  & .task-list-row:is(:hover,:focus-within) [data-thread-menu], & [data-thread-menu]:has([aria-expanded=true]) { opacity: 1; }
  & .task-list-row:has([data-room-restore]) .room-entry { padding-right: 34px; }
  & .sidefilters { color: var(--muted); }
  & :is([data-rail-archive], [data-rail-sort])[aria-pressed=true] { color: var(--blue); background: var(--ork-row-active); }
  & [data-project-scope] { max-width: 100%; color: var(--muted); }
  & [data-project-scope] span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  & [data-rail-body] { padding-bottom: 20px; }
  & h3 { line-height: 22px; font-family: inherit; }
  & .task-list-row { position: relative; margin: 0; display: flex; align-items: center; flex-wrap: wrap; }
  & .task-list-row:is(:hover, :has([aria-current=true])) { background: transparent; }
  & .task-list-row:is(:hover,:focus-within) .room-entry { background: var(--hover); }
  & .task-list-row .room-entry.selected { background: var(--ork-row-active); }
  & .task-list-row .room-entry { flex: 1; color: var(--ink); }
  & .task-list-row [data-row-menu] { position: absolute !important; right: 10px; }
  & .task-list-row [data-row-menu] button { width: 28px; padding: 0; }
  & .task-list-row:is(:hover,:focus-within,:has([aria-expanded=true])) .room-entry { padding-right: 34px; }
  & [data-task-restore] { position: absolute; right: 40px; }
  & .task-list-row:has([data-task-restore]):is(:hover,:focus-within) .room-entry { padding-right: 110px; }
  & [data-row-menu]:has([role=alert]) { position: static !important; opacity: 1; }
  & [data-task-row-error] { width: 100%; }
  & .room-status.blue { color: var(--blue); }
  & .room-status.green { color: color-mix(in srgb, var(--green) 75%, var(--ink)); }
  & .room-status.amber { color: var(--amber); }
  & .room-status.red { color: var(--red); }
  & .entry-copy small { color: var(--muted); }
}
`

export function ListingStyle() {
  return <style>{taskStyle}</style>
}

function TaskTitlebar({ connected, showShortcut, onSearch, onRuntime }: { connected: boolean; showShortcut: boolean; onSearch: () => void; onRuntime: () => void }) {
  const theme = useSyncExternalStore(subscribeTheme, readStoredTheme)
  const hint = useShortcutHint('search')
  const [error, setError] = useState('')
  const toggle = () => {
    const result = applyTheme(theme === 'dark' ? 'light' : 'dark')
    setError(result.ok ? '' : result.error)
  }
  return <>
    <ListingStyle />
    <header className="titlebar" data-task-titlebar="">
      <div className="global-scope-switchers">
        <button type="button" className="plain brand" disabled title="工作台暂未开放">
          <img src={__ORKEST_MARK__} width={23} height={23} alt="" /><strong>Orkest</strong>
        </button>
      </div>
      <button type="button" className="command-trigger" aria-label="搜索" aria-keyshortcuts={hint['aria-keyshortcuts']} onClick={onSearch}>
        <WorkbenchIcon name="search" size={15} /><span className="grow">搜索任务、会话、项目或模块</span>
        {showShortcut && <kbd title={hint.title}>{hint.keys?.join(' ') ?? hint.text}</kbd>}
      </button>
      <div className="title-actions">
        <button type="button" className={connected ? 'local-state' : 'local-state is-error'} onClick={onRuntime}>
          <i />{connected ? '本地服务正常' : '连接中断'}
        </button>
        <button type="button" aria-label="切换主题" className="dsh-btn dsh-btn--ghost dsh-btn--icon-sm" onClick={toggle}>
          <WorkbenchIcon name={theme === 'dark' ? 'sun' : 'moon'} />
        </button>
        <button type="button" className="avatar" aria-label="个人设置" onClick={() => { setError(openDshSettings() ? '' : '当前无法打开设置') }}>{userInitial}</button>
      </div>
      {error && <span role="alert">{error}</span>}
    </header>
  </>
}


const noSubscribe = (): (() => void) => () => {}
const inactive = () => false
const noReadiness = (): CoreReadinessState | undefined => undefined

export function titlebarOf(connection: CoreConnection, host: WorkbenchHost, subscribePanel: (listener: () => void) => () => void) {
  const shortcuts = { shortcuts: host.shortcuts, subscribeShortcuts: host.subscribeShortcuts, active: inactive, contains: inactive }
  return function WorkbenchTitlebar() {
    const ownPanel = useSyncExternalStore(subscribePanel, () => host.activePanel?.() === ORKEST_PANEL_KEY)
    const session = useSyncExternalStore(connection.subscribe, connection.get)
    const readiness = useSyncExternalStore(host.readiness?.subscribe ?? noSubscribe, host.readiness?.get ?? noReadiness)
    const reconnecting = useSyncExternalStore(session?.store.subscribe ?? noSubscribe, () => session?.store.getState().reconnecting.taskList ?? false)
    return <ShortcutScopeContext.Provider value={ownPanel ? shortcuts : undefined}>
      <TaskTitlebar connected={session !== undefined && readiness?.status === 'ready' && !reconnecting} showShortcut={ownPanel}
        onSearch={() => { navigationState.requestReopenSearch('', false); host.selectPanel(ORKEST_PANEL_KEY) }}
        onRuntime={() => { surfaceState.set('runtime'); host.selectPanel(ORKEST_PANEL_KEY) }} />
    </ShortcutScopeContext.Provider>
  }
}
