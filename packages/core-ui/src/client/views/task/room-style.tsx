import { createContext } from 'react'
import { SendIdentity } from './room-view.tsx'

export const userInitial = 'G'
export function Sender({ time }: { time: string }) {
  return <SendIdentity time={time} avatar={userInitial} />
}

declare const __ORKEST_ROOM_CSS__: string
declare const __ORKEST_ROOM_ICONS__: Record<string, string>

/** 任务和会话共享消息样式，各自提供派工过程导航。 */
export const RoomProcess = createContext<((dispatchId: string, executionId: string) => void) | undefined>(undefined)

export function MemberIcon({ executor, fallback, compact }: { executor: string; fallback: string; compact?: boolean }) {
  const assets = __ORKEST_ROOM_ICONS__
  const file = executor === 'codex' ? 'codex.png' : executor === 'claude-code' ? 'claude.png' : executor === 'opencode' ? 'opencode.svg' : undefined
  if (!file) return <span className="initial" aria-hidden="true" data-avatar={executor}>{fallback}</span>
  // 回执按设备像素选图，避免 385px 原图在布局切换后走不同的重采样路径。
  const compactCodex = compact && executor === 'codex'
  return <>
    <img alt="" data-avatar={executor} src={compactCodex ? assets['codex-16.png'] : assets[file]}
      srcSet={compactCodex ? `${assets['codex-16.png']} 1x, ${assets['codex-32.png']} 2x` : undefined} />
    {executor === 'opencode' && <img alt="" className="opencode-dark" src={assets['opencode-dark.svg']} />}
  </>
}

const css = __ORKEST_ROOM_CSS__ + `
[data-task-paper] {
  & .paperhead .tabs button { line-height: inherit; }
  & .paperhead h1 { margin: 0; font-weight: 600; }
  & .paperhead button, & .conversation button, & .tools button { font-family: inherit; cursor: pointer; }
  & button:disabled { cursor: not-allowed; }
  & .meta :is([data-task-project], [data-room-project]) { display: inline-flex; align-items: center; min-width: 0; }
  & .meta :is([data-task-project-link], [data-room-project-link]) { overflow-wrap: anywhere; }
  & .room-status.blue { color: var(--blue); }
  & .room-status.green { color: color-mix(in srgb, var(--green) 75%, var(--ink)); }
  & .room-status.amber { color: var(--amber); }
  & .room-status.red { color: var(--red); }
  & .nameplate .initial { display: grid; place-items: center; width: 29px; height: 29px; border-radius: 50%; background: var(--soft); }
  @container (max-width: 460px) {
    & .nameplate .initial { width: 25px; height: 25px; }
  }
  & .nameplate { max-width: 100%; }
  & .nameplate strong { white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }
  & :is(.nameplate, .delivery-line) .opencode-dark { display: none; }
  & .execution-state small { font-size: 12px; line-height: 18px; color: var(--muted); }
  & .asset-links { max-width: 100%; }
  & .asset-links [data-output-row] { min-width: 0; }
  & .asset-links .filelink { max-width: 100%; overflow-wrap: anywhere; }
  & .asset-links .filelink svg { flex-shrink: 0; }
  & .asset-links .filelink:disabled { opacity: 0.4; }
  & .response [data-answer-text] { line-height: 1.65; }
  & .tools { position: relative; }
  & .tools [aria-label="选择成员"] { min-width: 0; max-width: min(48cqw, 320px); }
  & .tools [aria-label="选择成员"] > span { overflow: hidden; text-overflow: ellipsis; }
  & .tools .room-extras { flex-basis: 100%; display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  & .tools .room-extras:empty { display: none; }
  & .tools .room-extras [data-quota] { flex-wrap: wrap; }
  & .dock { display: flex; flex-direction: column; gap: 6px; }
  & .inner .conversation { max-width: none; margin: 0; }
  & [data-approval-disclosure] > summary { max-width: 100%; box-sizing: border-box; }
  & [data-approval-disclosure] > summary span { overflow: hidden; text-overflow: ellipsis; }
  & [data-approval-disclosure] > summary svg { flex: none; }
  & [data-approval-disclosure][open] > summary svg:last-child { transform: rotate(90deg); }
  & .pendingline button { cursor: pointer; }
  & .pending-items .approval-chip { max-width: 260px; }
  & .approval-chip :is(b, span) { overflow: hidden; text-overflow: ellipsis; }
  & .dock .compose { width: 100%; max-width: none; margin: 0; box-sizing: border-box; }
  & .tools button:disabled:not(.send) { opacity: 0.4; }
  & .tools [data-mode-menu] { flex-basis: 100%; }
  & .tools svg { flex-shrink: 0; }
  & .tools .end { flex-wrap: wrap; }
  & .tools .dsh-btn--ghost { color: var(--muted); }
  & .tools .model-control { max-width: 100%; }
  & .tools .picker-trigger { font-size: 12px; }
  & .conversation-tools { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }
  & .conversation-tools > :last-child { margin-left: auto; }
  & .conversation-tools [data-room-switch] { min-width: 0; }
  & .conversation-tools [data-room-chip] { max-width: 100%; overflow-wrap: anywhere; }
  & .compose textarea { box-sizing: border-box; font-family: inherit; font-size: inherit; color: inherit; }
}
[data-task-paper] .reply:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }
:is([data-side-panel], [data-room-process]) {
  --ork-tab-active-text: color-mix(in srgb, var(--blue) 72%, var(--ink));
  --ork-warn-text: color-mix(in srgb, var(--amber) 55%, var(--ink));
  --dsw-radius-sm: 6px;
  --dsh-hairline-width: 1px;
  line-height: 22px;
  overflow-wrap: anywhere;
  & .person { box-sizing: border-box; }
  & > header b { font-weight: 600; }
  & > header button[aria-pressed=true] { color: var(--blue); }
  & :is(header, .memberlist) button { font-family: inherit; cursor: pointer; }
  & .memberlist .recent.selected { background: var(--ork-row-active, var(--select)); }
  & .execution-state { flex-shrink: 0; }
  & .execution-state svg { flex-shrink: 0; }
  & .sect h2, & .steps { margin: 0; }
  & .sect h2 { font-weight: 600; }
  & .steps .dot { background: var(--muted); flex: none; }
  & .steps .dot.green { background: var(--green); }
  & .steps .dot.red { background: var(--red); }
  & [data-process-trace] { margin-top: 16px; }
  & [data-process-trace] > summary { cursor: pointer; color: var(--muted); }
  & [data-trajectory-panel] > small, & .execution-state small { font-size: 12px; color: var(--muted); }
}
body[data-ds-dark-theme] [data-task-paper] :is(.nameplate, .delivery-line) {
  & [data-avatar=opencode] { display: none; }
  & .opencode-dark { display: block; }
}
`
export function TaskRoomStyle() { return <style>{css}</style> }
