/**
 * F011 — 有效任务（spec `FR-013`；design §2「有效任务」、§3 消费方清单；用户 2026-10-12 裁决：不回写）。
 *
 * 有效任务 = 记录所在 Room **现在**属于的任务；没有则按该 Room 自身取范围。派工、协调调用、工作区快照上的 `task_id`
 * 是创建时快照，只作审计——独立会话转成任务后，独立期记录的快照仍为空，按它取数会让旧推荐不过期、提醒不消失、
 * 装配漏掉独立期回答、旧推荐按标准档交付（静默失效清单「有效任务」条）。一切按任务取数与判范围都经这里。
 */

export interface RoomTaskRef {
  readonly room_id: string
  readonly task_id?: string
}

/** Room id → 现属任务。接受 Room 列表（快照 / `store.list('rooms')`）或预建索引。 */
export type RoomTaskLookup = readonly RoomTaskRef[] | ReadonlyMap<string, string | undefined>

const built = new WeakMap<readonly RoomTaskRef[], { readonly size: number; readonly index: ReadonlyMap<string, string | undefined> }>()

/** 预建索引（循环里反复解析时用）。同一个列表对象只建一次。 */
export function roomTaskIndexOf(rooms: RoomTaskLookup): ReadonlyMap<string, string | undefined> {
  if (!Array.isArray(rooms)) return rooms as ReadonlyMap<string, string | undefined>
  const list = rooms as readonly RoomTaskRef[]
  const hit = built.get(list)
  if (hit !== undefined && hit.size === list.length) return hit.index
  const index = new Map(list.map(r => [r.room_id, r.task_id]))
  built.set(list, { size: list.length, index })
  return index
}

/** 记录（任何带 `room_id` 的）的有效任务；Room 不存在按无任务。**不读**记录自身的 `task_id`。 */
export function effectiveTaskOf(x: { readonly room_id: string }, rooms: RoomTaskLookup): string | undefined {
  return roomTaskIndexOf(rooms).get(x.room_id)
}

/** 范围键：有效任务 `task:<id>`；无任务 `room:<room_id>`。 */
export function scopeKeyOf(x: { readonly room_id: string }, rooms: RoomTaskLookup): string {
  const task = effectiveTaskOf(x, rooms)
  return task === undefined ? `room:${x.room_id}` : `task:${task}`
}
