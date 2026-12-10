/**
 * F020 浏览器半边的样式（`UX-004`）：形态照基线稿回写的「通知」一族（`ui-reference/orkest-baseline/assets/app.css`
 * VS-54 / VS-55 / VS-56），只消费 dsh 的 `--dsw-*` token（深色由 dsh 重映射，ADR-0007），不写色值。
 * 入口的版式对齐 Orkest 竖栏项（`core-ui` 的 `rail.tsx`：整宽、最小高 44、图标 18、标签 11px），配色同 `rail-style.ts`。
 * 悬停 / 聚焦才显示的内容（投递理由、「标为已读」）只能写在样式表里，所以用 `<style>` 而不是内联样式。
 * @module @qiaozhi/orkest-notify/client/styles
 */

export const BELL_CSS = [
  '.ntf-bell { position: relative; display: grid; place-items: center; gap: 2px; box-sizing: border-box; width: 100%; min-height: 44px; padding: 4px 0; flex-shrink: 0; border: none; border-radius: 10px; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 11px; cursor: pointer; transition: background-color 0.12s, color 0.12s; }',
  '.ntf-bell:hover:not(.active) { background: var(--dsw-alias-interactive-bg-hover-solid); color: var(--dsw-alias-label-primary); }',
  '.ntf-bell.active { background: var(--dsw-specific-sidebar-nav-item-active-accent); color: var(--dsw-alias-link); }',
  '.ntf-bell-icon { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }',
  '.ntf-badge { position: absolute; top: 2px; left: calc(50% + 3px); min-width: 16px; height: 16px; padding: 0 4px; box-sizing: border-box; border: 1.5px solid var(--dsw-specific-sidebar-fill); border-radius: 8px; background: var(--dsw-alias-state-business-primary); color: var(--dsw-alias-label-primary-inverted); font-size: 10px; font-weight: 600; line-height: 13px; text-align: center; }',
  '@media (prefers-reduced-motion: reduce) { .ntf-bell { transition: none; } }',
].join('\n')

const SHARED = [
  '.ntf-icon { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }',
  '.ntf-kind-icon { display: grid; flex-shrink: 0; place-items: center; width: 18px; height: 18px; color: var(--dsw-alias-label-tertiary); }',
  '.ntf-kind-icon.approval, .ntf-kind-icon.verify { color: var(--dsw-alias-state-warn-label); }',
  '.ntf-kind-icon.decide { color: var(--dsw-alias-state-business-primary); }',
  '.ntf-kind-icon.problem { color: var(--dsw-alias-state-error-primary); }',
  '.ntf-code { color: var(--dsw-alias-label-secondary); }',
  '.ntf-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }',
  '.ntf-btn { padding: 3px 10px; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: 8px; background: transparent; color: var(--dsw-alias-label-primary); font: inherit; font-size: 12px; cursor: pointer; }',
  '.ntf-btn:hover:not([aria-disabled="true"]) { background: var(--dsw-alias-interactive-bg-hover); }',
  '.ntf-btn[aria-disabled="true"] { color: var(--dsw-alias-label-tertiary); cursor: default; }',
  '.ntf-btn.primary { border-color: transparent; background: var(--dsw-alias-state-business-primary); color: var(--dsw-alias-label-primary-inverted); }',
]

