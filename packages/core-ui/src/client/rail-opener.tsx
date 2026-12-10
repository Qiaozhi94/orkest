/**
 * 窄屏抽屉的竖栏打开按钮（F052 FR-007 / AC-005，#22）——`shell.leading` 座位（ui-layout，single/root）的占用者。
 *
 * dsh 0.2.2 起窗口 < 768px 时侧栏是抽屉：收起态宽 0、`inert` 并移出画面，重新打开的按钮在 `shell.leading`。上游的占用者是
 * ui-sidebar 的 `HeaderLeadingControls`，而 Orkest 已停用 ui-sidebar（竖栏替换它），所以这个座位由 Orkest 自己占：
 * 一个打开主切换的按钮。ui-layout 只在抽屉模式（及 macOS 桌面端整列隐藏时）挂载这个座位，宽屏下不出现。
 * 点开后在竖栏里选条目即走 `layout.selectPanel`，dsh 在抽屉模式下随之把抽屉收回。
 * @module @qiaozhi/orkest-core-ui/client/rail-opener
 */

/** `shell.leading` 注册时 `inject` 给出的面。 */
export interface RailOpenerProps {
  readonly toggleSidebar: () => void
}

/**
 * 渲染打开按钮（28px，与上游预留的 `--dsh-frame-leading-clearance` 一致：12px 偏移 + 28px 按钮 + 8px 间距）。
 * @param props - 注入的 `toggleSidebar`。
 */
export function RailOpener({ toggleSidebar }: RailOpenerProps) {
  return (
    <button
      type="button" data-orkest-rail-opener="" aria-label="打开主切换" title="打开主切换"
      style={{
        display: 'grid', placeItems: 'center', width: 28, height: 28, padding: 0, border: 'none', borderRadius: 8, cursor: 'pointer',
        background: 'var(--dsw-alias-bg-layer-1, #1c1f24)', color: 'var(--dsw-alias-label-primary, #e6e6e6)',
      }}
      onClick={() => { toggleSidebar() }}
    >
      <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="3" y="4" width="18" height="16" rx="2" /><path d="M9 4v16" />
      </svg>
    </button>
  )
}
