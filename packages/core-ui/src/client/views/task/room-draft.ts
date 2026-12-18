/**
 * F011 T026（`FR-005`、`FR-003` 惰性创建）——任务内「＋ 新会话」的草稿：发出首条消息之前不建任何记录。
 * 输入框照常用（同一个 Composer）：给它一个空的会话视图，发送改走 `orkestRooms.startRoom`（带 taskId，幂等键取客户端消息 id，
 * 同一条消息重发命中同一个会话），成功后切到新会话；预览借同任务的一个已有会话（同一有效任务的装配范围）。
 * @module @qiaozhi/orkest-core-ui/client/views/task/room-draft
 */
import type { RoomView, SendInput } from '@qiaozhi/orkest-core-service/types'

import type { CoreApi } from '../../data/api.ts'
import { isRejection } from '../../data/api.ts'
import type { WorkbenchStore } from '../../data/store.ts'
import { composerLockOf } from './lifecycle-model.ts'
import type { ComposerLock } from './lifecycle-model.ts'

/** 草稿的占位会话 id 前缀（只在本页，不进 Core）。 */
export const DRAFT_ROOM_ID = '__draft_room'

/** F056-CODE-005：按任务隔离未创建新会话的草稿室键，防止任务 A 的新会话草稿串入任务 B。 */
export const draftRoomKeyOf = (taskId: string): string => `${DRAFT_ROOM_ID}:${taskId}`

/**
 * 空会话视图：没有成员、消息、派工（成员选择只列执行组合，推荐草稿不出现）。行为组合实例**保留**：实例按任务范围派生，新会话首派
 * 同样要选归入哪个（F011-CODE-003：清空后输入框不给选择，服务端须选时只能拒绝）。
 */
export function draftViewOf(view: RoomView): RoomView {
  return {
    ...view, room: null, participants: [], messages: [], dispatches: [], executions: [], timeline: [], attention: [], coordinatorCalls: [],
    acceptanceReports: [], outputs: [], lifecycleEvents: [],
  }
}

/** 输入框发送里属于派工的字段（startRoom 原样带上，F011-CODE-003）。 */
export function dispatchFieldsOf(input: SendInput): Pick<SendInput, 'override' | 'subjectDispatchId' | 'subjectPaths' | 'pasteMarks' | 'comboInstanceId'> {
  return {
    ...(input.override === undefined ? {} : { override: input.override }),
    ...(input.subjectDispatchId === undefined ? {} : { subjectDispatchId: input.subjectDispatchId }),
    ...(input.subjectPaths === undefined ? {} : { subjectPaths: input.subjectPaths }),
    ...(input.pasteMarks === undefined ? {} : { pasteMarks: input.pasteMarks }),
    ...(input.comboInstanceId === undefined ? {} : { comboInstanceId: input.comboInstanceId }),
  }
}

/** 草稿的 store 适配：发送 → startRoom（成功即切过去），预览 → 借同任务的会话。其余照原 store。 */
export function draftStoreOf(store: WorkbenchStore, api: Pick<CoreApi, 'startRoom'>, taskId: string, siblingRoomId: string, onCreated: (roomId: string) => void): WorkbenchStore {
  return {
    ...store,
    previewContext: input => store.previewContext({ ...input, roomId: siblingRoomId }),
    async send(input) {
      const r = await api.startRoom({
        taskId, body: input.body, mentions: input.mentions, ...(input.mode === undefined ? {} : { mode: input.mode }), ...dispatchFieldsOf(input),
        clientMessageId: input.clientMessageId, idempotencyKey: `room:${input.clientMessageId}`,
      })
      if (isRejection(r)) return r
      // 首派被拒（会话已建、消息未发）：留在草稿，原样重发命中同一会话（同键幂等）。
      if (r.send.ok) onCreated(r.room.room_id)
      return r.send
    },
  }
}

/**
 * 输入框区的只读闸（F038-CODE-038）：草稿（任务内「＋ 新会话」）只受**任务级**闸约束（正在关闭 / 任务已关闭 / 已归档）——
 * 所选会话已结束（room_ended）不拦新建：任务里的会话全部结束后仍要能开新会话。普通输入框照旧（含 room_ended）。
 */
export function screenLockOf(view: RoomView, roomDraft: boolean): ComposerLock | undefined {
  return composerLockOf(roomDraft ? draftViewOf(view) : view)
}
