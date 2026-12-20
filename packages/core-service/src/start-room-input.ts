/**
 * F011 / F038 / F053 —— `startRoom` 的入参：形状、业务边界上的形状校验，以及建 Room 与派工两部分的拆分。
 * 从 `room-lifecycle.ts` 拆出（文件行数上限）；`RoomLifecycle.startRoom` 先调 {@link startRoomInputRejection}，再进派工队列。
 */
import { APPROVAL_TIERS, WORK_MODES, sendOperationIdOf } from '@qiaozhi/orkest-core-domain'
import type { ApprovalTier, Room, WorkMode } from '@qiaozhi/orkest-core-domain'
import type { CoreStore } from '@qiaozhi/orkest-core-storage'

import type { Mention, Rejection, SendInput } from './dispatch-types.ts'
import { reject } from './rejection.ts'
import type { SendIntent } from './send.ts'

/** F053：任务内新会话带项目时的拒绝文案。 */
export const ROOM_PROJECT_IN_TASK = '任务内的新会话跟随任务的项目，不能另选'

export interface StartRoomInput {
  readonly taskId?: string
  readonly body: string
  readonly mentions: readonly Mention[]
  readonly mode?: WorkMode
  readonly clientMessageId: string
  readonly idempotencyKey: string
  // F038（IR-002 / DR-004）：独立会话的审批档；带 `taskId` 时忽略（任务档为准）。
  readonly approvalTier?: ApprovalTier
  /** F053（FR-001 / IR-001）：独立会话的项目；建立时写进 `Room.project_id`、此后不改。任务内会话带它即 `invalid_input`（跟随任务）。 */
  readonly projectId?: string
  // F011-CODE-003：首条派工与普通发送同一套派工字段（输入框的范围覆盖、检视对象、粘贴标记、归入实例），原样交给预检与 send。
  readonly override?: SendInput['override']
  readonly subjectDispatchId?: string
  readonly subjectPaths?: readonly string[]
  readonly pasteMarks?: SendInput['pasteMarks']
  readonly comboInstanceId?: string
}

/** 首派默认行为在发送意图中冻结。同键重试时，既有会话后来切换行为也不改变指纹。 */
export function startRoomModeOf(store: Pick<CoreStore, 'get' | 'list'>, input: StartRoomInput, roomId: string, defaultMode: (room: Room) => WorkMode): WorkMode {
  if (input.mode !== undefined) return input.mode
  if (input.taskId === undefined) return 'discuss'
  const send = store.get('operations', sendOperationIdOf(roomId, input.clientMessageId))
  const fields = (send?.intent as SendIntent | undefined)?.dispatchFields
  if (fields?.mode_source === 'default' && fields.mode !== undefined) return fields.mode
  const sibling = store.list('rooms').find(r => r.task_id === input.taskId && r.room_id !== roomId)
  return sibling === undefined ? 'implement' : defaultMode(sibling)
}

/** startRoom 入参里属于派工的字段（其余是建 Room 的）。 */
export function dispatchExtrasOf(input: StartRoomInput): Pick<SendInput, 'override' | 'subjectDispatchId' | 'subjectPaths' | 'pasteMarks' | 'comboInstanceId'> {
  return {
    ...(input.override === undefined ? {} : { override: input.override }),
    ...(input.subjectDispatchId === undefined ? {} : { subjectDispatchId: input.subjectDispatchId }),
    ...(input.subjectPaths === undefined ? {} : { subjectPaths: input.subjectPaths }),
    ...(input.pasteMarks === undefined ? {} : { pasteMarks: input.pasteMarks }),
    ...(input.comboInstanceId === undefined ? {} : { comboInstanceId: input.comboInstanceId }),
  }
}

export const titleOf = (body: string): string => (body.split('\n').find(l => l.trim() !== '') ?? '').trim().slice(0, 80)

/** Remote 入参不经类型检查：先在业务边界校验形状（零写入）。F053 IR-001：任务内会话跟随任务的项目，带项目即拒绝。 */
export function startRoomInputRejection(input: StartRoomInput): Rejection | undefined {
  if (!Array.isArray(input.mentions) || input.mentions.length === 0) return reject('no_mention', '先 @ 一个执行组合')
  if (typeof input.body !== 'string' || input.body.trim() === '') return reject('invalid_input', '消息不能为空')
  if (input.mode !== undefined && !(WORK_MODES as readonly string[]).includes(input.mode)) return reject('invalid_input', `未知的行为：${String(input.mode)}`)
  if (input.taskId === undefined && input.approvalTier !== undefined && !(APPROVAL_TIERS as readonly string[]).includes(input.approvalTier)) return reject('invalid_input', `未知的审批档：${String(input.approvalTier)}`)
  if (input.projectId !== undefined && typeof input.projectId !== 'string') return reject('invalid_input', 'projectId 必须是字符串')
  if (input.projectId !== undefined && input.taskId !== undefined) return reject('invalid_input', ROOM_PROJECT_IN_TASK)
  return undefined
}
