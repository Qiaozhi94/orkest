/**
 * F049（FR-001 / FR-002 / FR-003 / design §4）—— 移动端 Room 投影纯函数：白名单、常驻块锚点、单元切分、分页与游标。
 *
 * 只读派生，不新增持久状态，不直接读 `.task_id`（#38）。白名单常量与契约快照 `Mobile*` 键集保持逐项一致（#59）。
 */
import type { Dispatch, ExecutionRef, RoomMessage } from '@qiaozhi/orkest-core-domain'

import type { Rejection } from './dispatch-types.ts'
import { reject } from './rejection.ts'
import type {
  MemberLine, MobileComboSnapshot, MobileDispatch, MobileExecution, MobileMessage,
  RoomFollowFrame, RoomFollowSource, RoomHeader, RoomItems, RoomPage, RoomUnit, RoomUnitKey,
} from './room-follow-types.ts'

export type {
  MemberLine, MobileComboSnapshot, MobileDispatch, MobileExecution, MobileMessage,
  RoomFollowFrame, RoomFollowSource, RoomHeader, RoomItem, RoomItems, RoomPage, RoomUnit, RoomUnitKey,
} from './room-follow-types.ts'

export const ROOM_PAGE_UNITS = 30
export const ROOM_PAGE_MAX_BYTES = 192 * 1024

export const MOBILE_MESSAGE_KEYS = [
  'message_id', 'seq', 'author_participant_id', 'body', 'mentions', 'created_at',
] as const satisfies readonly (keyof MobileMessage)[]

export const MOBILE_DISPATCH_KEYS = [
  'dispatch_id', 'origin', 'source_message_id', 'target_participant_id', 'state', 'mode',
  'created_at', 'confirmed_at', 'submitted_at', 'settled_at', 'recommendation_outcome',
  'failure_code', 'failure_detail', 'failure_acknowledged_at', 'combo_snapshot', 'instruction',
] as const satisfies readonly (keyof MobileDispatch)[]

export const MOBILE_COMBO_SNAPSHOT_KEYS = [
  'combo_label', 'model', 'executor_id',
] as const satisfies readonly (keyof MobileComboSnapshot)[]

export const MOBILE_EXECUTION_KEYS = [
  'execution_id', 'dispatch_id', 'sequence', 'executor_id', 'observed_state',
  'started_at', 'ended_at', 'last_observed_at',
] as const satisfies readonly (keyof MobileExecution)[]

const OPEN_STATES: ReadonlySet<Dispatch['state']> = new Set(['proposed', 'pending_start', 'submitted'])
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/u
const EMPTY_ITEMS: RoomItems = { messages: [], dispatches: [], executions: [] }
const EMPTY_PAGE_ENVELOPE_BYTES = Buffer.byteLength('{"messages":[],"dispatches":[],"executions":[],"hasMore":false}')

const cmpStr = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

export const compareUnitKeys = (a: RoomUnitKey, b: RoomUnitKey): number => cmpStr(a.at, b.at) || cmpStr(a.id, b.id)

const byDispatchOrder = <T extends { readonly created_at: string; readonly dispatch_id: string }>(a: T, b: T): number =>
  cmpStr(a.created_at, b.created_at) || cmpStr(a.dispatch_id, b.dispatch_id)

const byMessageOrder = <T extends { readonly seq: number; readonly message_id: string }>(a: T, b: T): number =>
  (a.seq - b.seq) || cmpStr(a.message_id, b.message_id)

const byExecutionOrder = <T extends { readonly dispatch_id: string; readonly sequence: number }>(a: T, b: T): number =>
  cmpStr(a.dispatch_id, b.dispatch_id) || (a.sequence - b.sequence)

export function pickMobileMessage(m: RoomMessage): MobileMessage {
  return {
    message_id: m.message_id,
    seq: m.seq,
    author_participant_id: m.author_participant_id,
    body: m.body,
    mentions: m.mentions,
    created_at: m.created_at,
  }
}

function pickMobileComboSnapshot(raw: Dispatch['combo_snapshot']): MobileComboSnapshot {
  const { combo_label, model, executor_id } = raw
  return {
    ...(combo_label === undefined ? {} : { combo_label }),
    ...(model === undefined ? {} : { model }),
    ...(executor_id === undefined ? {} : { executor_id }),
  }
}

