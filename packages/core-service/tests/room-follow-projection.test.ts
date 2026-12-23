/**
 * F049 T010（AC-001 / FR-001 / NFR-002 / UX-002 / #59）—— 移动端 Room 投影三块、白名单与常驻块锚点。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import type { Dispatch, ExecutionRef, Room, RoomMessage, RoomParticipant } from '@qiaozhi/orkest-core-domain'
import {
  MOBILE_COMBO_SNAPSHOT_KEYS,
  MOBILE_DISPATCH_KEYS,
  MOBILE_EXECUTION_KEYS,
  MOBILE_MESSAGE_KEYS,
  roomSnapshotOf,
} from '../src/room-follow.ts'
import type { MobileDispatch, MobileExecution, MobileMessage, RoomFollowSource } from '../src/room-follow.ts'
import { RoomService } from '../src/rooms.ts'
import { createCoreFacade } from '../src/wiring.ts'
import { coreFixture } from './support/core.ts'
import { CODEX, DEFAULT_FACTS, at, dispatchHarness } from './support/dispatch-harness.ts'
import { FakeExecutors } from './support/fake-executors.ts'
import { fakeScratch } from './support/fake-scratch.ts'
import { executionOf } from './support/mode-harness.ts'
import { REPO_ROOT } from './support/contract-schema.ts'

const T = (sec: number): string => new Date(Date.UTC(2026, 8, 23, 10, 0, sec)).toISOString()

function makeRoom(roomId = 'room_1', taskId?: string): Room {
  return {
    room_id: roomId,
    ...(taskId === undefined ? {} : { task_id: taskId }),
    title: '测试会话',
    state: 'active',
    created_at: T(0),
  }
}

function makeParticipant(id: string, kind: 'user' | 'agent', roomId = 'room_1', comboRef?: string): RoomParticipant {
  return {
    participant_id: id,
    room_id: roomId,
    kind,
    ...(comboRef === undefined ? {} : { combo_ref: comboRef }),
    state: 'active',
    joined_at: T(0),
  }
}

function makeMessage(seq: number, roomId = 'room_1', body = `msg-${seq}`): RoomMessage {
  return {
    message_id: `msg_${String(seq).padStart(4, '0')}`,
    room_id: roomId,
    seq,
    author_participant_id: 'par_user',
    body,
    mentions: ['par_a1'],
    body_digest: `sha256:msg_${seq}`,
    created_at: T(seq * 10),
  }
}

function makeDispatch(id: string, overrides: Partial<Dispatch> = {}): Dispatch {
  return {
    dispatch_id: id,
    room_id: 'room_1',
    origin: 'user',
    target_participant_id: 'par_a1',
    combo_snapshot: {
      combo_ref: 'codex:m1',
      combo_label: 'Codex · m1',
      model: 'm1',
      executor_id: 'codex',
      extra_secret: 'should-not-leak',
    },
    instruction: '完整的敏感或冗长指令正文',
    context_sources: ['msg_0001', 'tsk_1'],
    context_refs: [{ kind: 'message', id: 'msg_0001', role: 'instruction', delivery: 'rendered' }],
    paste_marks: [{ start: 0, end: 4 }],
    collab_meta_snapshot_id: 'cms_1',
    adoption: 'pending',
    state: 'settled',
    idempotency_key: `idem_${id}`,
    created_at: T(10),
    submitted_at: T(11),
    settled_at: T(12),
    ...overrides,
  }
}

function makeExecution(id: string, dispatchId: string, sequence: number, overrides: Partial<ExecutionRef> = {}): ExecutionRef {
  return {
    execution_id: id,
    dispatch_id: dispatchId,
    sequence,
    executor_id: 'codex',
    runtime_id: 'local',
    executor_session_id: `ses_${id}`,
    observed_state: 'completed',
    cold_start: true,
    started_at: T(11),
    ended_at: T(12),
    last_observed_at: T(12),
    answer_digest: 'sha256:ans',
    host_tools_available: ['handoff'],
    ...overrides,
  }
}

test('AC-001：字段白名单裁剪——不下发 context_refs / context_sources / paste_marks，instruction 只在 proposed 下发', () => {
  const m = makeMessage(1)
  const proposed = makeDispatch('dsp_prop', {
    state: 'proposed',
    origin: 'member_recommended',
    instruction: '建议下一步补单测',
    submitted_at: undefined,
    settled_at: undefined,
  })
  const settled = makeDispatch('dsp_done', {
    source_message_id: m.message_id,
    state: 'settled',
    mode: 'implement',
    failure_code: 'start_interrupted',
    failure_detail: '说明',
    failure_acknowledged_at: T(20),
  })
  const exec = makeExecution('exe_1', settled.dispatch_id, 1)

  const src: RoomFollowSource = {
    roomId: 'room_1',
    room: makeRoom(),
    approvalTier: 'standard',
    behaviors: [],
    outputCount: 3,
    participants: [makeParticipant('par_user', 'user'), makeParticipant('par_a1', 'agent', 'room_1', 'codex:m1')],
    messages: [m],
    dispatches: [settled, proposed],
    executions: [exec],
  }

  const { frame } = roomSnapshotOf(src)
  assert.equal(frame.type, 'snapshot')
  assert.equal(frame.header.outputCount, 3)
  assert.equal(frame.header.approvalTier, 'standard')
  assert.equal(frame.members.length, 2)

  // 消息白名单
  const outMsg = frame.page.messages[0]! as unknown as Record<string, unknown>
  assert.deepEqual(Object.keys(outMsg).sort(), [...MOBILE_MESSAGE_KEYS].sort())
  assert.equal('body_digest' in outMsg, false)
  assert.equal('room_id' in outMsg, false)

  // 派工白名单
  const allDispatches = [...frame.open.dispatches, ...frame.page.dispatches]
  const outProp = allDispatches.find(d => d.dispatch_id === 'dsp_prop')! as unknown as Record<string, unknown>
  const outDone = allDispatches.find(d => d.dispatch_id === 'dsp_done')! as unknown as Record<string, unknown>
  assert.equal(outProp.instruction, '建议下一步补单测')
  assert.equal('instruction' in outDone, false, '非 proposed 派工不得下发 instruction')

  for (const d of [outProp, outDone]) {
    for (const forbidden of ['context_refs', 'context_sources', 'paste_marks', 'collab_meta_snapshot_id', 'adoption', 'idempotency_key', 'room_id', 'task_id']) {
      assert.equal(forbidden in d, false, `不得下发 ${forbidden}`)
    }
    for (const key of Object.keys(d)) {
      assert.ok((MOBILE_DISPATCH_KEYS as readonly string[]).includes(key), `意外的派工键：${key}`)
    }
    const cs = d.combo_snapshot as Record<string, unknown>
    assert.deepEqual(Object.keys(cs).sort(), [...MOBILE_COMBO_SNAPSHOT_KEYS].sort())
    assert.equal('extra_secret' in cs, false)
    assert.equal('combo_ref' in cs, false)
  }

  // 执行白名单
  const outExec = frame.page.executions[0]! as unknown as Record<string, unknown>
  for (const key of Object.keys(outExec)) {
    assert.ok((MOBILE_EXECUTION_KEYS as readonly string[]).includes(key), `意外的执行键：${key}`)
  }
  for (const forbidden of ['executor_session_id', 'runtime_id', 'cold_start', 'answer_digest', 'host_tools_available']) {
    assert.equal(forbidden in outExec, false, `不得下发 ${forbidden}`)
  }
})

test('AC-001 / UX-002：常驻块锚点覆盖 6 类（含窗口外成员、最近派工无执行时保留最近有执行的派工）', () => {
  // 造 40 轮正常消息把早期锚点推出最近 30 单元窗口之外
  const participants = [
    makeParticipant('par_user', 'user'),
    makeParticipant('par_a1', 'agent', 'room_1', 'codex:m1'),
    makeParticipant('par_a2', 'agent', 'room_1', 'claude-code:c1'),
  ]
  const messages: RoomMessage[] = []
  const dispatches: Dispatch[] = []
  const executions: ExecutionRef[] = []

  // 1) a2 在第 1 轮有带 model 的派工
  messages.push(makeMessage(1))
  dispatches.push(makeDispatch('dsp_a2_model', {
    source_message_id: 'msg_0001',
    target_participant_id: 'par_a2',
    combo_snapshot: { combo_label: 'Old', model: 'claude-3.7', executor_id: 'claude-code' },
    mode: undefined,
    created_at: T(11),
    submitted_at: undefined,
    settled_at: undefined,
    state: 'failed',
  }))

  // 2) a2 在第 2 轮有执行（且有两次执行，常驻块只带最近一次 sequence=2）
  messages.push(makeMessage(2))
  dispatches.push(makeDispatch('dsp_a2_exec', {
    source_message_id: 'msg_0002',
    target_participant_id: 'par_a2',
    combo_snapshot: { combo_label: 'Claude', executor_id: 'claude-code' },
    mode: undefined,
    created_at: T(21),
    submitted_at: T(22),
    settled_at: T(23),
    state: 'settled',
  }))
  executions.push(makeExecution('exe_a2_1', 'dsp_a2_exec', 1, { observed_state: 'interrupted' }))
  executions.push(makeExecution('exe_a2_2', 'dsp_a2_exec', 2, { observed_state: 'completed' }))

  // 3) a2 在第 3 轮最近一次派工没有执行（交付前失败 / 被取消），但带新的 combo_label
  messages.push(makeMessage(3))
  dispatches.push(makeDispatch('dsp_a2_noexec', {
    source_message_id: 'msg_0003',
    target_participant_id: 'par_a2',
    combo_snapshot: { combo_label: 'Claude Latest Label', executor_id: 'claude-code' },
    mode: undefined,
    created_at: T(31),
    submitted_at: undefined,
    settled_at: undefined,
    state: 'cancelled',
  }))

  // 4) 全 Room 在第 4 轮最后一次带 mode 的派工
  messages.push(makeMessage(4))
  dispatches.push(makeDispatch('dsp_room_mode', {
    source_message_id: 'msg_0004',
    target_participant_id: 'par_a1',
    mode: 'verify',
    created_at: T(41),
    submitted_at: undefined,
    settled_at: undefined,
    state: 'cancelled',
  }))

  // 5) 全 Room 在第 5 轮最后一次同时有 submitted_at 与 settled_at 的派工
  messages.push(makeMessage(5))
  dispatches.push(makeDispatch('dsp_room_settled', {
    source_message_id: 'msg_0005',
    target_participant_id: 'par_a1',
    mode: undefined,
    created_at: T(51),
    submitted_at: T(52),
    settled_at: T(55),
    state: 'settled',
  }))

  // 6) 一条非常早期的未结束派工（proposed），落在窗口外
  dispatches.push(makeDispatch('dsp_old_open', {
    target_participant_id: 'par_a1',
    origin: 'member_recommended',
    state: 'proposed',
    instruction: '待确认推荐',
    mode: undefined,
    created_at: T(60),
    submitted_at: undefined,
    settled_at: undefined,
  }))

  // 7) 补 35 条纯用户消息（无派工）把上面全部推出最近 30 单元窗口外
  for (let i = 6; i <= 40; i++) {
    messages.push(makeMessage(i))
  }

  const { frame } = roomSnapshotOf({
    roomId: 'room_1',
    room: makeRoom(),
    approvalTier: 'standard',
    behaviors: [],
    outputCount: 0,
    participants,
    messages,
    dispatches,
    executions,
  })

  // 确认上面的派工都不在最近 30 条窗口里
  assert.equal(frame.page.dispatches.length, 0)
  const openIds = new Set(frame.open.dispatches.map(d => d.dispatch_id))
  assert.equal(openIds.has('dsp_old_open'), true, '未结束派工须在常驻块')
  assert.equal(openIds.has('dsp_a2_model'), true, 'a2 最近一次带 model 的派工须在常驻块')
  assert.equal(openIds.has('dsp_a2_exec'), true, 'a2 最近一次有执行的派工须在常驻块（即使之后有被取消的派工）')
  assert.equal(openIds.has('dsp_a2_noexec'), true, 'a2 最近一次带 combo_label 的派工须在常驻块')
  assert.equal(openIds.has('dsp_room_mode'), true, '全 Room 最近一次带 mode 的派工须在常驻块')
  assert.equal(openIds.has('dsp_room_settled'), true, '全 Room 最近一次有 submitted_at 与 settled_at 的派工须在常驻块')

  // 常驻块每个锚点派工只带最近一次执行（sequence 最大）
  const a2Execs = frame.open.executions.filter(e => e.dispatch_id === 'dsp_a2_exec')
  assert.deepEqual(a2Execs.map(e => e.execution_id), ['exe_a2_2'])
})

test('AC-001 / IR-001：Room 不存在时首帧 header.room 为 null，其余为空', () => {
  const { frame } = roomSnapshotOf({
    roomId: 'room_missing',
    room: null,
    behaviors: [],
    outputCount: 0,
    participants: [],
    messages: [],
    dispatches: [],
    executions: [],
  })
  assert.equal(frame.type, 'snapshot')
  assert.equal(frame.header.room, null)
  assert.equal(frame.header.approvalTier, undefined)
  assert.equal(frame.header.outputCount, 0)
  assert.deepEqual(frame.header.behaviors, [])
  assert.deepEqual(frame.members, [])
  assert.deepEqual(frame.open, { messages: [], dispatches: [], executions: [] })
  assert.deepEqual(frame.page, { messages: [], dispatches: [], executions: [], hasMore: false })
})

test('AC-001 / NFR-002：真实 CoreFacade 上白名单字段与 roomView 同一记录逐字段相等', async () => {
  const f = await coreFixture()
  const executors = new FakeExecutors()
  const origLocal = executors.local.bind(executors)
  executors.local = async () => {
    const r = await origLocal()
    return { ...r, adapters: r.adapters.map(a => ({ ...a, availableModels: ['m1'] })) }
  }
  const core = await createCoreFacade({
    store: f.store,
    operations: f.operations,
    executors,
    runtimes: executors,
    readSessionEvents: executors.readSessionEvents,
    subscribeChanges: () => () => undefined,
    fallbackWorkspace: f.root,
    scratch: fakeScratch(),
    now: f.now,
    startWindowMs: 1,
  })
  try {
    const combos = await core.combos()
    const comboRef = combos.find(c => c.executorId === 'codex')!.comboRef
    const created = await core.tasks.createTask({ goal: '核对投影一致性', idempotencyKey: 'k-parity', approvalTier: 'auto' })
    const roomId = created.room.room_id
    const sent = await core.dispatch.send({
      roomId,
      clientMessageId: 'm-1',
      body: '@Codex 检查接口',
      mentions: [{ comboRef }],
      mode: 'discuss',
    })
    assert.equal(sent.ok, true)
    await core.dispatch.idle()

    const view = await core.roomView(roomId)
    const { frame } = roomSnapshotOf(core.roomFollowSource(roomId))

    assert.deepEqual(frame.header.room, view.room)
    assert.equal(frame.header.approvalTier, view.approvalTier)
    assert.deepEqual(frame.header.behaviors, view.behaviors)
    assert.equal(frame.header.outputCount, view.outputs?.length ?? 0)
    assert.deepEqual(frame.header.closing, view.closing)
    assert.deepEqual(frame.members.map(m => m.participant), view.participants)

    const viewMsgById = new Map(view.messages.map(m => [m.message_id, m]))
    for (const m of frame.page.messages) {
      const full = viewMsgById.get(m.message_id)!
      assert.ok(full)
      for (const k of MOBILE_MESSAGE_KEYS) {
        assert.deepEqual((m as unknown as Record<string, unknown>)[k], (full as unknown as Record<string, unknown>)[k], `message.${k}`)
      }
    }

    const viewDspById = new Map(view.dispatches.map(d => [d.dispatch_id, d]))
    for (const d of [...frame.open.dispatches, ...frame.page.dispatches]) {
      const full = viewDspById.get(d.dispatch_id)!
      assert.ok(full)
      for (const k of MOBILE_DISPATCH_KEYS) {
        if (k === 'combo_snapshot') {
          for (const ck of MOBILE_COMBO_SNAPSHOT_KEYS) {
            assert.equal(d.combo_snapshot[ck], full.combo_snapshot[ck], `dispatch.combo_snapshot.${ck}`)
          }
        } else if (k === 'instruction') {
          assert.equal(d.instruction, full.state === 'proposed' ? full.instruction : undefined)
        } else {
          assert.deepEqual((d as unknown as Record<string, unknown>)[k], (full as unknown as Record<string, unknown>)[k], `dispatch.${k}`)
        }
      }
    }

    const viewExecById = new Map(view.executions.map(e => [e.execution_id, e]))
    for (const e of [...frame.open.executions, ...frame.page.executions]) {
      const full = viewExecById.get(e.execution_id)!
      assert.ok(full)
      for (const k of MOBILE_EXECUTION_KEYS) {
        assert.deepEqual((e as unknown as Record<string, unknown>)[k], (full as unknown as Record<string, unknown>)[k], `execution.${k}`)
      }
    }
  } finally {
    await core.close()
    await f.close()
  }
})

test('AC-001 / #59：白名单常量 = 契约快照里 Mobile* 的键集', () => {
  const schema = JSON.parse(readFileSync(join(REPO_ROOT, 'tests/fixtures/mobile-contract/schema.json'), 'utf8')) as {
    $defs: Record<string, { properties?: Record<string, unknown> }>
  }
  const keysOf = (name: string): string[] => {
    const def = schema.$defs[name]
    assert.ok(def?.properties, `契约快照缺少 $defs.${name}`)
    return Object.keys(def.properties).sort()
  }
  assert.deepEqual([...MOBILE_MESSAGE_KEYS].sort(), keysOf('MobileMessage'))
  assert.deepEqual([...MOBILE_DISPATCH_KEYS].sort(), keysOf('MobileDispatch'))
  assert.deepEqual([...MOBILE_COMBO_SNAPSHOT_KEYS].sort(), keysOf('MobileComboSnapshot'))
  assert.deepEqual([...MOBILE_EXECUTION_KEYS].sort(), keysOf('MobileExecution'))
  // 类型层面确认编译期对齐
  const _checkTypes: [MobileMessage | undefined, MobileDispatch | undefined, MobileExecution | undefined] = [undefined, undefined, undefined]
  assert.equal(_checkTypes.length, 3)
})

test('F049-CODE-015：reviewer 先于 default 加入时，followRoom 成员含完整 role，且 Core 按客户端默认/显式 mentions 路由到预期模式', async () => {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  const rooms = new RoomService(h.f)
  try {
    const roomId = h.room.room_id
    const settle = async (dispatchId: string): Promise<void> => {
      await h.elapse()
      const exec = executionOf(h, dispatchId)
      assert.ok(exec !== undefined)
      h.executors.writeTurn(exec.executor_session_id, exec.execution_id, 'completed', '完成')
      await h.emit(exec.executor_session_id, { kind: 'turn_completed', ...at() })
      h.f.tick(1000)
    }
    const membersOf = () => roomSnapshotOf({
      roomId,
      room: h.f.store.get('rooms', roomId) ?? null,
      behaviors: [],
      outputCount: 0,
      participants: rooms.listParticipants(roomId),
      messages: [],
      dispatches: [],
      executions: [],
    }).frame.members.map(m => m.participant).filter(p => p.kind === 'agent')

    // 1) 先发纯文件检视 → 派生 role=reviewer 成员（joined_at 更早）
    h.executors.workspaceFiles.set('docs/spec.md', '# spec')
    const revSent = await h.dispatch.send({ roomId, clientMessageId: 'm-rev-1', body: '检视文件', mentions: [{ comboRef: CODEX.comboRef }], mode: 'verify', subjectPaths: ['docs/spec.md'] })
    assert.ok(revSent.ok, revSent.ok ? '' : `${revSent.code}: ${revSent.message}`)
    await settle(revSent.dispatches[0]!.dispatch_id)

    // 仅有 reviewer 时，手机用户选组合按 comboRef 发普通消息 → 派生 default 成员并走 implement（不进 verify）
    const onlyRevMembers = membersOf()
    assert.equal(onlyRevMembers.length, 1)
    assert.equal(onlyRevMembers[0]!.role, 'reviewer')
    const reviewerId = onlyRevMembers[0]!.participant_id

    const comboSent = await h.dispatch.send({ roomId, clientMessageId: 'm-combo-1', body: '开始实现', mentions: [{ comboRef: CODEX.comboRef }] })
    assert.ok(comboSent.ok, comboSent.ok ? '' : `${comboSent.code}: ${comboSent.message}`)
    assert.equal(comboSent.dispatches[0]!.mode, 'implement')
    assert.notEqual(comboSent.dispatches[0]!.target_participant_id, reviewerId)
    await settle(comboSent.dispatches[0]!.dispatch_id)

    // 2) 现在 Room 内两个活跃成员按加入顺序为 [reviewer, default]
    const agents = membersOf()
    assert.deepEqual(agents.map(a => a.role), ['reviewer', 'default'])
    const defaultId = agents[1]!.participant_id

    // 手机显式点选检视成员（与客户端实际入参一致：不传 mode）→ 路由至 reviewer 且 mode=verify
    const explicitRev = await h.dispatch.send({ roomId, clientMessageId: 'm-rev-2', body: '请再检视一次', mentions: [{ participantId: reviewerId }] })
    assert.ok(explicitRev.ok, explicitRev.ok ? '' : `${explicitRev.code}: ${explicitRev.message}`)
    assert.equal(explicitRev.dispatches[0]!.target_participant_id, reviewerId)
    assert.equal(explicitRev.dispatches[0]!.mode, 'verify')
    await settle(explicitRev.dispatches[0]!.dispatch_id)

    // 手机未点选时的默认目标（第一个 role=default 成员，不传 mode）→ 走 implement，不误触发 verify
    const normalSent = await h.dispatch.send({ roomId, clientMessageId: 'm-normal-1', body: '请继续实现上次的改动', mentions: [{ participantId: defaultId }] })
    assert.ok(normalSent.ok, normalSent.ok ? '' : `${normalSent.code}: ${normalSent.message}`)
    assert.equal(normalSent.dispatches[0]!.target_participant_id, defaultId)
    assert.equal(normalSent.dispatches[0]!.mode, 'implement')
    await settle(normalSent.dispatches[0]!.dispatch_id)
  } finally {
    await h.f.close()
  }
})
