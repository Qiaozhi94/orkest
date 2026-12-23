/**
 * F049 T010（AC-002 / FR-002 / FR-003 / IR-002）—— 单元切分、分页、192 KiB 字节上限、游标与推荐确认迁移。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { Dispatch, ExecutionRef, Room, RoomMessage } from '@qiaozhi/orkest-core-domain'
import { ROOM_PAGE_MAX_BYTES, ROOM_PAGE_UNITS, roomPageOf, roomSnapshotOf } from '../src/room-follow.ts'
import type { RoomFollowSource, RoomPage } from '../src/room-follow.ts'

const T = (sec: number): string => new Date(Date.UTC(2026, 8, 23, 10, 0, sec)).toISOString()

function baseSource(overrides: Partial<RoomFollowSource> = {}): RoomFollowSource {
  const room: Room = {
    room_id: 'room_page',
    title: '分页测试',
    state: 'active',
    created_at: T(0),
  }
  return {
    roomId: 'room_page',
    room,
    approvalTier: 'standard',
    behaviors: [],
    outputCount: 0,
    participants: [],
    messages: [],
    dispatches: [],
    executions: [],
    ...overrides,
  }
}

function msg(seq: number, body = `第 ${seq} 条消息`, sec = seq * 10): RoomMessage {
  return {
    message_id: `msg_${String(seq).padStart(4, '0')}`,
    room_id: 'room_page',
    seq,
    author_participant_id: 'par_u',
    body,
    mentions: [],
    body_digest: `sha256:m_${seq}`,
    created_at: T(sec),
  }
}

function dsp(id: string, sec: number, overrides: Partial<Dispatch> = {}): Dispatch {
  return {
    dispatch_id: id,
    room_id: 'room_page',
    origin: 'user',
    target_participant_id: 'par_a1',
    combo_snapshot: { combo_label: 'Codex', model: 'm1', executor_id: 'codex' },
    instruction: 'inst',
    context_sources: [],
    adoption: 'pending',
    state: 'settled',
    idempotency_key: `idem_${id}`,
    created_at: T(sec),
    ...overrides,
  }
}

function exec(id: string, dispatchId: string, sequence: number): ExecutionRef {
  return {
    execution_id: id,
    dispatch_id: dispatchId,
    sequence,
    executor_id: 'codex',
    runtime_id: 'local',
    executor_session_id: `ses_${id}`,
    observed_state: 'completed',
    cold_start: true,
    started_at: T(1),
    ended_at: T(2),
    last_observed_at: T(2),
  }
}

function assertPage(v: RoomPage | { ok: false; code: string }): RoomPage {
  assert.equal('ok' in v, false, `预期分页结果，得到拒绝：${JSON.stringify(v)}`)
  return v as RoomPage
}

test('AC-002：30 单元分页、消息与它的多个派工不拆页、无来源派工自成单元、页内带全部执行、翻到底覆盖全量且无重复', () => {
  const messages: RoomMessage[] = []
  const dispatches: Dispatch[] = []
  const executions: ExecutionRef[] = []

  // 造 65 个单元：其中边界单元 msg_0036 带 3 个派工；另外穿插 5 个无来源消息的派工
  for (let i = 1; i <= 60; i++) {
    messages.push(msg(i, `消息 ${i}`, i * 10))
    if (i === 36) {
      for (let k = 1; k <= 3; k++) {
        const d = dsp(`dsp_36_${k}`, i * 10 + k, { source_message_id: 'msg_0036' })
        dispatches.push(d)
        executions.push(exec(`exe_36_${k}_1`, d.dispatch_id, 1))
        executions.push(exec(`exe_36_${k}_2`, d.dispatch_id, 2))
      }
    } else if (i % 5 === 0) {
      const d = dsp(`dsp_m_${i}`, i * 10 + 1, { source_message_id: `msg_${String(i).padStart(4, '0')}` })
      dispatches.push(d)
      executions.push(exec(`exe_m_${i}_1`, d.dispatch_id, 1))
    }
  }
  for (let j = 1; j <= 5; j++) {
    const d = dsp(`dsp_solo_${j}`, j * 100 + 5, { origin: 'member_recommended', state: 'proposed', instruction: `solo ${j}` })
    dispatches.push(d)
    executions.push(exec(`exe_solo_${j}_1`, d.dispatch_id, 1))
    executions.push(exec(`exe_solo_${j}_2`, d.dispatch_id, 2))
  }

  const src = baseSource({ messages, dispatches, executions })
  const pages: RoomPage[] = []
  let page = roomSnapshotOf(src).frame.page
  pages.push(page)
  while (page.hasMore) {
    assert.ok(page.cursor, 'hasMore=true 时必须带游标')
    page = assertPage(roomPageOf(src, page.cursor))
    pages.push(page)
  }
  assert.equal(page.hasMore, false)
  assert.equal(page.cursor, undefined)
  assert.equal(pages.length, 3, '65 个单元按 30 / 30 / 5 分为 3 页')

  // 检查边界消息 msg_0036 与其 3 个派工同在一页，且每个派工带全部 2 次执行
  const p36 = pages.find(p => p.messages.some(m => m.message_id === 'msg_0036'))!
  assert.ok(p36)
  for (let k = 1; k <= 3; k++) {
    assert.ok(p36.dispatches.some(d => d.dispatch_id === `dsp_36_${k}`), `dsp_36_${k} 必须与 msg_0036 同页`)
    const exs = p36.executions.filter(e => e.dispatch_id === `dsp_36_${k}`).map(e => e.sequence)
    assert.deepEqual(exs, [1, 2], '页里带派工的全部执行，按 sequence 升序')
  }

  // 所有页并起来恰好覆盖全部消息、派工与执行，且无重复
  const allMsgIds = pages.flatMap(p => p.messages.map(m => m.message_id))
  const allDspIds = pages.flatMap(p => p.dispatches.map(d => d.dispatch_id))
  const allExecIds = pages.flatMap(p => p.executions.map(e => e.execution_id))
  assert.equal(new Set(allMsgIds).size, allMsgIds.length, '消息不能跨页重复')
  assert.equal(new Set(allDspIds).size, allDspIds.length, '派工不能跨页重复')
  assert.equal(new Set(allExecIds).size, allExecIds.length, '执行不能跨页重复')
  assert.deepEqual(new Set(allMsgIds), new Set(messages.map(m => m.message_id)))
  assert.deepEqual(new Set(allDspIds), new Set(dispatches.map(d => d.dispatch_id)))
  assert.deepEqual(new Set(allExecIds), new Set(executions.map(e => e.execution_id)))
  assert.equal(ROOM_PAGE_UNITS, 30)
})

test('AC-002：累计字节超过 192 KiB 即停（不收下一个单元），但第一个单元超限时仍至少返回 1 个', () => {
  assert.equal(ROOM_PAGE_MAX_BYTES, 192 * 1024)
  // 场景 A：每个单元 ~70 KiB，前 2 个 ~140 KiB <= 192 KiB，第 3 个会使页 > 192 KiB -> 第 1 页只收 2 个
  const chunk70k = 'A'.repeat(70 * 1024)
  const srcA = baseSource({
    messages: [msg(1, chunk70k, 10), msg(2, chunk70k, 20), msg(3, chunk70k, 30), msg(4, chunk70k, 40)],
  })
  const p1 = roomSnapshotOf(srcA).frame.page
  assert.equal(p1.messages.length, 2)
  assert.deepEqual(p1.messages.map(m => m.message_id), ['msg_0003', 'msg_0004'])
  assert.ok(Buffer.byteLength(JSON.stringify(p1)) <= ROOM_PAGE_MAX_BYTES)
  assert.equal(p1.hasMore, true)

  const p2 = assertPage(roomPageOf(srcA, p1.cursor!))
  assert.deepEqual(p2.messages.map(m => m.message_id), ['msg_0001', 'msg_0002'])
  assert.equal(p2.hasMore, false)

  // 场景 B：最新单个单元本身 > 192 KiB -> 仍至少返回这 1 个单元，不死循环
  const huge = '你'.repeat(70 * 1024) // UTF-8 约 210 KiB
  const srcB = baseSource({ messages: [msg(1, 'normal', 10), msg(2, huge, 20)] })
  const pb1 = roomSnapshotOf(srcB).frame.page
  assert.deepEqual(pb1.messages.map(m => m.message_id), ['msg_0002'])
  assert.equal(pb1.hasMore, true)
  const pb2 = assertPage(roomPageOf(srcB, pb1.cursor!))
  assert.deepEqual(pb2.messages.map(m => m.message_id), ['msg_0001'])
  assert.equal(pb2.hasMore, false)
})

test('AC-002：推荐确认前后分别落在提议时刻的单元与确认消息的单元', () => {
  // 提议时刻在最早期（t=5），中间隔 35 条消息，确认消息在最新（t=500）
  const messages = Array.from({ length: 35 }, (_, i) => msg(i + 1, `m${i + 1}`, (i + 1) * 10))
  const proposed = dsp('dsp_rec', 5, { origin: 'member_recommended', state: 'proposed', instruction: '提议内容' })

  // 确认前：dsp_rec 是独立单元（t=5），不在最近 30 条窗口里，翻到第 2 页才出现
  const beforeSrc = baseSource({ messages, dispatches: [proposed] })
  const beforeP1 = roomSnapshotOf(beforeSrc).frame.page
  assert.equal(beforeP1.dispatches.some(d => d.dispatch_id === 'dsp_rec'), false)
  const beforeP2 = assertPage(roomPageOf(beforeSrc, beforeP1.cursor!))
  assert.equal(beforeP2.dispatches.some(d => d.dispatch_id === 'dsp_rec'), true)

  // 确认后：产生确认消息 msg_0036（t=500），dsp_rec.source_message_id 指向 msg_0036 -> 迁入最新一页
  const confirmMsg = msg(36, '确认执行', 500)
  const confirmed = { ...proposed, state: 'pending_start' as const, source_message_id: confirmMsg.message_id }
  const afterSrc = baseSource({ messages: [...messages, confirmMsg], dispatches: [confirmed] })
  const afterP1 = roomSnapshotOf(afterSrc).frame.page
  assert.equal(afterP1.messages.some(m => m.message_id === 'msg_0036'), true)
  assert.equal(afterP1.dispatches.some(d => d.dispatch_id === 'dsp_rec'), true)
  const afterP2 = assertPage(roomPageOf(afterSrc, afterP1.cursor!))
  assert.equal(afterP2.dispatches.some(d => d.dispatch_id === 'dsp_rec'), false, '迁移后不再留在旧页')
})

test('AC-002 / IR-002：非法游标返回 invalid_cursor，Room 不存在返回 room_not_found', () => {
  const src = baseSource({ messages: [msg(1), msg(2)] })
  for (const bad of ['', 'not-base64!!!', Buffer.from('{}').toString('base64url'), Buffer.from(JSON.stringify({ at: T(10), id: 'msg_0001', room: 'other_room' })).toString('base64url')]) {
    const res = roomPageOf(src, bad)
    assert.equal('ok' in res && res.ok === false, true, `预期拒绝：${bad}`)
    assert.equal((res as { code: string }).code, 'invalid_cursor')
  }

  const missingSrc = baseSource({ room: null })
  const validShape = Buffer.from(JSON.stringify({ at: T(10), id: 'msg_0001', room: 'room_page' })).toString('base64url')
  const res = roomPageOf(missingSrc, validShape)
  assert.equal('ok' in res && res.ok === false, true)
  assert.equal((res as { code: string }).code, 'room_not_found')
})

test('F049-CODE-009：游标必须通过规范 base64url 往返校验，拒绝残缺尾字符；原单元迁移后合法游标仍可翻页', () => {
  const messages = Array.from({ length: 35 }, (_, i) => msg(i + 1, `m${i + 1}`, (i + 1) * 10))
  const proposed = dsp('dsp_rec', 60, { origin: 'member_recommended', state: 'proposed', instruction: '提议' })
  const src = baseSource({ messages, dispatches: [proposed] })
  const p1 = roomSnapshotOf(src).frame.page
  assert.ok(p1.cursor !== undefined)

  // 88 字符规范游标追加单字符 'A'（89 字符，非合法 base64url 长度）必须拒绝
  const canonical88 = Buffer.from(JSON.stringify({ at: '2026-12-23T00:00:00.000Z', id: 'msg_001', room: 'room_abc' }), 'utf8').toString('base64url')
  assert.equal(canonical88.length, 88)
  const srcAbc = baseSource({ room: { room_id: 'room_abc', title: 'abc', state: 'active', created_at: T(0) }, roomId: 'room_abc', messages: [msg(1)] })
  const bad89 = roomPageOf(srcAbc, `${canonical88}A`)
  assert.equal('ok' in bad89 && bad89.ok === false, true, '88 字符游标追加 A 必须拒绝')
  assert.equal((bad89 as { code: string }).code, 'invalid_cursor')

  // 追加单字符 / 篡改末尾冗余位 / 附加空格均拒绝
  for (const mutated of [`${p1.cursor}A`, `${p1.cursor}==`, `${p1.cursor} `, Buffer.from(` ${JSON.stringify({ at: T(60), id: 'msg_0006', room: 'room_page' })}`).toString('base64url')]) {
    const r = roomPageOf(src, mutated)
    assert.equal('ok' in r && r.ok === false, true, `应拒绝非规范游标：${mutated}`)
    assert.equal((r as { code: string }).code, 'invalid_cursor')
  }

  // 原游标锚定在 dsp_rec（t=60）时，即便 dsp_rec 随后被确认并迁到最新消息（t=500），旧合法游标仍可翻出更早的单元
  const cursorAtRec = Buffer.from(JSON.stringify({ at: T(60), id: 'dsp_rec', room: 'room_page' }), 'utf8').toString('base64url')
  const confirmMsg = msg(36, '确认', 500)
  const migratedSrc = baseSource({
    messages: [...messages, confirmMsg],
    dispatches: [{ ...proposed, state: 'pending_start', source_message_id: confirmMsg.message_id }],
  })
  const older = assertPage(roomPageOf(migratedSrc, cursorAtRec))
  assert.equal(older.messages.length, 5, '原单元迁走后仍应按旧位置翻出 t < 60 的 5 条更早消息')
  assert.equal(older.messages.every(m => m.seq <= 5), true)
})