export function pickMobileDispatch(d: Dispatch): MobileDispatch {
  return {
    dispatch_id: d.dispatch_id,
    origin: d.origin,
    ...(d.source_message_id === undefined ? {} : { source_message_id: d.source_message_id }),
    target_participant_id: d.target_participant_id,
    state: d.state,
    ...(d.mode === undefined ? {} : { mode: d.mode }),
    created_at: d.created_at,
    ...(d.confirmed_at === undefined ? {} : { confirmed_at: d.confirmed_at }),
    ...(d.submitted_at === undefined ? {} : { submitted_at: d.submitted_at }),
    ...(d.settled_at === undefined ? {} : { settled_at: d.settled_at }),
    ...(d.recommendation_outcome === undefined ? {} : { recommendation_outcome: d.recommendation_outcome }),
    ...(d.failure_code === undefined ? {} : { failure_code: d.failure_code }),
    ...(d.failure_detail === undefined ? {} : { failure_detail: d.failure_detail }),
    ...(d.failure_acknowledged_at === undefined ? {} : { failure_acknowledged_at: d.failure_acknowledged_at }),
    combo_snapshot: pickMobileComboSnapshot(d.combo_snapshot),
    ...(d.state === 'proposed' ? { instruction: d.instruction } : {}),
  }
}

export function pickMobileExecution(e: ExecutionRef): MobileExecution {
  return {
    execution_id: e.execution_id,
    dispatch_id: e.dispatch_id,
    sequence: e.sequence,
    executor_id: e.executor_id,
    observed_state: e.observed_state,
    ...(e.started_at === undefined ? {} : { started_at: e.started_at }),
    ...(e.ended_at === undefined ? {} : { ended_at: e.ended_at }),
    last_observed_at: e.last_observed_at,
  }
}

export function encodeRoomCursor(key: RoomUnitKey, roomId: string): string {
  return Buffer.from(JSON.stringify({ at: key.at, id: key.id, room: roomId }), 'utf8').toString('base64url')
}

export function decodeRoomCursor(before: unknown, roomId: string): RoomUnitKey | undefined {
  if (typeof before !== 'string' || before.length === 0 || !BASE64URL_RE.test(before)) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(before, 'base64url').toString('utf8'))
  } catch {
    return undefined
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined
  const obj = parsed as Record<string, unknown>
  const keys = Object.keys(obj)
  if (keys.length !== 3 || !('at' in obj) || !('id' in obj) || !('room' in obj)) return undefined
  if (typeof obj.at !== 'string' || obj.at.length === 0) return undefined
  if (typeof obj.id !== 'string' || obj.id.length === 0) return undefined
  if (obj.room !== roomId) return undefined
  // F049-CODE-009：校验规范 base64url 往返，拒绝残缺尾字符、冗余位或非规范 JSON 空白
  if (encodeRoomCursor({ at: obj.at, id: obj.id }, roomId) !== before) return undefined
  return { at: obj.at, id: obj.id }
}

export function roomHeaderOf(source: RoomFollowSource): RoomHeader {
  if (source.room === null) return { room: null, behaviors: [], outputCount: 0 }
  return {
    room: source.room,
    ...(source.approvalTier === undefined ? {} : { approvalTier: source.approvalTier }),
    behaviors: source.behaviors,
    outputCount: source.outputCount,
    ...(source.closing === undefined ? {} : { closing: source.closing }),
  }
}

function executionsByDispatchOf(executions: readonly ExecutionRef[]): Map<string, ExecutionRef[]> {
  const byDispatch = new Map<string, ExecutionRef[]>()
  for (const e of executions) {
    const list = byDispatch.get(e.dispatch_id)
    if (list === undefined) byDispatch.set(e.dispatch_id, [e])
    else list.push(e)
  }
  for (const list of byDispatch.values()) list.sort((a, b) => a.sequence - b.sequence)
  return byDispatch
}

