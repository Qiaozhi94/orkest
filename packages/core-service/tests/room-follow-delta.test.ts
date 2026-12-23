/**
 * F049 T012（AC-003 / FR-004 / NFR-002 / IR-001 / #25）—— 增量推送、重放一致性（独立判定）与取消信号。
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { Dispatch, ExecutionRef, Room, RoomMessage, RoomParticipant } from '@qiaozhi/orkest-core-domain'
import type { RoomFollowFrame, RoomFollowSource, RoomHeader, RoomItem, RoomUnitKey } from '../src/room-follow.ts'
import { RoomFollowTracker } from '../src/room-follow-stream.ts'
import { createCoreFacade } from '../src/wiring.ts'
import { coreFixture } from './support/core.ts'
import { FakeExecutors } from './support/fake-executors.ts'
import { fakeScratch } from './support/fake-scratch.ts'

const T = (sec: number): string => new Date(Date.UTC(2026, 8, 23, 10, 0, sec)).toISOString()

function makeRoom(roomId = 'room_d', title = '增量测试'): Room {
  return { room_id: roomId, title, state: 'active', created_at: T(0) }
}

function makeParticipant(id: string, kind: 'user' | 'agent', roomId = 'room_d'): RoomParticipant {
  return { participant_id: id, room_id: roomId, kind, state: 'active', joined_at: T(0), ...(kind === 'agent' ? { combo_ref: 'codex:m1' } : {}) }
}

function makeMsg(seq: number, sec = seq * 10, body = `msg-${seq}`, roomId = 'room_d'): RoomMessage {
  return {
    message_id: `msg_${String(seq).padStart(4, '0')}`,
    room_id: roomId,
    seq,
    author_participant_id: 'par_u',
    body,
    mentions: ['par_a1'],
    body_digest: `sha256:m_${seq}`,
    created_at: T(sec),
  }
}

function makeDsp(id: string, sec: number, overrides: Partial<Dispatch> = {}): Dispatch {
  return {
    dispatch_id: id,
    room_id: 'room_d',
    origin: 'user',
    target_participant_id: 'par_a1',
    combo_snapshot: { combo_label: 'Codex', model: 'm1', executor_id: 'codex' },
    instruction: 'inst',
    context_sources: [],
    adoption: 'pending',
    state: 'submitted',
    idempotency_key: `idem_${id}`,
    created_at: T(sec),
    submitted_at: T(sec + 1),
    ...overrides,
  }
}

function makeExec(id: string, dispatchId: string, sequence: number, overrides: Partial<ExecutionRef> = {}): ExecutionRef {
  return {
    execution_id: id,
    dispatch_id: dispatchId,
    sequence,
    executor_id: 'codex',
    runtime_id: 'local',
    executor_session_id: `ses_${id}`,
    observed_state: 'running',
    cold_start: true,
    started_at: T(1),
    last_observed_at: T(2),
    ...overrides,
  }
}

/** 独立于实现的重放状态与键提取。 */
function itemKeyOf(item: RoomItem): string {
  switch (item.kind) {
    case 'member': return `member:${item.participant.participant_id}`
    case 'message': return `message:${item.message_id}`
    case 'dispatch': return `dispatch:${item.dispatch_id}`
    case 'execution': return `execution:${item.execution_id}`
  }
}

interface ReplayState {
  header: RoomHeader | undefined
  items: Map<string, RoomItem>
}

function applyFrame(state: ReplayState, frame: RoomFollowFrame): void {
  if (frame.type === 'snapshot') {
    state.header = frame.header
    state.items = new Map()
    for (const m of frame.members) state.items.set(`member:${m.participant.participant_id}`, { kind: 'member', ...m })
    for (const group of [frame.open, frame.page]) {
      for (const m of group.messages) state.items.set(`message:${m.message_id}`, { kind: 'message', ...m })
      for (const d of group.dispatches) state.items.set(`dispatch:${d.dispatch_id}`, { kind: 'dispatch', ...d })
      for (const e of group.executions) state.items.set(`execution:${e.execution_id}`, { kind: 'execution', ...e })
    }
    return
  }
  if (frame.header !== undefined) state.header = frame.header
  for (const item of frame.upserts) {
    state.items.set(itemKeyOf(item), item)
  }
}

const SCHEMA_PATH = resolve(dirname(fileURLToPath(import.meta.url)), '../../../tests/fixtures/mobile-contract/schema.json')
const CONTRACT_DEFS = (JSON.parse(readFileSync(SCHEMA_PATH, 'utf8')) as { $defs: Record<string, { properties: Record<string, unknown> }> }).$defs
const CONTRACT_MSG_KEYS = Object.keys(CONTRACT_DEFS.MobileMessage!.properties)
const CONTRACT_DSP_KEYS = Object.keys(CONTRACT_DEFS.MobileDispatch!.properties)
const CONTRACT_COMBO_KEYS = Object.keys(CONTRACT_DEFS.MobileComboSnapshot!.properties)
const CONTRACT_EXE_KEYS = Object.keys(CONTRACT_DEFS.MobileExecution!.properties)
const ORACLE_PAGE_LIMIT = 30
const ORACLE_PAGE_MAX_BYTES = 192 * 1024
const ORACLE_OPEN_STATES = new Set(['proposed', 'pending_start', 'submitted'])

