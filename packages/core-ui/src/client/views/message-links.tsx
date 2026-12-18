import { createContext, useContext, useSyncExternalStore } from 'react'
import type { RoomMessage, RoomView } from '@qiaozhi/orkest-core-service/types'
import type { WorkbenchState } from '../data/store.ts'
import { badgeOf, clockText } from '../copy.ts'
import { deliveryProgress, memberLabelOf, sourcePreview, type Delivery, type ReplySource } from './message-links-model.ts'
import { readRoomDraftState, setRoomReply, subscribeRoomReply } from './room-draft-store.ts'
import { composerLockOf } from './task/lifecycle-model.ts'
import { MemberIcon, Sender } from './task/room-style.tsx'
import { MessageStamp } from './task/room-view.tsx'
import { WorkbenchIcon } from './workbench-icon.tsx'

export const RoomLinks = createContext<{ view: RoomView; state: WorkbenchState; jump: (ref: ReplySource) => void } | null>(null)

export function ReplyAction({ source }: { source: ReplySource }) {
  const links = useContext(RoomLinks)
  const roomId = links?.view.room?.room_id
  if (!links || !roomId || composerLockOf(links.view)) return null
  return <button type="button" className="plain reply-action" data-reply-to={source.id} onClick={e => {
    const input = e.currentTarget.closest('[data-task-paper]')?.querySelector<HTMLTextAreaElement>('[data-orkest-composer-input]')
    setRoomReply(roomId, source)
    input?.focus({ preventScroll: true })
  }}>回复</button>
}

function Quote({ preview, onJump, onCancel }: {
  preview: ReturnType<typeof sourcePreview>; onJump?: () => void; onCancel?: () => void
}) {
  const text = preview?.body.slice(0, 256).replace(/\s+/gu, ' ').trim() ?? '原消息不可用'
  const content = <>{preview && <b>{preview.label}</b>}<span>{text}</span></>
  return <blockquote className="quote">
    {preview && onJump ? <button type="button" className="plain" title="跳到原消息" aria-label={`跳到原消息，${preview.label}，${text.slice(0, 120)}`} onClick={onJump}>{content}</button>
      : <span className="quote-text">{content}</span>}
    {onCancel && <button type="button" className="plain" aria-label="取消引用" onClick={onCancel}><WorkbenchIcon name="close" size={14} /></button>}
  </blockquote>
}

export function useReplyDraft(roomId: string) {
  return useSyncExternalStore(subscribeRoomReply, () => readRoomDraftState(roomId).replyTo)
}

export function DraftQuote({ roomId, source, view, state }: { roomId: string; source: ReplySource; view: RoomView; state: WorkbenchState }) {
  return <div data-draft-quote=""><Quote preview={sourcePreview(source, view, state)} onCancel={() => { setRoomReply(roomId, undefined) }} /></div>
}

export function SentQuote({ source }: { source: RoomMessage['reply_to'] }) {
  const links = useContext(RoomLinks)
  if (!links || !source) return null
  return <Quote preview={sourcePreview(source, links.view, links.state)} onJump={() => { links.jump(source) }} />
}

export function SentStamp({ id, at }: { id: string; at: string }) {
  return <MessageStamp detail={<ReplyAction source={{ kind: 'message', id }} />} identity={<Sender time={clockText(at)} />} />
}

export function Receipt({ entry, followup }: {
  entry: Pick<Delivery, 'dispatch'> & { execution: Delivery['execution'] }
  followup?: NonNullable<RoomView['steerFollowups']>[number]
}) {
  const links = useContext(RoomLinks)
  if (!links) return null
  const { dispatch, execution } = entry
  const name = memberLabelOf(dispatch, links.view)
  const cli = execution?.executor_id ?? dispatch.combo_snapshot.executor_id
  const progress = followup ? { delivered: '已追加', failed: '追加失败', pending: '追加待核对' }[followup.status] : deliveryProgress(dispatch, execution)
  const target = execution && (!followup || (followup.executionId === execution.execution_id && followup.status === 'delivered')) ? execution : undefined
  return <div className="delivery-line" data-receipt-for={dispatch.dispatch_id}>
    <span className="recipient" title={dispatch.combo_snapshot.combo_label}>{cli && <MemberIcon executor={cli} fallback={badgeOf(cli)} compact />}{name}</span>
    <span className="progress-text">{progress}</span>
    {target && <button type="button" className="plain jump" data-view-reply={target.execution_id}
      aria-label={`查看 ${name} 对这条指令的回复`} onClick={() => { links.jump({ kind: 'execution', id: target.execution_id }) }}>
      看回复<WorkbenchIcon name="send" size={13} />
    </button>}
  </div>
}
