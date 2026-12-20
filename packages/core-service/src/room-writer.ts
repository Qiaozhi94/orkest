/**
 * T015 — Room 的包内写入口（参与者与消息；spec FR-002 / FR-003 / DR-003）。
 *
 * 不在包的公开导出里：只有 `send`（orkestDispatch）经它写，写 owner 仍是 orkestRooms。
 * 全部写入都「已有就返回、没有才写」：id 确定性派生，重试与崩溃重放不会产生第二条、也不会改写历史。
 */
import { bodyDigestOf, defaultMemberIdOf, numberedMemberIdOf, reviewerMemberIdOf, userParticipantIdOf } from '@qiaozhi/orkest-core-domain'
import type { Room, RoomMessage, RoomParticipant } from '@qiaozhi/orkest-core-domain'
import type { CoreRecordOf, CoreStore, CoreTable } from '@qiaozhi/orkest-core-storage'

import type { CoreDeps } from './deps.ts'
import { serializeRoomWrite } from './task-writes.ts'

/** 记录已存在就原样返回，不存在才写入（幂等重放的基本动作）。 */
export async function putIfAbsent<T extends CoreTable>(store: CoreStore, table: T, key: string, record: CoreRecordOf<T>): Promise<CoreRecordOf<T>> {
  const found = store.get(table, key)
  if (found !== undefined) return found
  await store.put(table, record)
  return record
}

/** 用户参与者：随 Room 创建，id = H(room_id, 'user')（FR-002）。 */
export async function ensureUserParticipant(deps: Pick<CoreDeps, 'store' | 'now'>, roomId: string): Promise<RoomParticipant> {
  const id = userParticipantIdOf(roomId)
  return putIfAbsent(deps.store, 'participants', id, { participant_id: id, room_id: roomId, kind: 'user', state: 'active', joined_at: deps.now() })
}

export class RoomWriter {
  private readonly deps: CoreDeps

  constructor(deps: CoreDeps) {
    this.deps = deps
  }

  private requireRoom(roomId: string): void {
    if (this.deps.store.get('rooms', roomId) === undefined) throw new Error(`room "${roomId}" not found`)
  }

  /** 组合的默认成员：id = H(room_id, combo_ref, 'default')，同组合再次 @ 复用（FR-002）。 */
  async ensureDefaultMember(roomId: string, comboRef: string): Promise<RoomParticipant> {
    this.requireRoom(roomId)
    const id = defaultMemberIdOf(roomId, comboRef)
    return putIfAbsent(this.deps.store, 'participants', id, {
      participant_id: id, room_id: roomId, kind: 'agent', combo_ref: comboRef, role: 'default', state: 'active', joined_at: this.deps.now(),
    })
  }

  /** F062：开发轨专职检视成员，id = H(room_id, combo_ref, 'reviewer')，同组合多轮检视复用并与默认成员隔离。 */
  async ensureReviewerMember(roomId: string, comboRef: string): Promise<RoomParticipant> {
    this.requireRoom(roomId)
    const id = reviewerMemberIdOf(roomId, comboRef)
    return putIfAbsent(this.deps.store, 'participants', id, {
      participant_id: id, room_id: roomId, kind: 'agent', combo_ref: comboRef, role: 'reviewer', state: 'active', joined_at: this.deps.now(),
    })
  }

  /**
   * F004 / F016：测试轨检视 / 执行 / 历史调研的同组合编号成员，id = H(room_id, combo_ref, 本条消息 id)——每条消息一个新参与者。
   * 显示序号 `#n` 在渲染时派生，不存（design DQ-004）。
   */
  async ensureNumberedMember(roomId: string, comboRef: string, sourceMessageId: string): Promise<RoomParticipant> {
    this.requireRoom(roomId)
    const id = numberedMemberIdOf(roomId, comboRef, sourceMessageId)
    return putIfAbsent(this.deps.store, 'participants', id, {
      participant_id: id, room_id: roomId, kind: 'agent', combo_ref: comboRef, role: 'numbered', state: 'active', joined_at: this.deps.now(),
    })
  }

  /**
   * F005：Room 的协调载体覆盖（`coordinator_combo_ref`，F003 schema 已有该字段）；null = 清除。Room 的写 owner 仍是 orkestRooms，
   * orkestCoordinator 经这里写（design §4，DOC-078）。F011（DOC-019）：在 Room 链内现读现写，与结束 / 转换 / 重命名不互相覆盖。
   */
  async setCoordinatorCarrier(roomId: string, comboRef: string | null): Promise<Room> {
    return serializeRoomWrite(this.deps.store, roomId, async () => {
      const room = this.deps.store.get('rooms', roomId)
      if (room === undefined) throw new Error(`room "${roomId}" not found`)
      const { coordinator_combo_ref: _previous, ...rest } = room
      const next: Room = comboRef === null ? rest : { ...rest, coordinator_combo_ref: comboRef }
      await this.deps.store.put('rooms', next)
      return next
    })
  }

  /** 追加一条用户消息：seq = 该 Room 最大 seq + 1；同一消息 id 重放返回已写记录。 */
  async appendMessage(input: { roomId: string; messageId: string; replyTo?: RoomMessage['reply_to']; body: string; mentions: readonly string[] }): Promise<RoomMessage> {
    this.requireRoom(input.roomId)
    const found = this.deps.store.get('messages', input.messageId)
    if (found !== undefined) return found
    const message: RoomMessage = {
      message_id: input.messageId,
      room_id: input.roomId,
      seq: this.deps.store.nextMessageSeq(input.roomId),
      author_participant_id: userParticipantIdOf(input.roomId),
      body: input.body,
      mentions: [...input.mentions],
      body_digest: bodyDigestOf(input.body),
      ...(input.replyTo === undefined ? {} : { reply_to: input.replyTo }),
      created_at: this.deps.now(),
    }
    await this.deps.store.put('messages', message)
    return message
  }
}