export const INBOX_CSS = [
  ...SHARED,
  '.ntf-inbox { position: fixed; z-index: 45; bottom: 12px; display: flex; flex-direction: column; width: 380px; max-width: calc(100vw - 80px); max-height: min(560px, calc(100vh - 24px)); box-sizing: border-box; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: 12px; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); box-shadow: var(--dsw-elevation-prominent); font-size: 13px; pointer-events: auto; outline: none; }',
  '.ntf-inbox-head { display: flex; align-items: baseline; gap: 8px; padding: 12px 14px 6px; }',
  '.ntf-inbox-head strong { font-size: 14px; font-weight: 600; }',
  '.ntf-inbox-head small { color: var(--dsw-alias-label-tertiary); font-size: 12px; }',
  '.ntf-channel { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; margin: 0 14px 8px; padding: 6px 9px; border-radius: 8px; background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; }',
  '.ntf-channel.ok > span::before { content: ""; display: inline-block; width: 6px; height: 6px; margin-right: 6px; border-radius: 50%; background: var(--dsw-alias-state-success-primary); vertical-align: 1px; }',
  '.ntf-channel.down { background: var(--dsw-alias-state-warn-tertiary); color: var(--dsw-alias-state-warn-label); }',
  '.ntf-notice { margin: 0 14px 8px; color: var(--dsw-alias-label-secondary); font-size: 12px; }',
  '.ntf-list { display: grid; align-content: start; min-height: 0; overflow-y: auto; padding: 0 6px 4px; }',
  '.ntf-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: start; column-gap: 6px; border-radius: 8px; }',
  '.ntf-row:hover, .ntf-row:focus-within { background: var(--dsw-alias-interactive-bg-hover); }',
  '.ntf-row-main { display: grid; grid-template-columns: 8px 18px minmax(0, 1fr); align-items: start; gap: 6px; min-width: 0; padding: 7px 4px 7px 6px; border: 0; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }',
  '.ntf-dot { width: 7px; height: 7px; margin-top: 6px; border-radius: 50%; }',
  '.ntf-row.unread .ntf-dot { background: var(--dsw-alias-state-business-primary); }',
  '.ntf-row-body { display: grid; gap: 2px; min-width: 0; }',
  '.ntf-row-title { display: flex; align-items: baseline; gap: 8px; min-width: 0; }',
  '.ntf-row-title b { flex: 1; min-width: 0; overflow: hidden; color: var(--dsw-alias-label-secondary); font-weight: 400; text-overflow: ellipsis; white-space: nowrap; }',
  '.ntf-row.unread .ntf-row-title b { color: var(--dsw-alias-label-primary); font-weight: 600; }',
  '.ntf-row-title time { flex-shrink: 0; color: var(--dsw-alias-label-tertiary); font-size: 11px; }',
  '.ntf-row-meta { overflow: hidden; color: var(--dsw-alias-label-tertiary); font-size: 12px; text-overflow: ellipsis; white-space: nowrap; }',
  '.ntf-why { display: none; color: var(--dsw-alias-label-tertiary); font-size: 11px; line-height: 1.5; }',
  '.ntf-row:hover .ntf-why, .ntf-row:focus-within .ntf-why { display: block; }',
  '.ntf-row-side { display: grid; justify-items: end; gap: 4px; padding: 8px 8px 0 0; }',
  '.ntf-tag { padding: 0 6px; border: 1px solid var(--dsw-alias-state-warn-primary); border-radius: 4px; color: var(--dsw-alias-state-warn-label); font-size: 11px; line-height: 16px; white-space: nowrap; }',
  '.ntf-mark { padding: 0; border: 0; background: transparent; color: var(--dsw-alias-link); font: inherit; font-size: 11px; white-space: nowrap; cursor: pointer; opacity: 0; }',
  '.ntf-row:hover .ntf-mark, .ntf-row:focus-within .ntf-mark { opacity: 1; }',
  '.ntf-state { display: grid; gap: 8px; margin: 4px 14px 8px; color: var(--dsw-alias-label-secondary); }',
  '.ntf-sk { display: grid; grid-template-columns: 18px minmax(0, 1fr) 60px; gap: 8px; align-items: center; height: 22px; }',
  '.ntf-sk > i, .ntf-sk > b { height: 10px; border-radius: 5px; background: var(--dsw-alias-interactive-bg-hover); }',
  '.ntf-empty { margin: 0; padding: 28px 14px; color: var(--dsw-alias-label-tertiary); text-align: center; }',
  '.ntf-inbox-foot { display: flex; justify-content: flex-end; padding: 8px 14px 12px; border-top: 0.5px solid var(--dsw-alias-border-l2); }',
].join('\n')

export const TOAST_CSS = [
  ...SHARED,
  '.ntf-toasts { position: fixed; z-index: 60; right: 16px; bottom: 16px; display: flex; flex-direction: column; gap: 8px; width: 340px; max-width: calc(100vw - 32px); pointer-events: none; }',
  '.ntf-toasts:empty { display: none; }',
  '.ntf-toast { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; align-items: start; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: 12px; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); box-shadow: var(--dsw-elevation-prominent); font-size: 14px; line-height: 22px; pointer-events: auto; animation: ntf-toast-in 160ms ease-out; transition: opacity 200ms ease-out; }',
  '.ntf-toast.leaving { opacity: 0; pointer-events: none; }',
  '.ntf-toast-main { display: flex; align-items: flex-start; gap: 10px; min-width: 0; padding: 12px 4px 12px 16px; border: 0; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }',
  '.ntf-toast-main .ntf-kind-icon { height: 22px; }',
  '.ntf-toast-body { display: grid; min-width: 0; }',
  '.ntf-toast-body b { overflow: hidden; font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }',
  '.ntf-toast-body > span { display: -webkit-box; overflow: hidden; color: var(--dsw-alias-label-secondary); font-size: 13px; line-height: 20px; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }',
  '.ntf-toast-done { align-self: center; padding: 0 6px; border: 1px solid var(--dsw-alias-border-l3); border-radius: 4px; color: var(--dsw-alias-label-tertiary); font-size: 11px; line-height: 16px; white-space: nowrap; }',
  '.ntf-toast-close { width: 28px; height: 28px; margin: 9px 8px 0 4px; border: 0; border-radius: 8px; background: transparent; color: var(--dsw-alias-label-tertiary); font-size: 16px; line-height: 1; cursor: pointer; }',
  '.ntf-toast-close:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }',
  '.ntf-toast.handled .ntf-toast-body b { color: var(--dsw-alias-label-secondary); font-weight: 400; }',
  '.ntf-toast.handled .ntf-toast-body > span, .ntf-toast.handled .ntf-kind-icon, .ntf-toast.handled .ntf-code { color: var(--dsw-alias-label-tertiary); }',
  '.ntf-toast-notice { align-self: flex-end; padding: 6px 12px; border-radius: 8px; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-secondary); box-shadow: var(--dsw-elevation-prominent); font-size: 12px; pointer-events: auto; }',
  '@keyframes ntf-toast-in { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: translateY(0); } }',
  '@media (prefers-reduced-motion: reduce) { .ntf-toast { animation: none; transition: none; } }',
].join('\n')
