/**
 * T015 — `orkestRooms` 的对外只读面（spec IR-002）。
 *
 * Room / 参与者 / 消息的写入口在 `room-writer.ts`，只在本包内可见、供 `send` 调用；写 owner 仍是
 * orkestRooms（design §4）。
 */
import type { Room, RoomParticipant } from '@qiaozhi/orkest-core-domain'

import type { CoreDeps } from './deps.ts'

export class RoomService {
  private readonly deps: CoreDeps

  constructor(deps: CoreDeps) {
    this.deps = deps
  }

  getRoom(roomId: string): Room | undefined {
    return this.deps.store.get('rooms', roomId)
  }

  /** 该 Room 的参与者，按加入时间排序。 */
  listParticipants(roomId: string): readonly RoomParticipant[] {
    return this.deps.store.list('participants')
      .filter(p => p.room_id === roomId)
      .sort((a, b) => (a.joined_at === b.joined_at ? (a.participant_id < b.participant_id ? -1 : 1) : a.joined_at < b.joined_at ? -1 : 1))
  }
}