function pickKeys(obj: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const k of keys) {
    if (obj[k] !== undefined) out[k] = obj[k]
  }
  return out
}

function oracleCompareKeys(a: RoomUnitKey, b: RoomUnitKey): number {
  if (a.at !== b.at) return a.at < b.at ? -1 : 1
  if (a.id !== b.id) return a.id < b.id ? -1 : 1
  return 0
}

function oracleHeaderOf(source: RoomFollowSource): RoomHeader {
  if (source.room === null) return { room: null, behaviors: [], outputCount: 0 }
  return {
    room: source.room,
    ...(source.approvalTier === undefined ? {} : { approvalTier: source.approvalTier }),
    behaviors: source.behaviors,
    outputCount: source.outputCount,
    ...(source.closing === undefined ? {} : { closing: source.closing }),
  }
}

/** 从原始记录按契约快照 schema.json 的 Mobile* 键集独立裁剪，不调用生产 pickMobile*（F049-CODE-008）。 */
function fullWhitelistMap(source: RoomFollowSource): Map<string, RoomItem> {
  const map = new Map<string, RoomItem>()
  if (source.room === null) return map
  for (const p of source.participants) map.set(`member:${p.participant_id}`, { kind: 'member', participant: p })
  for (const m of source.messages) {
    map.set(`message:${m.message_id}`, { kind: 'message', ...pickKeys(m as unknown as Record<string, unknown>, CONTRACT_MSG_KEYS) } as RoomItem)
  }
  for (const d of source.dispatches) {
    const raw = pickKeys(d as unknown as Record<string, unknown>, CONTRACT_DSP_KEYS)
    if (d.state !== 'proposed') delete raw.instruction
    if (d.combo_snapshot !== undefined) {
      raw.combo_snapshot = pickKeys(d.combo_snapshot as unknown as Record<string, unknown>, CONTRACT_COMBO_KEYS)
    }
    map.set(`dispatch:${d.dispatch_id}`, { kind: 'dispatch', ...raw } as RoomItem)
  }
  for (const e of source.executions) {
    map.set(`execution:${e.execution_id}`, { kind: 'execution', ...pickKeys(e as unknown as Record<string, unknown>, CONTRACT_EXE_KEYS) } as RoomItem)
  }
  return map
}

interface OracleUnit {
  readonly key: RoomUnitKey
  readonly anchorKey: string
  readonly itemKeys: readonly string[]
  readonly msgsJson: readonly unknown[]
  readonly dspsJson: readonly unknown[]
  readonly exsJson: readonly unknown[]
}

function oracleBuildUnits(source: RoomFollowSource, full: Map<string, RoomItem>): OracleUnit[] {
  if (source.room === null) return []
  const msgIds = new Set(source.messages.map(m => m.message_id))
  const sortedDsps = [...source.dispatches].sort((a, b) => (a.created_at !== b.created_at ? (a.created_at < b.created_at ? -1 : 1) : (a.dispatch_id < b.dispatch_id ? -1 : 1)))
  const exsByDsp = new Map<string, ExecutionRef[]>()
  for (const e of source.executions) {
    const list = exsByDsp.get(e.dispatch_id)
    if (list === undefined) exsByDsp.set(e.dispatch_id, [e])
    else list.push(e)
  }
  for (const list of exsByDsp.values()) list.sort((a, b) => a.sequence - b.sequence)

  const dspsByMsg = new Map<string, Dispatch[]>()
  const standalone: Dispatch[] = []
  for (const d of sortedDsps) {
    if (d.source_message_id !== undefined && msgIds.has(d.source_message_id)) {
      const list = dspsByMsg.get(d.source_message_id)
      if (list === undefined) dspsByMsg.set(d.source_message_id, [d])
      else list.push(d)
    } else {
      standalone.push(d)
    }
  }

  const units: OracleUnit[] = []
  const pushUnit = (key: RoomUnitKey, anchorKey: string, m: RoomMessage | undefined, dsps: readonly Dispatch[]) => {
    const itemKeys: string[] = []
    const msgsJson: unknown[] = []
    const dspsJson: unknown[] = []
    const exsJson: unknown[] = []
    if (m !== undefined) {
      const k = `message:${m.message_id}`
      itemKeys.push(k)
      const { kind: _k, ...rest } = full.get(k)! as unknown as Record<string, unknown>
      msgsJson.push(rest)
    }
    for (const d of dsps) {
      const dk = `dispatch:${d.dispatch_id}`
      itemKeys.push(dk)
      const { kind: _k, ...dRest } = full.get(dk)! as unknown as Record<string, unknown>
      dspsJson.push(dRest)
      for (const e of exsByDsp.get(d.dispatch_id) ?? []) {
        const ek = `execution:${e.execution_id}`
        itemKeys.push(ek)
        const { kind: _ek, ...eRest } = full.get(ek)! as unknown as Record<string, unknown>
        exsJson.push(eRest)
      }
    }
    units.push({ key, anchorKey, itemKeys, msgsJson, dspsJson, exsJson })
  }

  for (const m of source.messages) {
    pushUnit({ at: m.created_at, id: m.message_id }, `message:${m.message_id}`, m, dspsByMsg.get(m.message_id) ?? [])
  }
  for (const d of standalone) {
    pushUnit({ at: d.created_at, id: d.dispatch_id }, `dispatch:${d.dispatch_id}`, undefined, [d])
  }
  units.sort((a, b) => oracleCompareKeys(b.key, a.key))
  return units
}

