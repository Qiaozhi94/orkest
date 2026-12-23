/**
 * F049（FR-004 / NFR-002 / design §5）—— `followRoom` 的单流内存跟踪器。
 *
 * 首帧推 snapshot，记下窗口下界 `L`、订阅时已有单元锚点集 `U0` 与已发条目表 `sent`；
 * 后续每轮算 `want = 常驻块 ∪ {key >= L} ∪ {锚点不在 U0} ∪ {sent}`，逐条比对并只推变化。
 * 若 `sent` 里有条目从源记录消失（记录损坏读成不存在），改推一帧新 snapshot 重置状态。
 */
import {
  buildRoomUnits,
  compareUnitKeys,
  pickMobileDispatch,
  pickMobileExecution,
  pickMobileMessage,
  roomHeaderOf,
  roomOpenOf,
  roomSnapshotOf,
} from './room-follow.ts'
import type { RoomFollowFrame, RoomFollowSource, RoomItem, RoomUnitKey } from './room-follow-types.ts'

function allProjectedItemsOf(source: RoomFollowSource): Map<string, RoomItem> {
  const map = new Map<string, RoomItem>()
  if (source.room === null) return map
  for (const participant of source.participants) {
    map.set(`member:${participant.participant_id}`, { kind: 'member', participant })
  }
  for (const m of source.messages) {
    map.set(`message:${m.message_id}`, { kind: 'message', ...pickMobileMessage(m) })
  }
  for (const d of source.dispatches) {
    map.set(`dispatch:${d.dispatch_id}`, { kind: 'dispatch', ...pickMobileDispatch(d) })
  }
  for (const e of source.executions) {
    map.set(`execution:${e.execution_id}`, { kind: 'execution', ...pickMobileExecution(e) })
  }
  return map
}

export class RoomFollowTracker {
  private initialized = false
  private lastHeaderJson = ''
  private lowerBound: RoomUnitKey | undefined
  private initialUnitAnchors: ReadonlySet<string> = new Set()
  private sent = new Map<string, string>()

  step(source: RoomFollowSource): RoomFollowFrame | undefined {
    if (!this.initialized) return this.#emitSnapshot(source)

    const all = allProjectedItemsOf(source)
    for (const key of this.sent.keys()) {
      if (!all.has(key)) return this.#emitSnapshot(source)
    }

    const wantKeys = new Set<string>()
    if (source.room !== null) {
      for (const participant of source.participants) wantKeys.add(`member:${participant.participant_id}`)
      const open = roomOpenOf(source)
      for (const d of open.dispatches) wantKeys.add(`dispatch:${d.dispatch_id}`)
      for (const e of open.executions) wantKeys.add(`execution:${e.execution_id}`)

      for (const u of buildRoomUnits(source)) {
        const inWindow = this.lowerBound === undefined
          || compareUnitKeys(u.key, this.lowerBound) >= 0
          || !this.initialUnitAnchors.has(u.anchorKey)
        if (!inWindow) continue
        if (u.message !== undefined) wantKeys.add(`message:${u.message.message_id}`)
        for (const d of u.dispatches) wantKeys.add(`dispatch:${d.dispatch_id}`)
        for (const e of u.executions) wantKeys.add(`execution:${e.execution_id}`)
      }
    }
    for (const key of this.sent.keys()) wantKeys.add(key)

    const upserts: RoomItem[] = []
    for (const key of wantKeys) {
      const item = all.get(key)
      if (item === undefined) continue
      const json = JSON.stringify(item)
      if (this.sent.get(key) !== json) {
        this.sent.set(key, json)
        upserts.push(item)
      }
    }

    const header = roomHeaderOf(source)
    const headerJson = JSON.stringify(header)
    const headerChanged = headerJson !== this.lastHeaderJson
    if (headerChanged) this.lastHeaderJson = headerJson

    if (!headerChanged && upserts.length === 0) return undefined
    return { type: 'delta', ...(headerChanged ? { header } : {}), upserts }
  }

  #emitSnapshot(source: RoomFollowSource): Extract<RoomFollowFrame, { readonly type: 'snapshot' }> {
    const snap = roomSnapshotOf(source)
    this.initialized = true
    this.lowerBound = snap.lowerBound
    this.initialUnitAnchors = snap.initialUnitAnchors
    this.lastHeaderJson = JSON.stringify(snap.frame.header)
    this.sent = new Map()
    for (const m of snap.frame.members) {
      this.sent.set(`member:${m.participant.participant_id}`, JSON.stringify({ kind: 'member', ...m }))
    }
    for (const group of [snap.frame.open, snap.frame.page]) {
      for (const m of group.messages) this.sent.set(`message:${m.message_id}`, JSON.stringify({ kind: 'message', ...m }))
      for (const d of group.dispatches) this.sent.set(`dispatch:${d.dispatch_id}`, JSON.stringify({ kind: 'dispatch', ...d }))
      for (const e of group.executions) this.sent.set(`execution:${e.execution_id}`, JSON.stringify({ kind: 'execution', ...e }))
    }
    return snap.frame
  }
}
