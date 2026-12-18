/**
 * F056 T026 / T027（`FR-007`, `DR-002`, `AC-008`, `AC-009`）—— 跨 Room 隔离的共享草稿仓库、
 * 底部选择运行中成员时的执行绑定，以及固定 F016 发现材料绑定与跨窗口失效状态。
 * @module @qiaozhi/orkest-core-ui/client/views/room-draft-store
 */

import type { RoomMessage } from '@qiaozhi/orkest-core-service/types'
import type { WorkMode } from '../dispatch-model.ts'

const ROOM_DRAFT_PREFIX = 'orkest.roomDraft.v1:'

export interface BoundBrief {
  readonly taskId: string
  readonly dispatchId?: string
  readonly findingIds: readonly string[]
  readonly summaryText: string
  readonly invalidReason?: string
}

export interface RoomDraftIdSnapshot {
  readonly key: string
  readonly id: string
  readonly subject?: string
}

/** F056-CODE-010：按 roomId 跨页签/重挂载保留的完整草稿状态（正文、收件人键、行为/推荐模式、推荐关联、材料移除标记、组合实例、追加执行、幂等草稿键与共享编辑版本）。 */
export interface RoomDraftState {
  readonly replyTo?: RoomMessage['reply_to']
  readonly body: string
  readonly pickedKeys?: readonly string[] | undefined
  readonly chosenMode?: WorkMode | undefined
  readonly draftMode?: WorkMode | undefined
  readonly linked?: string | undefined
  readonly instance?: string | undefined
  readonly briefDroppedFor?: string | undefined
  readonly steerExecId?: string | undefined
  readonly draft?: RoomDraftIdSnapshot | undefined
  readonly revision: number
}

const draftStates = new Map<string, RoomDraftState>()
const briefByRoom = new Map<string, BoundBrief>()
const replyListeners = new Set<() => void>()
export function subscribeRoomReply(fn: () => void) {
  replyListeners.add(fn)
  return () => { replyListeners.delete(fn) }
}

export function setRoomReply(roomId: string, replyTo: RoomMessage['reply_to']) {
  patchRoomDraftState(roomId, { replyTo })
  for (const notify of replyListeners) notify()
}

const briefListeners = new Set<() => void>()

function emitBrief(): void {
  for (const l of briefListeners) l()
}

function readStoredBody(roomId: string): string {
  try {
    const raw = globalThis.sessionStorage?.getItem(`${ROOM_DRAFT_PREFIX}${roomId}`)
    return typeof raw === 'string' ? raw : ''
  } catch {
    return ''
  }
}

function writeStoredBody(roomId: string, body: string): void {
  try {
    if (body.length === 0) globalThis.sessionStorage?.removeItem(`${ROOM_DRAFT_PREFIX}${roomId}`)
    else globalThis.sessionStorage?.setItem(`${ROOM_DRAFT_PREFIX}${roomId}`, body)
  } catch { /* ignore */ }
}

export function readRoomDraftState(roomId: string): RoomDraftState {
  const existing = draftStates.get(roomId)
  if (existing !== undefined) return existing
  return { body: readStoredBody(roomId), revision: 0 }
}

export function patchRoomDraftState(
  roomId: string,
  patch: Partial<Omit<RoomDraftState, 'revision'>>,
  bumpRevision = true,
): RoomDraftState {
  const cur = readRoomDraftState(roomId)
  const next: RoomDraftState = {
    ...cur,
    ...patch,
    revision: bumpRevision ? cur.revision + 1 : cur.revision,
  }
  draftStates.set(roomId, next)
  if (patch.body !== undefined) writeStoredBody(roomId, patch.body)
  return next
}

export function bumpRoomDraftRevision(roomId: string): number {
  return patchRoomDraftState(roomId, {}, true).revision
}

/**
 * F056-CODE-010：发送成功回执到达时，仅当房间共享修订号仍等于提交时的修订号才清空草稿；
 * 若在等待回执期间切页并修改了草稿，旧回执不得覆盖或清空新稿。
 */
export function completeRoomDraftSend(roomId: string, submittedRevision: number): boolean {
  const cur = readRoomDraftState(roomId)
  if (cur.revision !== submittedRevision) return false
  draftStates.set(roomId, { body: '', revision: cur.revision + 1 })
  writeStoredBody(roomId, '')
  if (cur.replyTo) for (const notify of replyListeners) notify()
  return true
}

/** 把持久化的收件人 key 还原为当前 targets 列表中的对象；若未持久化返回 undefined。 */
export function resolvePickedTargets<T extends { readonly key: string }>(
  pickedKeys: readonly string[] | undefined,
  targets: readonly T[],
): readonly T[] | undefined {
  if (pickedKeys?.length !== 1) return undefined
  const found = targets.find(t => t.key === pickedKeys[0])
  return found ? [found] : undefined
}

/** F056-CODE-010：切页返回时若持久化的收件人目标已离开或不可用，返回明确提示以要求重新确认，严禁静默落回主理人。 */
export function missingPickedTargetReasonOf<T extends { readonly key: string; readonly disabledReason?: string }>(
  pickedKeys: readonly string[] | undefined,
  targets: readonly T[],
): string | undefined {
  if (pickedKeys === undefined || pickedKeys.length === 0) return undefined
  if (pickedKeys.length > 1) return '原草稿有多位收件人，请重新选择一位成员后再发送'
  const missing = pickedKeys.some(k => {
    const found = targets.find(t => t.key === k)
    return found === undefined || found.disabledReason !== undefined
  })
  return missing ? '原草稿收件人已不可用，请重新确认发送对象后再发送' : undefined
}

export function readRoomDraft(roomId: string): string {
  return readRoomDraftState(roomId).body
}

export function writeRoomDraft(roomId: string, body: string): void {
  const cur = readRoomDraftState(roomId)
  if (cur.body === body) { writeStoredBody(roomId, body); return }
  patchRoomDraftState(roomId, { body }, false)
}

export function getRoomBrief(roomId: string): BoundBrief | undefined {
  return briefByRoom.get(roomId)
}

export function setRoomBrief(roomId: string, brief: BoundBrief | undefined): void {
  if (brief === undefined) briefByRoom.delete(roomId)
  else briefByRoom.set(roomId, brief)
  emitBrief()
}

export function markRoomBriefInvalid(roomId: string, reason: string): void {
  const cur = briefByRoom.get(roomId)
  if (cur === undefined || cur.invalidReason === reason) return
  briefByRoom.set(roomId, { ...cur, invalidReason: reason })
  emitBrief()
}

export function subscribeRoomBrief(listener: () => void): () => void {
  briefListeners.add(listener)
  return () => { briefListeners.delete(listener) }
}