/** 常驻块：全部未结束派工 + 每类锚点派工（design §4 表），各带最近一次执行。 */
export function roomOpenOf(source: RoomFollowSource): RoomItems {
  if (source.room === null) return EMPTY_ITEMS
  const sorted = [...source.dispatches].sort(byDispatchOrder)
  const execsByDispatch = executionsByDispatchOf(source.executions)
  const agents = new Set(source.participants.filter(p => p.kind === 'agent').map(p => p.participant_id))
  const anchorIds = new Set<string>()
  const latestAny = new Map<string, string>()
  const latestLabel = new Map<string, string>()
  const latestExec = new Map<string, string>()
  const latestModel = new Map<string, string>()
  let latestMode: string | undefined
  let latestSettled: string | undefined

  for (const d of sorted) {
    if (OPEN_STATES.has(d.state)) anchorIds.add(d.dispatch_id)
    if (agents.has(d.target_participant_id)) {
      latestAny.set(d.target_participant_id, d.dispatch_id)
      if (typeof d.combo_snapshot.combo_label === 'string' && d.combo_snapshot.combo_label.length > 0) {
        latestLabel.set(d.target_participant_id, d.dispatch_id)
      }
      if ((execsByDispatch.get(d.dispatch_id)?.length ?? 0) > 0) {
        latestExec.set(d.target_participant_id, d.dispatch_id)
      }
      if (typeof d.combo_snapshot.model === 'string' && d.combo_snapshot.model.length > 0) {
        latestModel.set(d.target_participant_id, d.dispatch_id)
      }
    }
    if (d.mode !== undefined) latestMode = d.dispatch_id
    if (d.settled_at !== undefined && d.submitted_at !== undefined) latestSettled = d.dispatch_id
  }
  for (const map of [latestAny, latestLabel, latestExec, latestModel]) {
    for (const id of map.values()) anchorIds.add(id)
  }
  if (latestMode !== undefined) anchorIds.add(latestMode)
  if (latestSettled !== undefined) anchorIds.add(latestSettled)

  const dispatches: MobileDispatch[] = []
  const executions: MobileExecution[] = []
  for (const d of sorted) {
    if (!anchorIds.has(d.dispatch_id)) continue
    dispatches.push(pickMobileDispatch(d))
    const latest = execsByDispatch.get(d.dispatch_id)?.at(-1)
    if (latest !== undefined) executions.push(pickMobileExecution(latest))
  }
  executions.sort(byExecutionOrder)
  return { messages: [], dispatches, executions }
}

export function buildRoomUnits(source: RoomFollowSource): readonly RoomUnit[] {
  const execsByDispatch = executionsByDispatchOf(source.executions)
  const msgIds = new Set(source.messages.map(m => m.message_id))
  const byMessage = new Map<string, Dispatch[]>()
  const standalone: Dispatch[] = []

  for (const d of source.dispatches) {
    if (d.source_message_id !== undefined && msgIds.has(d.source_message_id)) {
      const list = byMessage.get(d.source_message_id)
      if (list === undefined) byMessage.set(d.source_message_id, [d])
      else list.push(d)
    } else {
      standalone.push(d)
    }
  }

  const units: RoomUnit[] = []
  for (const m of source.messages) {
    const attached = (byMessage.get(m.message_id) ?? []).sort(byDispatchOrder)
    const executions = attached.flatMap(d => (execsByDispatch.get(d.dispatch_id) ?? []).map(pickMobileExecution)).sort(byExecutionOrder)
    units.push({
      anchorKey: `message:${m.message_id}`,
      key: { at: m.created_at, id: m.message_id },
      message: pickMobileMessage(m),
      dispatches: attached.map(pickMobileDispatch),
      executions,
    })
  }
  for (const d of standalone) {
    const executions = (execsByDispatch.get(d.dispatch_id) ?? []).map(pickMobileExecution).sort(byExecutionOrder)
    units.push({
      anchorKey: `dispatch:${d.dispatch_id}`,
      key: { at: d.created_at, id: d.dispatch_id },
      dispatches: [pickMobileDispatch(d)],
      executions,
    })
  }
  return units.sort((a, b) => compareUnitKeys(a.key, b.key))
}

