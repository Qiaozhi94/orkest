/**
 * F014 T005（`DR-004` / `DR-005`；design §3；静默失效 #2 / #7 / #11）——Dispatch / ExecutionRef / RoomParticipant 的 optional 追加，
 * 以及两处枚举扩大（`failure_code` 追加 `session_unavailable`、`context_refs.role` 追加 `session_summary`）。
 *
 * 锁：旧记录原样通过、不回填；新字段被识别（不被静默剥离）、非法值当场拒；写入后重启原样读回。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { CORE_FAILURE_CODES, DISPATCH_FAILURE_CODES, type Dispatch, type ExecutionRef, type RoomParticipant } from '@qiaozhi/orkest-core-domain'

import { createCoreStore, recordSchemas } from '../src/index.ts'
import { bootRealDomain, tempRoot } from './support/real-domain.ts'

const AT = '2026-10-31T10:00:00.000Z'
const LEGACY_DISPATCH = {
  dispatch_id: 'dsp_legacy', room_id: 'rom_1', origin: 'user', target_participant_id: 'par_1', combo_snapshot: { executorId: 'claude-code' },
  instruction: '做点事', context_sources: [], adoption: 'pending', state: 'settled', idempotency_key: 'idm_1', created_at: AT,
} as const satisfies Dispatch
const LEGACY_EXECUTION = {
  execution_id: 'exe_legacy', dispatch_id: 'dsp_legacy', sequence: 1, executor_id: 'claude-code', runtime_id: 'local',
  executor_session_id: 'ses_1', observed_state: 'completed', cold_start: false, last_observed_at: AT,
} as const satisfies ExecutionRef
const LEGACY_PARTICIPANT = { participant_id: 'par_1', room_id: 'rom_1', kind: 'agent', state: 'active', joined_at: AT } as const satisfies RoomParticipant

test('旧记录（无 F014 字段）原样通过', () => {
  assert.deepEqual(recordSchemas.dispatches.parse(LEGACY_DISPATCH), LEGACY_DISPATCH)
  assert.deepEqual(recordSchemas.executions.parse(LEGACY_EXECUTION), LEGACY_EXECUTION)
  assert.deepEqual(recordSchemas.participants.parse(LEGACY_PARTICIPANT), LEGACY_PARTICIPANT)
})

test('Dispatch 的 F014 字段被识别：failure_resets_at / failure_limit_scope / purpose / session_summary_of', () => {
  const d = {
    ...LEGACY_DISPATCH, state: 'failed', failure_code: 'rate_limited', failure_resets_at: 1_761_908_400_000, failure_limit_scope: 'account',
    purpose: 'session_summary', session_summary_of: 'dsp_summary',
  } as const satisfies Dispatch
  assert.deepEqual(recordSchemas.dispatches.parse(d), d)
  assert.equal(recordSchemas.dispatches.safeParse({ ...d, failure_limit_scope: 'model' }).success, false, 'limitScope 词表外即拒')
  assert.equal(recordSchemas.dispatches.safeParse({ ...d, purpose: 'other' }).success, false, 'purpose 词表外即拒')
  assert.equal(recordSchemas.dispatches.safeParse({ ...d, failure_resets_at: -1 }).success, false, '重置时刻是非负 epoch ms')
})

test('failure_code 枚举扩大：session_unavailable 是 Core 自有码，可落盘', () => {
  assert.ok((CORE_FAILURE_CODES as readonly string[]).includes('session_unavailable'))
  assert.ok((DISPATCH_FAILURE_CODES as readonly string[]).includes('session_unavailable'))
  assert.ok(recordSchemas.dispatches.safeParse({ ...LEGACY_DISPATCH, state: 'failed', failure_code: 'session_unavailable' }).success)
})

test('context_refs.role 枚举扩大：session_summary 可落盘', () => {
  const ref = { kind: 'answer', id: 'dsp_summary', role: 'session_summary', delivery: 'rendered' } as const
  assert.ok(recordSchemas.dispatches.safeParse({ ...LEGACY_DISPATCH, context_refs: [ref] }).success)
})

test('ExecutionRef 的上下文占用字段被识别，非负整数', () => {
  const e = { ...LEGACY_EXECUTION, context_used: 120_000, context_window: 200_000 } as const satisfies ExecutionRef
  assert.deepEqual(recordSchemas.executions.parse(e), e)
  assert.equal(recordSchemas.executions.safeParse({ ...e, context_window: 0 }).success, false, '窗口必须为正')
  assert.equal(recordSchemas.executions.safeParse({ ...e, context_used: 1.5 }).success, false, '占用是整数')
})

test('RoomParticipant 的 session_rotation 被识别；voided_at 可选', () => {
  const p = { ...LEGACY_PARTICIPANT, session_rotation: { summary_dispatch_id: 'dsp_summary', requested_at: 1 } } as const satisfies RoomParticipant
  assert.deepEqual(recordSchemas.participants.parse(p), p)
  const voided = { ...p, session_rotation: { ...p.session_rotation, voided_at: 2 } } as const satisfies RoomParticipant
  assert.deepEqual(recordSchemas.participants.parse(voided), voided)
  assert.equal(recordSchemas.participants.safeParse({ ...p, session_rotation: { requested_at: 1 } }).success, false, '缺摘要派工 id 即拒')
})

test('新字段写入后重启原样读回；旧记录不回填', async () => {
  const tmp = await tempRoot()
  try {
    const a = await bootRealDomain(tmp.root)
    const s1 = createCoreStore(a.facility)
    await s1.open()
    await s1.put('dispatches', LEGACY_DISPATCH)
    await s1.put('dispatches', { ...LEGACY_DISPATCH, dispatch_id: 'dsp_new', purpose: 'session_summary', failure_resets_at: 5 })
    await s1.put('participants', { ...LEGACY_PARTICIPANT, participant_id: 'par_rot', session_rotation: { summary_dispatch_id: 'dsp_new', requested_at: 3, voided_at: 4 } })
    await s1.put('executions', { ...LEGACY_EXECUTION, execution_id: 'exe_ctx', context_used: 10, context_window: 20 })
    await s1.close()
    await a.dispose()

    const b = await bootRealDomain(tmp.root)
    const s2 = createCoreStore(b.facility)
    await s2.open()
    assert.equal(s2.get('dispatches', 'dsp_legacy')?.purpose, undefined, '旧记录不回填 purpose')
    assert.equal(s2.get('dispatches', 'dsp_new')?.purpose, 'session_summary')
    assert.equal(s2.get('dispatches', 'dsp_new')?.failure_resets_at, 5)
    assert.deepEqual(s2.get('participants', 'par_rot')?.session_rotation, { summary_dispatch_id: 'dsp_new', requested_at: 3, voided_at: 4 })
    assert.equal(s2.get('executions', 'exe_ctx')?.context_window, 20)
    await s2.close()
    await b.dispose()
  } finally { await tmp.cleanup() }
})
