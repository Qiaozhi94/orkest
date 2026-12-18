import type { DispatchDeps, SendInput } from './dispatch-types.ts'

/** 写入发送意图前验证来源。只持久化标识，摘要从当前会话的可见记录读取。 */
export function invalidReply(deps: DispatchDeps, roomId: string, ref: SendInput['replyTo']): string | undefined {
  if (ref === undefined) return undefined
  if (!ref || typeof ref !== 'object' || typeof ref.id !== 'string' || !ref.id || Object.keys(ref).length !== 2) return '回复来源不合法'
  const { store } = deps
  if (ref.kind === 'message' && store.get('messages', ref.id)?.room_id === roomId) return undefined
  if (ref.kind === 'execution') {
    const execution = store.get('executions', ref.id)
    if (execution && store.get('dispatches', execution.dispatch_id)?.room_id === roomId) return undefined
  }
  return '原消息不在当前会话中，请取消引用后再发送'
}