function selectPage(units: readonly RoomUnit[], roomId: string, beforeKey?: RoomUnitKey): { readonly page: RoomPage; readonly lowerBound?: RoomUnitKey } {
  const eligible = beforeKey === undefined ? units : units.filter(u => compareUnitKeys(u.key, beforeKey) < 0)
  const picked: RoomUnit[] = []
  let itemsBytes = 0
  let msgCount = 0
  let dspCount = 0
  let exeCount = 0

  for (let i = eligible.length - 1; i >= 0; i--) {
    const unit = eligible[i]!
    const hasMoreHere = i > 0
    const nextMsgBytes = unit.message === undefined ? 0 : Buffer.byteLength(JSON.stringify(unit.message)) + (msgCount > 0 ? 1 : 0)
    let nextDspBytes = 0
    for (let k = 0; k < unit.dispatches.length; k++) {
      nextDspBytes += Buffer.byteLength(JSON.stringify(unit.dispatches[k])) + (dspCount + k > 0 ? 1 : 0)
    }
    let nextExeBytes = 0
    for (let k = 0; k < unit.executions.length; k++) {
      nextExeBytes += Buffer.byteLength(JSON.stringify(unit.executions[k])) + (exeCount + k > 0 ? 1 : 0)
    }
    const nextItemsBytes = itemsBytes + nextMsgBytes + nextDspBytes + nextExeBytes
    const envelopeBytes = hasMoreHere
      ? Buffer.byteLength(`{"messages":[],"dispatches":[],"executions":[],"hasMore":true,"cursor":${JSON.stringify(encodeRoomCursor(unit.key, roomId))}}`)
      : EMPTY_PAGE_ENVELOPE_BYTES
    const totalBytes = envelopeBytes + nextItemsBytes
    if (picked.length > 0 && (picked.length >= ROOM_PAGE_UNITS || totalBytes > ROOM_PAGE_MAX_BYTES)) break
    picked.push(unit)
    itemsBytes = nextItemsBytes
    if (unit.message !== undefined) msgCount++
    dspCount += unit.dispatches.length
    exeCount += unit.executions.length
  }

  const earliest = picked.at(-1)
  const hasMore = eligible.length > picked.length
  const cursor = hasMore && earliest !== undefined ? encodeRoomCursor(earliest.key, roomId) : undefined
  const messages = picked.flatMap(u => (u.message === undefined ? [] : [u.message])).sort(byMessageOrder)
  const dispatches = picked.flatMap(u => u.dispatches).sort(byDispatchOrder)
  const executions = picked.flatMap(u => u.executions).sort(byExecutionOrder)
  return {
    page: { messages, dispatches, executions, hasMore, ...(cursor === undefined ? {} : { cursor }) },
    ...(earliest === undefined ? {} : { lowerBound: earliest.key }),
  }
}

export function roomPageOf(source: RoomFollowSource, before: unknown): RoomPage | Rejection {
  if (source.room === null) return reject('room_not_found', `会话不存在：${source.roomId}`)
  const beforeKey = decodeRoomCursor(before, source.roomId)
  if (beforeKey === undefined) return reject('invalid_cursor', '分页游标无效')
  return selectPage(buildRoomUnits(source), source.roomId, beforeKey).page
}

export interface RoomSnapshotResult {
  readonly frame: Extract<RoomFollowFrame, { readonly type: 'snapshot' }>
  readonly lowerBound?: RoomUnitKey
  readonly initialUnitAnchors: ReadonlySet<string>
}

export function roomSnapshotOf(source: RoomFollowSource): RoomSnapshotResult {
  const header = roomHeaderOf(source)
  if (source.room === null) {
    return {
      frame: { type: 'snapshot', header, members: [], open: EMPTY_ITEMS, page: { ...EMPTY_ITEMS, hasMore: false } },
      initialUnitAnchors: new Set(),
    }
  }
  const units = buildRoomUnits(source)
  const { page, lowerBound } = selectPage(units, source.roomId)
  const members: MemberLine[] = source.participants.map(participant => ({ participant }))
  return {
    frame: { type: 'snapshot', header, members, open: roomOpenOf(source), page },
    ...(lowerBound === undefined ? {} : { lowerBound }),
    initialUnitAnchors: new Set(units.map(u => u.anchorKey)),
  }
}