function oracleOpenKeys(source: RoomFollowSource): Set<string> {
  const keys = new Set<string>()
  if (source.room === null) return keys
  const sorted = [...source.dispatches].sort((a, b) => (a.created_at !== b.created_at ? (a.created_at < b.created_at ? -1 : 1) : (a.dispatch_id < b.dispatch_id ? -1 : 1)))
  const exsByDsp = new Map<string, ExecutionRef[]>()
  for (const e of source.executions) {
    const list = exsByDsp.get(e.dispatch_id)
    if (list === undefined) exsByDsp.set(e.dispatch_id, [e])
    else list.push(e)
  }
  for (const list of exsByDsp.values()) list.sort((a, b) => a.sequence - b.sequence)

  const agents = new Set(source.participants.filter(p => p.kind === 'agent').map(p => p.participant_id))
  const anchorDsps = new Set<string>()
  const latestAny = new Map<string, string>()
  const latestLabel = new Map<string, string>()
  const latestExec = new Map<string, string>()
  const latestModel = new Map<string, string>()
  let latestMode: string | undefined
  let latestSettled: string | undefined

  for (const d of sorted) {
    if (ORACLE_OPEN_STATES.has(d.state)) anchorDsps.add(d.dispatch_id)
    if (agents.has(d.target_participant_id)) {
      latestAny.set(d.target_participant_id, d.dispatch_id)
      if (d.combo_snapshot.combo_label !== undefined && d.combo_snapshot.combo_label.length > 0) latestLabel.set(d.target_participant_id, d.dispatch_id)
      if ((exsByDsp.get(d.dispatch_id)?.length ?? 0) > 0) latestExec.set(d.target_participant_id, d.dispatch_id)
      if (d.combo_snapshot.model !== undefined && d.combo_snapshot.model.length > 0) latestModel.set(d.target_participant_id, d.dispatch_id)
    }
    if (d.mode !== undefined) latestMode = d.dispatch_id
    if (d.settled_at !== undefined && d.submitted_at !== undefined) latestSettled = d.dispatch_id
  }
  for (const id of [...latestAny.values(), ...latestLabel.values(), ...latestExec.values(), ...latestModel.values()]) anchorDsps.add(id)
  if (latestMode !== undefined) anchorDsps.add(latestMode)
  if (latestSettled !== undefined) anchorDsps.add(latestSettled)

  for (const d of sorted) {
    if (!anchorDsps.has(d.dispatch_id)) continue
    keys.add(`dispatch:${d.dispatch_id}`)
    const latest = exsByDsp.get(d.dispatch_id)?.at(-1)
    if (latest !== undefined) keys.add(`execution:${latest.execution_id}`)
  }
  return keys
}

