/**
 * F011 — 作用域闸（spec `FR-009` / `IR-004`；design §2「作用域闸」「生命周期准入」、§5「作用域可写判定」，DOC-004 / 018）。
 *
 * 作用域 = 任务（按有效任务覆盖它的全部 Room）或一个 Room（独立会话、结束会话、转成任务只闸该 Room）。pending 的 `lifecycle`
 * 操作本身就是持久的闸：门开之后、续做完成之前，该作用域的一切派工入口照样拒绝（`scope_closing`）。
 * `scopeWritable` 同时承载临时闸与持久状态（任务已关闭 / 已归档、会话已结束），**每个派工入口都调用它**（入口清单由
 * `scope-gate-entries.test.ts` 锁住），不只查临时闸。
 */
import { effectiveTaskOf } from '@qiaozhi/orkest-core-domain'
import type { Operation } from '@qiaozhi/orkest-core-domain'
import type { CoreStore } from '@qiaozhi/orkest-core-storage'

import type { Rejection } from './dispatch-types.ts'
import { reject } from './rejection.ts'

/** 生命周期操作的作用域：任务或 Room，二选一。 */
export type LifecycleScope = { readonly taskId: string; readonly roomId?: undefined } | { readonly roomId: string; readonly taskId?: undefined }

type Reader = Pick<CoreStore, 'get' | 'list'>

/** 作用域所在任务：任务作用域即它；Room 作用域取 Room 现属任务（独立 Room 没有）。 */
function taskOfScope(store: Reader, scope: LifecycleScope): string | undefined {
  if (scope.taskId !== undefined) return scope.taskId
  const room = store.get('rooms', scope.roomId)
  return room === undefined ? undefined : effectiveTaskOf(room, store.list('rooms'))
}

/** 两个作用域是否相交：同一 Room，或其一是任务且另一个就是它 / 在它里面。 */
export function scopesOverlap(store: Reader, a: LifecycleScope, b: LifecycleScope): boolean {
  if (a.roomId !== undefined && a.roomId === b.roomId) return true
  if (a.taskId !== undefined && a.taskId === taskOfScope(store, b)) return true
  return b.taskId !== undefined && b.taskId === taskOfScope(store, a)
}

export const scopeOfOperation = (op: Operation): LifecycleScope | undefined => (op.intent as { scope?: LifecycleScope } | undefined)?.scope
const actionOf = (op: Operation): string => String((op.intent as { action?: unknown } | undefined)?.action ?? '')

/** 与该作用域相交的 pending 生命周期操作（至多一个，准入保证）。 */
export function pendingLifecycleOn(store: Reader, scope: LifecycleScope): Operation | undefined {
  return store.list('operations').find(op => {
    if (op.kind !== 'lifecycle' || op.state !== 'pending') return false
    const other = scopeOfOperation(op)
    return other !== undefined && scopesOverlap(store, other, scope)
  })
}

const CLOSING_TEXT: Readonly<Record<string, string>> = {
  close: '任务正在关闭', archive: '任务正在归档', reopen: '任务正在重新打开', restore: '任务正在恢复', end_room: '会话正在结束', link_to_task: '会话正在转成任务',
}

/** @param what - 被挡住的动作（缺省「派工或发消息」；改审批档等别的入口传自己的说法，避免文案对不上）。 */
export function scopeClosing(op: Operation, what = '派工或发消息'): Rejection {
  return reject('scope_closing', `${CLOSING_TEXT[actionOf(op)] ?? '这个会话正在处理生命周期动作'}，暂时不能${what}`)
}

/** 任务级持久状态：已关闭 / 已归档 → task_closed / task_archived。 */
function taskLifecycleRejection(store: Reader, taskId: string): Rejection | undefined {
  const task = store.get('tasks', taskId)
  if (task?.lifecycle === 'closed') return reject('task_closed', '任务已关闭：重新打开任务后可继续')
  if (task?.lifecycle === 'archived') return reject('task_archived', '任务已归档：恢复任务后可继续')
  return undefined
}

/**
 * 任务是否接受新会话（任务内新建 Room 用）：任务作用域的 pending 操作 → scope_closing（同任务某个 Room 在结束 / 转换不挡新会话）；
 * 已关闭 / 已归档 → task_closed / task_archived。
 */
export function taskWritable(store: Reader, taskId: string): Rejection | undefined {
  const op = store.list('operations').find(o => o.kind === 'lifecycle' && o.state === 'pending' && scopeOfOperation(o)?.taskId === taskId)
  if (op !== undefined) return scopeClosing(op)
  return taskLifecycleRejection(store, taskId)
}

/**
 * Room 是否接受新消息 / 派工 / 推荐（一次给出四种拒绝之一或通过）：作用域有 pending 生命周期操作 → scope_closing；
 * 有效任务非 open → task_closed / task_archived；Room 已结束 → room_ended。Room 不存在交给调用方（各入口已有 room_not_found）。
 */
export function scopeWritable(store: Reader, roomId: string): Rejection | undefined {
  const room = store.get('rooms', roomId)
  if (room === undefined) return undefined
  const op = pendingLifecycleOn(store, { roomId })
  if (op !== undefined) return scopeClosing(op)
  const taskId = effectiveTaskOf(room, store.list('rooms'))
  const task = taskId === undefined ? undefined : taskLifecycleRejection(store, taskId)
  if (task !== undefined) return task
  if (room.state === 'ended') return reject('room_ended', '会话已结束：消息与派工记录仍可查看')
  return undefined
}
