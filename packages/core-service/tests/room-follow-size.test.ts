/**
 * F049 T020（AC-004 / NFR-001 / SC-001 / SC-002）—— 体积回归：
 * 按 F044 T014 的记录形状在进程内造数（40 / 100 / 200 轮，`context_refs` 随轮次线性增长约 +136 B/轮），
 * 验证三档首帧 ≤ 256 KiB 且三档相差 ≤ 10%，以及成员运行中一次执行状态变化的增量帧 ≤ 16 KiB。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { ContextRef, Dispatch, ExecutionRef, Room, RoomMessage, RoomParticipant } from '@qiaozhi/orkest-core-domain'
import type { RoomFollowSource } from '../src/room-follow.ts'
import { encodeRoomCursor } from '../src/room-follow.ts'
import { RoomFollowTracker } from '../src/room-follow-stream.ts'
import { createCoreFacade } from '../src/wiring.ts'
import { coreFixture } from './support/core.ts'
import { FakeExecutors } from './support/fake-executors.ts'
import { fakeScratch } from './support/fake-scratch.ts'

const T = (sec: number): string => new Date(Date.UTC(2026, 8, 23, 10, 0, sec)).toISOString()
const FILLER = '请继续推进这个任务，检查一下最近的改动、跑一遍单测，然后把发现的问题按严重程度列出来，附上文件与行号。'
const MAX_SNAPSHOT_BYTES = 256 * 1024
const MAX_DELTA_BYTES = 16 * 1024

function buildLongRoomSource(rounds: number): RoomFollowSource {
  const room: Room = {
    room_id: `room_size_${rounds}`,
    task_id: 'tsk_size',
    title: 'T014 大 Room 体积',
    state: 'active',
    created_at: T(0),
  }
  const participants: RoomParticipant[] = [
    { participant_id: 'par_user', room_id: room.room_id, kind: 'user', state: 'active', joined_at: T(0) },
    { participant_id: 'par_a1', room_id: room.room_id, kind: 'agent', combo_ref: 'codex:m1', state: 'active', joined_at: T(0) },
  ]
  const messages: RoomMessage[] = []
  const dispatches: Dispatch[] = []
  const executions: ExecutionRef[] = []

  const accumSources: string[] = ['tsk_size']
  const accumRefs: ContextRef[] = []

  for (let i = 1; i <= rounds; i++) {
    const idPad = String(i).padStart(4, '0')
    const msgId = `msg_${idPad}`
    const dspId = `dsp_${idPad}`
    const exeId = `exe_${idPad}`
    const sec = i * 30
    const body = `[long] 第 ${i} 轮：${FILLER}`

    messages.push({
      message_id: msgId,
      room_id: room.room_id,
      seq: i,
      author_participant_id: 'par_user',
      body,
      mentions: ['par_a1'],
      body_digest: `sha256:msg_${idPad}`,
      created_at: T(sec),
    })

    accumSources.push(msgId)
    accumRefs.push({
      kind: 'answer',
      id: exeId,
      role: 'result',
      delivery: 'rendered',
      sha256: `${'a'.repeat(56)}${idPad.repeat(2)}`,
    })

    dispatches.push({
      dispatch_id: dspId,
      room_id: room.room_id,
      task_id: 'tsk_size',
      origin: 'user',
      source_message_id: msgId,
      target_participant_id: 'par_a1',
      combo_snapshot: { combo_ref: 'codex:m1', combo_label: 'Codex · m1', model: 'm1', executor_id: 'codex' },
      instruction: body,
      context_sources: [...accumSources],
      context_refs: [...accumRefs],
      adoption: 'pending',
      state: 'settled',
      mode: 'implement',
      mode_source: 'user',
      idempotency_key: `idem_${idPad}`,
      created_at: T(sec + 1),
      submitted_at: T(sec + 2),
      settled_at: T(sec + 15),
    })

    executions.push({
      execution_id: exeId,
      dispatch_id: dspId,
      sequence: 1,
      executor_id: 'codex',
      runtime_id: 'local',
      executor_session_id: 'ses_codex_long',
      observed_state: 'completed',
      cold_start: i === 1,
      started_at: T(sec + 2),
      ended_at: T(sec + 15),
      last_observed_at: T(sec + 15),
      answer_digest: `sha256:ans_${idPad}`,
    })
  }

  return {
    roomId: room.room_id,
    room,
    approvalTier: 'auto',
    behaviors: [],
    outputCount: 0,
    participants,
    messages,
    dispatches,
    executions,
  }
}

test('AC-004 / SC-001：40 / 100 / 200 轮首帧 ≤ 256 KiB 且三档字节数相差 ≤ 10%', () => {
  const bytesByRound: Record<number, number> = {}
  for (const rounds of [40, 100, 200]) {
    const src = buildLongRoomSource(rounds)
    if (rounds === 200) {
      // 确认造数复现了 T014 的二次膨胀（原始 dispatches > 2 MiB）
      const rawDispatchesBytes = Buffer.byteLength(JSON.stringify(src.dispatches))
      assert.ok(rawDispatchesBytes > 2 * 1024 * 1024, `200 轮原始 dispatches 应 > 2 MiB，实际 ${rawDispatchesBytes}`)
    }
    const tracker = new RoomFollowTracker()
    const first = tracker.step(src)
    assert.ok(first !== undefined && first.type === 'snapshot')
    const bytes = Buffer.byteLength(JSON.stringify(first))
    bytesByRound[rounds] = bytes
    assert.ok(bytes <= MAX_SNAPSHOT_BYTES, `${rounds} 轮首帧 ${bytes} B 超过 256 KiB`)
  }

  const values = Object.values(bytesByRound)
  const min = Math.min(...values)
  const max = Math.max(...values)
  const diffRatio = (max - min) / min
  assert.ok(diffRatio <= 0.1, `三档首帧相差 ${(diffRatio * 100).toFixed(2)}% > 10%（${JSON.stringify(bytesByRound)}）`)
})

test('AC-004 / SC-002：200 轮 Room 中成员运行中一次执行状态变化的增量帧 ≤ 16 KiB', () => {
  const src = buildLongRoomSource(200)
  // 第 200 轮设为运行中
  const runningDispatches = src.dispatches.map((d, i) => (
    i === src.dispatches.length - 1 ? { ...d, state: 'submitted' as const, settled_at: undefined } : d
  ))
  const runningExecutions = src.executions.map((e, i) => (
    i === src.executions.length - 1 ? { ...e, observed_state: 'running' as const, ended_at: undefined } : e
  ))
  const s0: RoomFollowSource = { ...src, dispatches: runningDispatches, executions: runningExecutions }

  const tracker = new RoomFollowTracker()
  const first = tracker.step(s0)
  assert.ok(first !== undefined && first.type === 'snapshot')

  // 执行状态变化：running -> waiting_approval
  const waitingExecutions = runningExecutions.map((e, i) => (
    i === runningExecutions.length - 1 ? { ...e, observed_state: 'waiting_approval' as const, last_observed_at: T(200 * 30 + 20) } : e
  ))
  const delta = tracker.step({ ...s0, executions: waitingExecutions })
  assert.ok(delta !== undefined && delta.type === 'delta')
  const bytes = Buffer.byteLength(JSON.stringify(delta))
  assert.ok(bytes <= MAX_DELTA_BYTES, `单次执行状态变化增量帧 ${bytes} B 超过 16 KiB`)
})

test('F049-CODE-007：多 Room 真实门面取源与分页只扫描一次 executions 表，不随派工数线性增长且无跨 Room 混入', async () => {
  const fx = await coreFixture()
  try {
    const srcA = buildLongRoomSource(60)
    const srcB = buildLongRoomSource(20)
    const seed = async (src: RoomFollowSource, suffix: string) => {
      await fx.store.put('rooms', src.room!)
      for (const p of src.participants) await fx.store.put('participants', { ...p, participant_id: `${p.participant_id}_${suffix}` })
      for (const m of src.messages) {
        await fx.store.put('messages', {
          ...m,
          message_id: `${m.message_id}_${suffix}`,
          author_participant_id: `${m.author_participant_id}_${suffix}`,
          mentions: m.mentions.map(x => `${x}_${suffix}`),
        })
      }
      for (const d of src.dispatches) {
        await fx.store.put('dispatches', {
          ...d,
          dispatch_id: `${d.dispatch_id}_${suffix}`,
          source_message_id: d.source_message_id === undefined ? undefined : `${d.source_message_id}_${suffix}`,
          target_participant_id: `${d.target_participant_id}_${suffix}`,
        })
      }
      for (const e of src.executions) {
        await fx.store.put('executions', {
          ...e,
          execution_id: `${e.execution_id}_${suffix}`,
          dispatch_id: `${e.dispatch_id}_${suffix}`,
        })
      }
    }
    await seed(srcA, 'a')
    await seed(srcB, 'b')

    let execScans = 0
    const origList = fx.store.list.bind(fx.store)
    const spiedStore = new Proxy(fx.store, {
      get(target, prop) {
        if (prop === 'list') {
          return (table: Parameters<typeof origList>[0]) => {
            if (table === 'executions') execScans++
            return origList(table)
          }
        }
        const v = Reflect.get(target, prop, target)
        return typeof v === 'function' ? v.bind(target) : v
      },
    })

    const executors = new FakeExecutors()
    const facade = await createCoreFacade({
      store: spiedStore,
      operations: fx.operations,
      now: fx.now,
      executors,
      runtimes: executors,
      readSessionEvents: executors.readSessionEvents,
      subscribeChanges: () => () => {},
      fallbackWorkspace: '/fixture/workspace',
      scratch: fakeScratch(),
    })
    try {
      // 1) roomFollowSource：60 个派工也只扫 1 次 executions 表
      execScans = 0
      const followSrc = facade.roomFollowSource(srcA.roomId)
      assert.equal(execScans, 1, `roomFollowSource 应只扫 1 次 executions 表，实际 ${execScans} 次`)
      assert.equal(followSrc.dispatches.length, 60)
      assert.equal(followSrc.executions.length, 60)
      assert.equal(followSrc.executions.every(e => e.execution_id.endsWith('_a')), true, '不得混入其它 Room 的执行')

      // 2) roomPage：分页同样只扫 1 次 executions 表
      execScans = 0
      const cursor = encodeRoomCursor({ at: T(31 * 30), id: 'msg_0031_a' }, srcA.roomId)
      const page = facade.roomPage({ roomId: srcA.roomId, before: cursor })
      assert.equal('ok' in page, false)
      assert.equal(execScans, 1, `roomPage 应只扫 1 次 executions 表，实际 ${execScans} 次`)

      // 3) 与 roomView 派生出的执行列表逐条一致（顺序与内容完全等价，且不混入其它 Room）
      const view = await facade.roomView(srcA.roomId)
      assert.deepEqual(followSrc.executions, view.executions)
    } finally {
      await facade.close()
    }
  } finally {
    await fx.close()
  }
})