function oracleInitialSnapshotKeys(source: RoomFollowSource, full: Map<string, RoomItem>): {
  keys: Set<string>
  lowerBound: RoomUnitKey | undefined
  initialAnchors: Set<string>
} {
  const keys = new Set<string>()
  const initialAnchors = new Set<string>()
  if (source.room === null) return { keys, lowerBound: undefined, initialAnchors }

  for (const p of source.participants) keys.add(`member:${p.participant_id}`)
  for (const k of oracleOpenKeys(source)) keys.add(k)

  const units = oracleBuildUnits(source, full)
  for (const u of units) initialAnchors.add(u.anchorKey)

  const taken: OracleUnit[] = []
  const pageMsgs: unknown[] = []
  const pageDsps: unknown[] = []
  const pageExs: unknown[] = []
  for (let i = 0; i < units.length; i++) {
    if (taken.length >= ORACLE_PAGE_LIMIT) break
    const u = units[i]!
    const nextMsgs = [...pageMsgs, ...u.msgsJson]
    const nextDsps = [...pageDsps, ...u.dspsJson]
    const nextExs = [...pageExs, ...u.exsJson]
    const hasMore = i + 1 < units.length
    const cursor = hasMore
      ? Buffer.from(JSON.stringify({ at: u.key.at, id: u.key.id, room: source.roomId }), 'utf8').toString('base64url')
      : undefined
    const candidateBytes = Buffer.byteLength(
      JSON.stringify({
        messages: nextMsgs,
        dispatches: nextDsps,
        executions: nextExs,
        hasMore,
        ...(cursor === undefined ? {} : { cursor }),
      }),
      'utf8',
    )
    if (taken.length > 0 && candidateBytes > ORACLE_PAGE_MAX_BYTES) break
    taken.push(u)
    pageMsgs.push(...u.msgsJson)
    pageDsps.push(...u.dspsJson)
    pageExs.push(...u.exsJson)
  }
  for (const u of taken) {
    for (const k of u.itemKeys) keys.add(k)
  }
  const lowerBound = taken.at(-1)?.key
  return { keys, lowerBound, initialAnchors }
}

/** 独立按 NFR-002 判据 ①②③ 校验每一步（不调用生产 room-follow 投影函数，也不用收到的首帧初始化预期键集）。 */
class IndependentOracle {
  private readonly replay: ReplayState = { header: undefined, items: new Map() }
  private expectedKeys = new Set<string>()
  private lowerBound: RoomUnitKey | undefined
  private initialAnchors = new Set<string>()
  private started = false

  verify(source: RoomFollowSource, frame: RoomFollowFrame | undefined): void {
    const full = fullWhitelistMap(source)
    const expectedHeader = oracleHeaderOf(source)

    if (!this.started) {
      assert.ok(frame !== undefined && frame.type === 'snapshot', '首帧必须是 snapshot')
      const init = oracleInitialSnapshotKeys(source, full)
      this.lowerBound = init.lowerBound
      this.initialAnchors = init.initialAnchors
      this.expectedKeys = init.keys
      this.started = true
      applyFrame(this.replay, frame)
    } else {
      const disappeared = [...this.expectedKeys].some(k => !full.has(k))
      if (disappeared) {
        assert.ok(frame !== undefined && frame.type === 'snapshot', '已发条目消失时必须重推 snapshot')
        const init = oracleInitialSnapshotKeys(source, full)
        this.lowerBound = init.lowerBound
        this.initialAnchors = init.initialAnchors
        this.expectedKeys = init.keys
        applyFrame(this.replay, frame)
      } else {
        // 独立计算应跟踪集合 = 常驻块 ∪ 订阅后可进窗口的单元 ∪ 曾进过该集合的条目
        const nextExpected = new Set(this.expectedKeys)
        if (source.room !== null) {
          for (const p of source.participants) nextExpected.add(`member:${p.participant_id}`)
          for (const k of oracleOpenKeys(source)) nextExpected.add(k)
          for (const u of oracleBuildUnits(source, full)) {
            const eligible = this.lowerBound === undefined
              || oracleCompareKeys(u.key, this.lowerBound) >= 0
              || !this.initialAnchors.has(u.anchorKey)
            if (!eligible) continue
            for (const k of u.itemKeys) nextExpected.add(k)
          }
        }
        // NFR-002 ③：检查每帧里每个 upsert 与重放中的旧值不同，且无变化不出帧
        const headerChanged = !isDeepStrictEqual(this.replay.header, expectedHeader)
        const changedKeys = [...nextExpected].filter(k => !isDeepStrictEqual(this.replay.items.get(k), full.get(k)))
        if (!headerChanged && changedKeys.length === 0) {
          assert.equal(frame, undefined, '无可见变化时不得出帧')
        } else {
          assert.ok(frame !== undefined && frame.type === 'delta', '有变化时应出 delta 帧')
          if (headerChanged) assert.deepEqual(frame.header, expectedHeader)
          else assert.equal(frame.header, undefined, 'header 未变化时不得下发 header')
          for (const up of frame.upserts) {
            const k = itemKeyOf(up)
            assert.notDeepEqual(up, this.replay.items.get(k), `NFR-002 ③：upsert ${k} 与旧值相同`)
          }
          assert.deepEqual(new Set(frame.upserts.map(itemKeyOf)), new Set(changedKeys))
          applyFrame(this.replay, frame)
        }
        this.expectedKeys = nextExpected
      }
    }

    // NFR-002 ① & ②
    assert.deepEqual(this.replay.header, expectedHeader, 'header 逐字段相等')
    assert.deepEqual(new Set(this.replay.items.keys()), this.expectedKeys, 'NFR-002 ②：重放键集必须恰好等于独立应跟踪集合')
    for (const [k, item] of this.replay.items) {
      assert.deepEqual(item, full.get(k), `NFR-002 ①：重放条目 ${k} 必须与全量白名单条目逐字段相等`)
    }
  }
}

