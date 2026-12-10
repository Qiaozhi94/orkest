/**
 * F004 T011：`dispatches` 表追加字段、失败码与状态机事件（spec DR-001–DR-006、AC-012；design §3）。
 *
 * 锁住四件会静默失效的事：
 * 1. F003 时期的记录（没有任何 F004 字段）在新 schema 下原样读回，不回填、不被 `backup-and-skip` 挪走（静默失效清单 #2 / #7）；
 * 2. F004 字段全部登记进 schema——漏登记的字段会被 zod 静默剥离，写进去读不回来；
 * 3. 枚举是封闭词表（模式、角色、下发情况、方向、独立性结论），拼错的值被拒；
 * 4. 三个装配失败码是 Core 自有码，经 `assembly_failed` 事件落盘，不借 `start_rejected`（DOC-033）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { CORE_FAILURE_CODES, DISPATCH_FAILURE_CODES, transitionDispatch, WORK_MODES } from '@qiaozhi/orkest-core-domain'
import type { Dispatch } from '@qiaozhi/orkest-core-domain'

import { CORE_DOMAIN_SPEC, createCoreStore, recordSchemas } from '../src/index.ts'
import { bootRealDomain, tempRoot } from './support/real-domain.ts'

const AT = '2026-09-24T10:00:00.000Z'

/** F003 形状：只有 F003 的字段。 */
const LEGACY = {
  dispatch_id: 'dsp_legacy', room_id: 'rom_1', task_id: 'tsk_1', origin: 'user', source_message_id: 'msg_1', target_participant_id: 'par_a',
  combo_snapshot: { executor_id: 'codex', model: 'gpt-5-codex' }, instruction: '@codex 干活', context_sources: ['tsk_1', 'msg_1'],
  adoption: 'pending', state: 'settled', idempotency_key: 'k1', created_at: AT, submitted_at: AT, settled_at: AT,
} as const satisfies Dispatch

/** F004 全字段。 */
const FULL = {
  ...LEGACY,
  dispatch_id: 'dsp_verify', state: 'submitted', settled_at: undefined,
  mode: 'verify', mode_source: 'user',
  context_policy: {
    mode: 'verify', mode_source: 'user', overridden: true,
    override: { removed: [{ kind: 'task', id: 'tsk_1' }], expanded: false }, direction: 'narrowed',
  },
  context_refs: [
    { kind: 'answer', id: 'dsp_impl', role: 'result', delivery: 'rendered' },
    { kind: 'instruction', id: 'msg_2', role: 'instruction', delivery: 'rendered' },
    { kind: 'answer', id: 'dsp_plan', role: 'plan', delivery: 'omitted' },
  ],
  independence: { verdict: 'independent', newSession: true, newParticipant: true, sameCombo: false, expanded: false, subjectDispatchId: 'dsp_impl' },
  context_manual: false,
  subject_dispatch_id: 'dsp_impl',
  paste_marks: [{ start: 3, end: 48 }],
} as const
const { settled_at: _unused, ...FULL_RECORD } = FULL

test('F003 形状的派工：新 schema 解析后与原记录逐字段相等，不出现任何 F004 字段', () => {
  const parsed = recordSchemas.dispatches.parse(LEGACY)
  assert.deepEqual(parsed, LEGACY)
  for (const k of ['mode', 'mode_source', 'context_policy', 'context_refs', 'independence', 'context_manual', 'subject_dispatch_id', 'paste_marks']) {
    assert.equal(k in parsed, false, `不得回填 ${k}`)
  }
})

test('F004 全字段原样保留（没有字段被 zod 静默剥离）', () => {
  assert.deepEqual(recordSchemas.dispatches.parse(FULL_RECORD), FULL_RECORD)
})

test('真实 domain：F003 记录与 F004 记录混存，重启后都原样读回，不进备份跳过', async () => {
  const tmp = await tempRoot()
  try {
    const a = await bootRealDomain(tmp.root)
    const s1 = createCoreStore(a.facility)
    await s1.open()
    await s1.put('dispatches', LEGACY)
    await s1.put('dispatches', FULL_RECORD as unknown as Dispatch)
    await s1.close()
    await a.dispose()

    const b = await bootRealDomain(tmp.root)
    const s2 = createCoreStore(b.facility)
    await s2.open()
    assert.deepEqual(s2.get('dispatches', LEGACY.dispatch_id), LEGACY)
    assert.deepEqual(s2.get('dispatches', FULL_RECORD.dispatch_id), FULL_RECORD)
    await s2.close()
    await b.dispose()
  } finally { await tmp.cleanup() }
})

test('不升版本号：version 1、compatibleVersions 为空（design §3 / DQ-003）', () => {
  assert.equal(CORE_DOMAIN_SPEC.version, 1)
  assert.deepEqual(CORE_DOMAIN_SPEC.compatibleVersions ?? [], [])
})

test('封闭词表：模式、来源、角色、下发情况、方向、独立性结论拒绝词表外的值', () => {
  // F016 T004：只追加 execute（DR-004）。
  assert.deepEqual([...WORK_MODES], ['discuss', 'plan', 'implement', 'verify', 'rework', 'research', 'execute'])
  const refAt = (patch: Record<string, unknown>) => ({ ...FULL_RECORD, context_refs: [{ ...FULL_RECORD.context_refs[0], ...patch }] })
  const bad: [string, Record<string, unknown>][] = [
    ['mode', { ...FULL_RECORD, mode: 'review' }],
    ['mode_source', { ...FULL_RECORD, mode_source: 'coordinator' }],
    // F033 追加了 file 类（检视对象为文件路径），词表外的值换一个
    ['context_refs.kind', refAt({ kind: 'blob' })],
    ['context_refs.role', refAt({ role: 'output' })],
    ['context_refs.delivery', refAt({ delivery: 'skipped' })],
    ['context_policy.direction', { ...FULL_RECORD, context_policy: { ...FULL_RECORD.context_policy, direction: 'widened' } }],
    ['independence.verdict', { ...FULL_RECORD, independence: { ...FULL_RECORD.independence, verdict: 'unknown' } }],
    ['paste_marks.start', { ...FULL_RECORD, paste_marks: [{ start: -1, end: 2 }] }],
    ['paste_marks.end', { ...FULL_RECORD, paste_marks: [{ start: 0, end: 1.5 }] }],
  ]
  for (const [label, record] of bad) assert.equal(recordSchemas.dispatches.safeParse(record).success, false, label)
})

test('三个装配失败码是 Core 自有码：进 CORE_FAILURE_CODES 与 DISPATCH_FAILURE_CODES，schema 接受', () => {
  for (const code of ['missing_source', 'unreadable_source', 'verify_session_reuse'] as const) {
    assert.ok((CORE_FAILURE_CODES as readonly string[]).includes(code), `${code} 不在 CoreFailureCode`)
    assert.ok((DISPATCH_FAILURE_CODES as readonly string[]).includes(code), `${code} 不在 DISPATCH_FAILURE_CODES`)
    assert.ok(recordSchemas.dispatches.safeParse({ ...LEGACY, state: 'failed', failure_code: code }).success, code)
  }
})

test('assembly_failed：pending_start → failed(code)；已交给执行器之后不接受', () => {
  for (const code of ['missing_source', 'unreadable_source', 'verify_session_reuse'] as const) {
    assert.deepEqual(transitionDispatch({ state: 'pending_start' }, { type: 'assembly_failed', code }), { ok: true, next: { state: 'failed', failure_code: code } })
    assert.equal(transitionDispatch({ state: 'submitted' }, { type: 'assembly_failed', code }).ok, false)
  }
})
