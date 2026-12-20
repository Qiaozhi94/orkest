/**
 * F004 — 派工「以未交付结束」的终态写入：唯一的写入点（design §5「编号成员的收尾」，Round 5 DOC-032）。
 *
 * 撤销、重启对账判 start_interrupted、交付前装配失败、F002 同步拒绝，四条路径都只调这里：写下 Dispatch 终态，再收尾编号成员——
 * 该成员没有任何已交付的派工时置 left，不在成员列表里留下空成员。默认成员不受影响。
 * 调用方负责所处的串行上下文：运行期路径在一次 queue.run 任务内调用；启动对账已在 start() 的 queue.run 内，不得再嵌套 queue.run。
 */
import { defaultMemberIdOf, executionIdOf, isDeliveryUnknown, reviewerMemberIdOf, transitionDispatch } from '@qiaozhi/orkest-core-domain'
import type { Dispatch, DispatchEvent } from '@qiaozhi/orkest-core-domain'

import type { CoreDeps } from './deps.ts'

/** 按事件把 pending_start 的派工结算为未交付终态；转移不成立时原样返回（幂等）。 */
export async function endUndelivered(deps: CoreDeps, d: Dispatch, event: DispatchEvent): Promise<Dispatch> {
  const next = transitionDispatch(d, event)
  if (!next.ok) return d
  const ended: Dispatch = { ...d, ...next.next, settled_at: deps.now() }
  await deps.store.put('dispatches', ended)
  await retireNumberedMemberIfUndelivered(deps, d.target_participant_id)
  // F015：交付结果不明 = 可能已执行，补拍后快照（late）；其余都是没交给执行器，快照行记 not_delivered（design §5）。
  if (event.type === 'delivery_unknown') deps.workspaceSnapshots?.onExecutionTerminal({ execution_id: executionIdOf(d.dispatch_id), dispatch_id: d.dispatch_id }, { late: true })
  else deps.workspaceSnapshots?.notDelivered(ended)
  deps.hooks?.terminal(ended)
  return ended
}

/**
 * 编号成员（非默认成员）若没有任何已交付（有 ExecutionRef）的派工，置 left。
 * F037：交付结果不明的派工按「可能已交付」算——成员可能已执行，用户看过工作区后需要能对它续派。
 */
export async function retireNumberedMemberIfUndelivered(deps: CoreDeps, participantId: string): Promise<void> {
  const { store } = deps
  const p = store.get('participants', participantId)
  if (p === undefined || p.kind !== 'agent' || p.state !== 'active' || p.combo_ref === undefined) return
  if (participantId === defaultMemberIdOf(p.room_id, p.combo_ref) || participantId === reviewerMemberIdOf(p.room_id, p.combo_ref)) return
  const delivered = new Set(store.list('executions').map(e => e.dispatch_id))
  if (store.list('dispatches').some(x => x.target_participant_id === participantId && (delivered.has(x.dispatch_id) || isDeliveryUnknown(x)))) return
  await store.put('participants', { ...p, state: 'left', left_at: deps.now() })
}
