/**
 * F049（design §4）—— 移动端 Room 投影的边界类型（帧、头部、常驻块、页、白名单条目与派生源）。
 */
import type { ApprovalTier, Dispatch, ExecutionRef, Room, RoomMessage, RoomParticipant } from '@qiaozhi/orkest-core-domain'

import type { BehaviorView, RoomView } from './types.ts'

export interface MobileMessage {
  readonly message_id: string
  readonly seq: number
  readonly author_participant_id: string
  readonly body: string
  readonly mentions: readonly string[]
  readonly created_at: string
}

export interface MobileComboSnapshot {
  readonly combo_label?: string
  readonly model?: string
  readonly executor_id?: string
}

export interface MobileDispatch {
  readonly dispatch_id: string
  readonly origin: Dispatch['origin']
  readonly source_message_id?: string
  readonly target_participant_id: string
  readonly state: Dispatch['state']
  readonly mode?: NonNullable<Dispatch['mode']>
  readonly created_at: string
  readonly confirmed_at?: string
  readonly submitted_at?: string
  readonly settled_at?: string
  readonly recommendation_outcome?: NonNullable<Dispatch['recommendation_outcome']>
  readonly failure_code?: NonNullable<Dispatch['failure_code']>
  readonly failure_detail?: string
  readonly failure_acknowledged_at?: string
  readonly combo_snapshot: MobileComboSnapshot
  /** 只在 `state === 'proposed'` 时下发。 */
  readonly instruction?: string
}

export interface MobileExecution {
  readonly execution_id: string
  readonly dispatch_id: string
  readonly sequence: number
  readonly executor_id: string
  readonly observed_state: ExecutionRef['observed_state']
  readonly started_at?: string
  readonly ended_at?: string
  readonly last_observed_at: string
}

export interface RoomHeader {
  readonly room: Room | null
  readonly approvalTier?: ApprovalTier
  readonly behaviors: readonly BehaviorView[]
  readonly outputCount: number
  readonly closing?: RoomView['closing']
}

export interface MemberLine {
  readonly participant: RoomParticipant
}

export interface RoomItems {
  readonly messages: readonly MobileMessage[]
  readonly dispatches: readonly MobileDispatch[]
  readonly executions: readonly MobileExecution[]
}

export interface RoomPage extends RoomItems {
  readonly hasMore: boolean
  readonly cursor?: string
}

export type RoomItem =
  | ({ readonly kind: 'message' } & MobileMessage)
  | ({ readonly kind: 'dispatch' } & MobileDispatch)
  | ({ readonly kind: 'execution' } & MobileExecution)
  | ({ readonly kind: 'member' } & MemberLine)

export type RoomFollowFrame =
  | {
      readonly type: 'snapshot'
      readonly header: RoomHeader
      readonly members: readonly MemberLine[]
      readonly open: RoomItems
      readonly page: RoomPage
    }
  | {
      readonly type: 'delta'
      readonly header?: RoomHeader
      readonly upserts: readonly RoomItem[]
    }

/** 投影所需的一次性只读快照，由 `roomView` 同一组派生函数产出（不直接读 `.task_id`，#38）。 */
export interface RoomFollowSource {
  readonly roomId: string
  readonly room: Room | null
  readonly approvalTier?: ApprovalTier
  readonly behaviors: readonly BehaviorView[]
  readonly outputCount: number
  readonly closing?: RoomView['closing']
  readonly participants: readonly RoomParticipant[]
  readonly messages: readonly RoomMessage[]
  readonly dispatches: readonly Dispatch[]
  readonly executions: readonly ExecutionRef[]
}

export interface RoomUnitKey {
  readonly at: string
  readonly id: string
}

export interface RoomUnit {
  readonly anchorKey: string
  readonly key: RoomUnitKey
  readonly message?: MobileMessage
  readonly dispatches: readonly MobileDispatch[]
  readonly executions: readonly MobileExecution[]
}
