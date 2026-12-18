/**
 * F020 浏览器半边的样式（`UX-004`）：形态照基线稿回写的「通知」一族（`ui-reference/orkest-baseline/assets/app.css`
 * VS-54 / VS-55 / VS-56），只消费 dsh 的 `--dsw-*` token（深色由 dsh 重映射，ADR-0007），不写色值。
 * 入口的版式对齐 Orkest 竖栏项（`core-ui` 的 `rail.tsx`：整宽、高 49、图标 17、标签 11px），配色同 `rail-style.ts`。
 * 悬停 / 聚焦才显示的内容（投递理由、「标为已读」）只能写在样式表里，所以用 `<style>` 而不是内联样式。
 * @module @qiaozhi/orkest-notify/client/styles
 */

import { UI_FONT_TEXT, UI_RADIUS, UI_TOKENS as T, UI_Z } from '@qiaozhi/orkest-contracts/ui-tokens'

export const BELL_CSS = [
  `.ntf-bell { position: relative; display: grid; place-items: center; gap: 3px; box-sizing: border-box; width: 100%; padding: 7px 2px 6px; flex-shrink: 0; border: 1px solid transparent; border-radius: 8px; background: transparent; color: ${T.secondary}; font: inherit; font-size: 11px; cursor: pointer; transition: background-color 0.12s, color 0.12s; }`,
  `.ntf-bell:hover:not(.active) { background: ${T.hoverSolid}; color: ${T.label}; }`,
  `.ntf-bell.active { background: ${T.activeBg}; color: ${T.link}; }`,
  '.ntf-bell-icon { width: 17px; height: 17px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }',
  `.ntf-badge { position: absolute; top: 6px; right: 9px; width: 6px; height: 6px; border-radius: 50%; background: ${T.error}; }`,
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
  `.ntf-inbox { --dsw-corner-shape: round; position: fixed; z-index: ${String(UI_Z.inbox)}; inset: auto auto var(--anchor-gap, 12px) var(--anchor-left, 64px); display: flex; flex-direction: column; width: 416px; max-width: calc(100vw - var(--anchor-left, 64px) - 10px); max-height: min(70dvh, calc(100dvh - var(--anchor-gap, 12px) - 10px)); box-sizing: border-box; border: 1px solid ${T.border2}; border-radius: ${String(UI_RADIUS.lg)}px; background: ${T.layer2}; color: ${T.label}; box-shadow: ${T.elevationProminent}; font-family: ${UI_FONT_TEXT}; font-size: 13px; line-height: 22px; font-variant-numeric: tabular-nums; pointer-events: auto; outline: none; }`,
  '.ntf-inbox-head { display: flex; align-items: center; gap: 6px; padding: 14px 16px 6px; }',
  '.ntf-inbox-head h2 { margin: 0; font-size: 18px; line-height: 24px; font-weight: 600; }',
  '.ntf-inbox-head small { margin-right: auto; color: var(--dsw-alias-label-secondary); font-size: 12px; }',
  '.ntf-inbox-head button, .ntf-filters button { background: transparent; color: var(--dsw-alias-label-secondary); border: 0; padding: 0; font: inherit; cursor: pointer; }',
  '.ntf-inbox-head .ntf-close { width: 28px; height: 28px; font-size: 18px; border-radius: 6px; }',
  '.ntf-inbox-head button:hover:not([aria-disabled=true]) { color: var(--dsw-alias-label-primary); }',
  '.ntf-filters { display: flex; gap: 24px; padding: 0 16px; border-bottom: 1px solid var(--dsw-alias-border-l2); }',
  '.ntf-filters button { height: 38px; border-bottom: 2px solid transparent; }',
  `.ntf-filters button[aria-pressed=true] { font-weight: 600; color: color-mix(in srgb, ${T.link} 72%, ${T.label}); border-color: currentColor; }`,
  '.ntf-channel { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; }',
  '.ntf-channel.ok > span::before { content: ""; display: inline-block; width: 6px; height: 6px; margin-right: 6px; border-radius: 50%; background: var(--dsw-alias-state-success-primary); vertical-align: 1px; }',
  '.ntf-channel.down { background: var(--dsw-alias-state-warn-tertiary); color: var(--dsw-alias-state-warn-label); }',
  '.ntf-notice { margin: 0 14px 8px; color: var(--dsw-alias-label-secondary); font-size: 12px; }',
  '.notice-feed [data-ntf-row] + [data-ntf-row] .notice-row:first-child::before { position: absolute; content: ""; top: 0; left: 56px; right: 10px; border-top: 1px solid var(--dsw-alias-border-l1); }',
  '.ntf-state { display: grid; gap: 8px; margin: 4px 14px 8px; color: var(--dsw-alias-label-secondary); }',
  '.ntf-sk { display: grid; grid-template-columns: 18px minmax(0, 1fr) 60px; gap: 8px; align-items: center; height: 22px; }',
  '.ntf-sk > i, .ntf-sk > b { height: 10px; border-radius: 5px; background: var(--dsw-alias-interactive-bg-hover); }',
  '.ntf-empty { margin: 0; padding: 28px 14px; color: var(--dsw-alias-label-tertiary); text-align: center; }',
  '.ntf-inbox-foot { display: flex; min-height: 44px; align-items: center; padding: 9px 16px; border-top: 1px solid var(--dsw-alias-border-l2); }',
].join('\n')

export const TOAST_CSS = [
  ...SHARED,
  `.ntf-toasts { position: fixed; z-index: ${String(UI_Z.toastStack)}; right: 16px; bottom: 16px; display: flex; flex-direction: column; gap: 8px; width: 340px; max-width: calc(100vw - 32px); pointer-events: none; }`,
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