test('AC-003：执行状态变化只推该执行与变化派工；无可见变化不推；常驻块派工结束后仍收到终态', () => {
  const tracker = new RoomFollowTracker()
  const oracle = new IndependentOracle()
  const participants = [makeParticipant('par_u', 'user'), makeParticipant('par_a1', 'agent'), makeParticipant('par_a2', 'agent')]

  // 造 35 条消息把 d_old 推出窗口外，但 d_old 正在运行（在常驻块里）
  const messages = Array.from({ length: 35 }, (_, i) => makeMsg(i + 1, (i + 1) * 10))
  const dOld = makeDsp('dsp_old', 15, { source_message_id: 'msg_0001', target_participant_id: 'par_a1', state: 'submitted' })
  const eOld = makeExec('exe_old', 'dsp_old', 1, { observed_state: 'running', last_observed_at: T(16) })
  // a1 有一条更新的已完成派工（落在窗口里），这样 dOld 一旦结算就会掉出常驻块
  const dNew = makeDsp('dsp_new', 355, {
    source_message_id: 'msg_0035',
    target_participant_id: 'par_a1',
    state: 'settled',
    mode: 'implement',
    submitted_at: T(356),
    settled_at: T(358),
  })
  const eNew = makeExec('exe_new', 'dsp_new', 1, { observed_state: 'completed', ended_at: T(358), last_observed_at: T(358) })

  const src0: RoomFollowSource = {
    roomId: 'room_d',
    room: makeRoom(),
    approvalTier: 'standard',
    behaviors: [],
    outputCount: 0,
    participants,
    messages,
    dispatches: [dOld, dNew],
    executions: [eOld, eNew],
  }
  oracle.verify(src0, tracker.step(src0))

  // 无可见变化（改非白名单字段 context_sources）-> 不推帧
  const srcNoVisible: RoomFollowSource = {
    ...src0,
    dispatches: [{ ...dOld, context_sources: ['extra_non_whitelist'] }, dNew],
  }
  const fNoVisible = tracker.step(srcNoVisible)
  assert.equal(fNoVisible, undefined)
  oracle.verify(srcNoVisible, fNoVisible)

  // 执行状态变化：running -> waiting_approval -> 只推该执行
  const eOldWait = { ...eOld, observed_state: 'waiting_approval' as const, last_observed_at: T(400) }
  const srcWait: RoomFollowSource = { ...src0, executions: [eOldWait, eNew] }
  const fWait = tracker.step(srcWait)
  assert.ok(fWait && fWait.type === 'delta')
  assert.equal(fWait.header, undefined)
  assert.deepEqual(fWait.upserts.map(itemKeyOf), ['execution:exe_old'])
  oracle.verify(srcWait, fWait)

  // dOld 结算，掉出常驻块（既不是未结束，也不是 a1 最新，也不在窗口内），但仍在 sent 里 -> 必须收到终态
  const dOldDone: Dispatch = { ...dOld, state: 'settled', settled_at: T(410) }
  const eOldDone: ExecutionRef = { ...eOldWait, observed_state: 'completed', ended_at: T(410), last_observed_at: T(410) }
  const srcDone: RoomFollowSource = { ...src0, dispatches: [dOldDone, dNew], executions: [eOldDone, eNew] }
  const fDone = tracker.step(srcDone)
  assert.ok(fDone && fDone.type === 'delta')
  assert.deepEqual(new Set(fDone.upserts.map(itemKeyOf)), new Set(['dispatch:dsp_old', 'execution:exe_old']))
  oracle.verify(srcDone, fDone)
})

