// 任务会话的 React 展示组件。设计预览、正式宿主均通过工作台入口挂载。
import type { CSSProperties, HTMLAttributes, ReactNode, Ref, TextareaHTMLAttributes } from 'react'

export function RoomConversation(p: { timelineRef?: Ref<HTMLDivElement>; children: ReactNode }) {
  return <div className="conversation" data-room-view="RoomConversation" ref={p.timelineRef} data-timeline="" data-room-timeline="">{p.children}</div>
}

export function ConversationTools(p: { children: ReactNode }) {
  return <div className="conversation-tools" data-room-view="ConversationTools" data-room-member-filter="">{p.children}</div>
}

export function MessageStamp(p: { detail?: ReactNode; recipient?: ReactNode; identity: ReactNode }) {
  return <div className="sent-stamp" data-room-view="MessageStamp">
    {p.recipient != null && <span className="stamp-recipient">{p.recipient}</span>}
    {p.detail}
    {p.identity}
  </div>
}

export function SendIdentity(p: { time: ReactNode; avatar: ReactNode }) {
  return <span className="send-identity" data-room-view="SendIdentity">
    <time>{p.time}</time>
    <span className="sender-avatar" aria-label="我" role="img">{p.avatar}</span>
  </span>
}

export function UserBubble(p: { id?: string; messageId?: string; children: ReactNode }) {
  return <div className="bubble" data-room-view="UserBubble" id={p.id} data-message={p.messageId} data-from="user">{p.children}</div>
}

export function ReplyRow(p: { row?: HTMLAttributes<HTMLElement>; children: ReactNode }) {
  return <article className="reply" data-room-view="ReplyRow" {...p.row}>{p.children}</article>
}

export function MemberReply(p: { member?: string; style?: CSSProperties; notes?: ReactNode; footer?: ReactNode; heading: ReactNode; children: ReactNode }) {
  return <div className="member-message" data-room-view="MemberReply" data-member={p.member} style={p.style}>
    <div className="line reply-head" data-member-header="" data-member-reply-header="">{p.heading}</div>
    {p.notes}
    <div className="response" data-bubble="">{p.children}</div>
    {p.footer}
  </div>
}

export function ProcessButton(p: { label: string; onOpen: () => void; children: ReactNode }) {
  return <button className="plain subtle message-process" data-room-view="ProcessButton" type="button" aria-label={p.label} onClick={p.onOpen}>{p.children}</button>
}

export function PendingLine(p: { open: boolean; onOpen: () => void; count: ReactNode; children: ReactNode }) {
  return <div className="pendingline" data-room-view="PendingLine" data-approval-bar="">
    <button className="plain approval-count" type="button" data-approval-bar-open="" aria-haspopup="dialog" aria-expanded={p.open} onClick={p.onOpen}>{p.count}</button>
    <div className="pending-items">{p.children}</div>
  </div>
}

export function ApprovalChip(p: { label: string; onOpen: () => void; member: ReactNode; summary: ReactNode; compact?: ReactNode }) {
  return <button className="plain approval-chip" data-room-view="ApprovalChip" type="button" title={p.label} aria-label={p.label} aria-haspopup="dialog" onClick={p.onOpen}>
    <b>{p.member}</b>
    <span className="full">{p.summary}</span>
    {p.compact != null && <span className="compact">{p.compact}</span>}
  </button>
}

export function RoomCompose(p: { cardStyle?: CSSProperties | undefined; chips?: ReactNode; inputRef?: Ref<HTMLTextAreaElement>; input: TextareaHTMLAttributes<HTMLTextAreaElement>; children: ReactNode }) {
  return <div className={p.cardStyle ? undefined : 'compose'} style={p.cardStyle} data-room-view="RoomCompose" data-composer-card="">
    {!p.cardStyle && <div className="composer-grip" data-composer-resize="" role="separator" aria-orientation="horizontal" tabIndex={0} aria-label="调整输入框高度" title="上下拖动调整高度，双击恢复默认。也可按上下键调整，回车恢复" />}
    {p.chips}
    <textarea ref={p.inputRef} rows={2} data-orkest-composer-input="" {...p.input} />
    {p.children}
  </div>
}

export function ComposeTools(p: { actions: ReactNode; children: ReactNode }) {
  return <div className="line wrap tools" data-room-view="ComposeTools" data-composer-toolbar="">
    {p.children}
    <div className="line end">{p.actions}</div>
  </div>
}

export function RoomSend(p: { disabled: boolean; onSend: () => void; title: string; children: ReactNode }) {
  return <button className="send" data-room-view="RoomSend" type="button" data-send="" data-send-key="send" aria-label="发送" title={p.title} disabled={p.disabled} onClick={p.onSend}>{p.children}</button>
}