test('AC-003：空 Room 第一条消息、时钟回拨新单元、推荐确认迁单元、已发条目消失重推快照', () => {
  const tracker = new RoomFollowTracker()
  const oracle = new IndependentOracle()

  // 1) 空 Room 订阅（L = -∞）
  const emptySrc: RoomFollowSource = {
    roomId: 'room_d',
    room: makeRoom(),
    approvalTier: 'standard',
    behaviors: [],
    outputCount: 0,
    participants: [makeParticipant('par_u', 'user'), makeParticipant('par_a1', 'agent')],
    messages: [],
    dispatches: [],
    executions: [],
  }
  oracle.verify(emptySrc, tracker.step(emptySrc))

  // 2) 空 Room 第一条消息 + 待确认推荐
  const m1 = makeMsg(1, 100, '首条消息')
  const rec = makeDsp('dsp_rec', 90, { origin: 'member_recommended', state: 'proposed', instruction: '建议', submitted_at: undefined })
  const s1: RoomFollowSource = { ...emptySrc, messages: [m1], dispatches: [rec] }
  oracle.verify(s1, tracker.step(s1))

  // 3) 时钟回拨：新消息时刻早于 m1（t=50 < 100），但锚点不在 U0 里 -> 仍进窗口
  const mRollback = makeMsg(2, 50, '时钟回拨消息')
  const s2: RoomFollowSource = { ...s1, messages: [m1, mRollback] }
  const f2 = tracker.step(s2)
  assert.ok(f2 && f2.type === 'delta' && f2.upserts.some(u => itemKeyOf(u) === 'message:msg_0002'))
  oracle.verify(s2, f2)

  // 4) 推荐确认迁单元：确认消息 m3，dsp_rec.source_message_id 指向 m3 且状态变为 pending_start（instruction 消失）
  const mConfirm = makeMsg(3, 120, '确认执行')
  const recConfirmed: Dispatch = { ...rec, state: 'pending_start', source_message_id: mConfirm.message_id }
  const s3: RoomFollowSource = { ...s2, messages: [m1, mRollback, mConfirm], dispatches: [recConfirmed] }
  const f3 = tracker.step(s3)
  assert.ok(f3 && f3.type === 'delta')
  assert.deepEqual(new Set(f3.upserts.map(itemKeyOf)), new Set(['message:msg_0003', 'dispatch:dsp_rec']))
  oracle.verify(s3, f3)

  // 5) 已发条目读不到（模拟记录损坏消失）-> 改推新 snapshot
  const sMissing: RoomFollowSource = { ...s3, messages: [m1, mConfirm] }
  const fMissing = tracker.step(sMissing)
  assert.ok(fMissing && fMissing.type === 'snapshot')
  oracle.verify(sMissing, fMissing)
})

test('AC-003 / NFR-002：固定种子随机变更序列（含确认迁移与时钟回拨）每步独立判定全通过', () => {
  // 线性同余伪随机数生成器（确定性种子）
  let seed = 20261222
  const nextInt = (max: number): number => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return seed % max
  }

  const participants = [
    makeParticipant('par_u', 'user'),
    makeParticipant('par_a1', 'agent'),
    makeParticipant('par_a2', 'agent'),
  ]
  const messages: RoomMessage[] = []
  const dispatches: Dispatch[] = []
  const executions: ExecutionRef[] = []

  // 先预填 40 条历史，使首帧分页生效、存在窗口外记录
  let msgSeq = 0
  let dspSeq = 0
  let exeSeq = 0
  let clockSec = 100
  for (let i = 0; i < 40; i++) {
    msgSeq++
    clockSec += 10
    const m = makeMsg(msgSeq, clockSec)
    messages.push(m)
    if (i % 2 === 0) {
      dspSeq++
      const agent = i % 4 === 0 ? 'par_a1' : 'par_a2'
      const d = makeDsp(`dsp_${dspSeq}`, clockSec + 1, {
        source_message_id: m.message_id,
        target_participant_id: agent,
        state: 'settled',
        mode: i % 6 === 0 ? 'implement' : 'discuss',
        submitted_at: T(clockSec + 2),
        settled_at: T(clockSec + 5),
      })
      dispatches.push(d)
      exeSeq++
      executions.push(makeExec(`exe_${exeSeq}`, d.dispatch_id, 1, { observed_state: 'completed', ended_at: T(clockSec + 5), last_observed_at: T(clockSec + 5) }))
    }
  }
  // 额外放一条早期未确认推荐（窗口外、在常驻块）
  dspSeq++
  dispatches.push(makeDsp(`dsp_${dspSeq}`, 50, { origin: 'member_recommended', state: 'proposed', instruction: '早期推荐', submitted_at: undefined }))

  let outputCount = 0
  let approvalTier: 'standard' | 'auto' | 'strict' = 'standard'
  const snapshotSource = (): RoomFollowSource => ({
    roomId: 'room_d',
    room: makeRoom(),
    approvalTier,
    behaviors: [],
    outputCount,
    participants: [...participants],
    messages: [...messages],
    dispatches: [...dispatches],
    executions: [...executions],
  })

  const tracker = new RoomFollowTracker()
  const oracle = new IndependentOracle()
  oracle.verify(snapshotSource(), tracker.step(snapshotSource()))

  for (let step = 0; step < 80; step++) {
    const action = nextInt(8)
    clockSec += 5
    if (action === 0) {
      // 发新消息 + 派工
      msgSeq++
      const m = makeMsg(msgSeq, clockSec, `随机消息 ${step}`)
      messages.push(m)
      dspSeq++
      const agent = nextInt(2) === 0 ? 'par_a1' : 'par_a2'
      dispatches.push(makeDsp(`dsp_${dspSeq}`, clockSec + 1, {
        source_message_id: m.message_id,
        target_participant_id: agent,
        state: 'pending_start',
        submitted_at: undefined,
      }))
    } else if (action === 1) {
      // 时钟回拨后发消息（早于窗口下界）
      msgSeq++
      const rollbackSec = 1 + nextInt(40)
      messages.push(makeMsg(msgSeq, rollbackSec, `回拨消息 ${step}`))
    } else if (action === 2) {
      // 新增待确认推荐
      dspSeq++
      dispatches.push(makeDsp(`dsp_${dspSeq}`, clockSec, {
        origin: 'member_recommended',
        state: 'proposed',
        instruction: `推荐 ${step}`,
        submitted_at: undefined,
      }))
    } else if (action === 3) {
      // 确认一条 proposed 推荐（迁单元）
      const idx = dispatches.findIndex(d => d.state === 'proposed')
      if (idx >= 0) {
        msgSeq++
        const m = makeMsg(msgSeq, clockSec, `确认 ${dispatches[idx]!.dispatch_id}`)
        messages.push(m)
        dispatches[idx] = { ...dispatches[idx]!, state: 'pending_start', source_message_id: m.message_id }
      }
    } else if (action === 4) {
      // 推进派工与执行状态
      const idx = dispatches.findIndex(d => d.state === 'pending_start' || d.state === 'submitted')
      if (idx >= 0) {
        const d = dispatches[idx]!
        if (d.state === 'pending_start') {
          dispatches[idx] = { ...d, state: 'submitted', submitted_at: T(clockSec) }
          exeSeq++
          executions.push(makeExec(`exe_${exeSeq}`, d.dispatch_id, 1, { observed_state: 'running', started_at: T(clockSec), last_observed_at: T(clockSec) }))
        } else {
          const exIdx = executions.findIndex(e => e.dispatch_id === d.dispatch_id && e.observed_state !== 'completed' && e.observed_state !== 'failed')
          if (exIdx >= 0 && nextInt(2) === 0) {
            const nextObs = nextInt(2) === 0 ? 'waiting_approval' : 'running'
            executions[exIdx] = { ...executions[exIdx]!, observed_state: nextObs, last_observed_at: T(clockSec) }
          } else {
            const fail = nextInt(3) === 0
            dispatches[idx] = fail
              ? { ...d, state: 'failed', failure_code: 'interrupted', failure_detail: '中断' }
              : { ...d, state: 'settled', settled_at: T(clockSec) }
            if (exIdx >= 0) {
              executions[exIdx] = {
                ...executions[exIdx]!,
                observed_state: fail ? 'failed' : 'completed',
                ended_at: T(clockSec),
                last_observed_at: T(clockSec),
              }
            }
          }
        }
      }
    } else if (action === 5) {
      // 失败派工点「知道了」
      const idx = dispatches.findIndex(d => d.state === 'failed' && d.failure_acknowledged_at === undefined)
      if (idx >= 0) dispatches[idx] = { ...dispatches[idx]!, failure_acknowledged_at: T(clockSec) }
    } else if (action === 6) {
      // 头部变化（outputCount / approvalTier）
      if (nextInt(2) === 0) outputCount++
      else approvalTier = approvalTier === 'standard' ? 'auto' : 'standard'
    } else {
      // 无可见变化（改非白名单字段）
      if (dispatches.length > 0) {
        const i = nextInt(dispatches.length)
        dispatches[i] = { ...dispatches[i]!, context_sources: [`noise_${step}`] }
      }
    }

    const src = snapshotSource()
    oracle.verify(src, tracker.step(src))
  }
})

test('AC-003 / #25：CoreFacade.followRoom 推首帧 + 增量，取消信号立即结束流', async () => {
  const f = await coreFixture()
  const executors = new FakeExecutors()
  const origLocal = executors.local.bind(executors)
  executors.local = async () => {
    const r = await origLocal()
    return { ...r, adapters: r.adapters.map(a => ({ ...a, availableModels: ['m1'] })) }
  }
  const listeners = new Set<() => void>()
  const emitChange = () => { for (const l of listeners) l() }
  const core = await createCoreFacade({
    store: f.store,
    operations: f.operations,
    executors,
    runtimes: executors,
    readSessionEvents: executors.readSessionEvents,
    subscribeChanges: l => { listeners.add(l); return () => { listeners.delete(l) } },
    fallbackWorkspace: '/fixture/ws',
    scratch: fakeScratch(),
    now: f.now,
    startWindowMs: 1,
  })
  try {
    const created = await core.tasks.createTask({ goal: '流取消测试', idempotencyKey: 'k-stream' })
    const roomId = created.room.room_id
    const ac = new AbortController()
    const frames: RoomFollowFrame[] = []
    const done = (async () => {
      for await (const frame of core.followRoom(roomId, ac.signal)) {
        frames.push(frame)
      }
    })()

    // 等首帧到达
    for (let i = 0; i < 100 && frames.length === 0; i++) await new Promise(r => setTimeout(r, 10))
    assert.equal(frames.length, 1)
    assert.equal(frames[0]!.type, 'snapshot')
    assert.equal(frames[0]!.header.room?.room_id, roomId)

    // 改标题并触发变更 -> 收到 delta（只含 header）
    await core.lifecycle.renameRoom({ roomId, title: '新标题' })
    emitChange()
    for (let i = 0; i < 100 && frames.length < 2; i++) await new Promise(r => setTimeout(r, 10))
    assert.equal(frames.length, 2)
    assert.equal(frames[1]!.type, 'delta')
    assert.equal(frames[1]!.header?.room?.title, '新标题')

    // 取消信号立即结束流
    ac.abort()
    await done
  } finally {
    await core.close()
    await f.close()
  }
})

test('F049-CODE-008：独立判定器自测——篡改消息 seq 或首帧漏掉锚点派工均必红', () => {
  const participants = [makeParticipant('par_u', 'user'), makeParticipant('par_a1', 'agent')]
  const messages = Array.from({ length: 35 }, (_, i) => makeMsg(i + 1, (i + 1) * 10))
  const anchorDsp = makeDsp('dsp_anchor', 5, { state: 'settled', mode: 'verify', settled_at: T(8) })
  const src: RoomFollowSource = {
    roomId: 'room_d',
    room: makeRoom(),
    approvalTier: 'standard',
    behaviors: [],
    outputCount: 0,
    participants,
    messages,
    dispatches: [anchorDsp],
    executions: [],
  }
  const tracker = new RoomFollowTracker()
  const snap = tracker.step(src)
  assert.ok(snap !== undefined && snap.type === 'snapshot')

  // 反例 1：生产侧把某条消息的 seq 错写为 9999 → 独立判定器必红
  const badSeqSnap: RoomFollowFrame = {
    ...snap,
    page: {
      ...snap.page,
      messages: snap.page.messages.map((m, idx) => (idx === 0 ? { ...m, seq: 9999 } : m)),
    },
  }
  assert.throws(() => new IndependentOracle().verify(src, badSeqSnap), /逐字段相等/)

  // 反例 2：首帧漏掉窗口外锚点派工 → 独立判定器必红（不靠首帧初始化 expectedKeys）
  const missingAnchorSnap: RoomFollowFrame = {
    ...snap,
    open: {
      ...snap.open,
      dispatches: snap.open.dispatches.filter(d => d.dispatch_id !== 'dsp_anchor'),
    },
  }
  assert.throws(() => new IndependentOracle().verify(src, missingAnchorSnap), /独立应跟踪集合/)
})

test('F049-CODE-014：独立重放判定器按完整候选页 JSON 字节数判定 192 KiB 上下边界', () => {
  const mkSrc = (count: number, len: number): RoomFollowSource => ({
    roomId: 'room_d',
    room: makeRoom(),
    approvalTier: 'standard',
    behaviors: [],
    outputCount: 0,
    participants: [],
    messages: Array.from({ length: count }, (_, i) => makeMsg(i + 1, undefined, 'x'.repeat(len))),
    dispatches: [],
    executions: [],
  })

  // 下边界：10 条 × 19,490 B，无更早记录（完整页约 196,343 B ≤ 196,608 B）→ 应取满 10 条
  const underSrc = mkSrc(10, 19_490)
  const underSnap = new RoomFollowTracker().step(underSrc)
  assert.ok(underSnap !== undefined && underSnap.type === 'snapshot')
  assert.equal(underSnap.page.messages.length, 10)
  assert.equal(underSnap.page.hasMore, false)
  new IndependentOracle().verify(underSrc, underSnap)

  // 上边界：3 条 × 98,100 B，取 2 条带 hasMore + cursor（完整页约 196,636 B > 196,608 B）→ 应只取 1 条
  const overSrc = mkSrc(3, 98_100)
  const overSnap = new RoomFollowTracker().step(overSrc)
  assert.ok(overSnap !== undefined && overSnap.type === 'snapshot')
  assert.equal(overSnap.page.messages.length, 1)
  assert.equal(overSnap.page.hasMore, true)
  new IndependentOracle().verify(overSrc, overSnap)

  // 单个超限单元（200,000 B > 192 KiB）仍至少取 1 条
  const hugeSrc = mkSrc(2, 200_000)
  const hugeSnap = new RoomFollowTracker().step(hugeSrc)
  assert.ok(hugeSnap !== undefined && hugeSnap.type === 'snapshot')
  assert.equal(hugeSnap.page.messages.length, 1)
  assert.equal(hugeSnap.page.hasMore, true)
  new IndependentOracle().verify(hugeSrc, hugeSnap)
})
