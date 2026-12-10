/**
 * F005 T015：存储扩展（design §3；DR-001 / DR-002 / DR-003 / DR-006 / DR-007；TR-001 / TR-002）。
 *
 * 锁住会静默失效的四件事：
 * 1. **旧 domain 升级**：只有 8 张表的旧目录用新的 12 表 spec 重开——F003 / F004 记录原样读回、不进备份跳过，新表可写（真实 domain 实测）；
 * 2. F005 字段全部登记进 schema：漏登记会被 zod 静默剥离，写进去读不回来；
 * 3. 写入一律经 `CoreStore.put`，坏值当场被拒（静默失效清单 #11）；协作元信息是封闭字段集合，多一个字段就过不了；
 * 4. 带 `/` 的 combo_ref 作为字段保存、存储键是它的哈希（DR-003）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import type { CollabMetaSnapshot, ComboTier, CoordinatorCall, Dispatch, ExecutionRef, HandoffSuggestion } from '@qiaozhi/orkest-core-domain'

import { CORE_DOMAIN_SPEC, CORE_DOMAIN_UNIT, createCoreStore, recordSchemas } from '../src/index.ts'
import { bootRealDomain, tempRoot } from './support/real-domain.ts'

const AT = '2026-09-25T10:00:00.000Z'

const LEGACY_DISPATCH = {
  dispatch_id: 'dsp_legacy', room_id: 'rom_1', task_id: 'tsk_1', origin: 'user', source_message_id: 'msg_1', target_participant_id: 'par_a',
  combo_snapshot: { executor_id: 'codex' }, instruction: '@codex 干活', context_sources: ['tsk_1'], adoption: 'pending',
  state: 'settled', idempotency_key: 'k1', created_at: AT, submitted_at: AT, settled_at: AT, mode: 'implement', mode_source: 'default',
} as const satisfies Dispatch
const LEGACY_EXECUTION = {
  execution_id: 'exe_legacy', dispatch_id: 'dsp_legacy', sequence: 1, executor_id: 'codex', runtime_id: 'local', executor_session_id: 'ses_1',
  observed_state: 'completed', cold_start: true, last_observed_at: AT,
} as const satisfies ExecutionRef

const RECOMMENDED = {
  dispatch_id: 'dsp_rec', room_id: 'rom_1', task_id: 'tsk_1', origin: 'member_recommended', target_participant_id: 'par_b',
  combo_snapshot: { executor_id: 'claude-code' }, instruction: '（成员建议）额度用完', context_sources: [], adoption: 'pending',
  state: 'proposed', idempotency_key: 'dsp_rec', created_at: AT, parent_dispatch_id: 'dsp_legacy', mode: 'verify',
  recommendation: {
    source: 'member', suggestion_id: 'hs_1', action: 'pause_until_quota', rule: 'member_handoff', reason: '额度用完',
    modified_from: { combo_ref: 'codex/x', mode: 'implement', instruction: '原指令' },
  },
  recommendation_outcome: 'accepted_modified', not_before: AT, collab_meta_snapshot_id: 'cms_1', confirmed_at: AT,
  schedule_check: { at: AT, result: 'postponed' }, postponed_from: AT,
} as const satisfies Dispatch

const SUGGESTION: HandoffSuggestion = {
  id: 'hs_1', dispatch_id: 'dsp_legacy', execution_id: 'exe_legacy', call_seq: 2, args: { action: 'deploy', mode: 42 },
  verdict: 'lapsed', reasons: [{ code: 'quota_exhausted', text: '额度已不足' }], lapsed_at: AT, observed_via: 'observed', created_at: AT,
}
const TIER: ComboTier = { id: 'ct_hash', combo_ref: 'claude-code/cli-login/claude%2Fsonnet/high', tier: 'standard', source: 'user', basis: '用户覆盖', updated_at: AT }
const SNAPSHOT: CollabMetaSnapshot = {
  id: 'cms_1',
  content: {
    combos: [{ combo_ref: 'codex/x', label: 'Codex', quota: { state: 'exhausted', windows: [{ label: '5h', usedPercent: 100, resetsAt: 9 }] }, in_flight: false }],
    task: { goal: 'g' }, round: 1, members: [{ participant_id: 'par_a', combo_ref: 'codex/x', seq: 1, state: 'done' }],
  },
  created_at: AT,
}
const CALL: CoordinatorCall = {
  id: 'cc_1', room_id: 'rom_1', trigger: 'conflict', initiated_by: 'system', group_id: 'msg_1', subject_dispatch_id: 'dsp_legacy',
  carrier_combo_ref: 'dsh-native/deepseek/v4', collab_meta_snapshot_id: 'cms_1', suggestion_ids: ['hs_1'], input_fields: ['suggestions', 'collab_meta'],
  outcome: 'failed', failure_reason: 'no_tool_call', duration_ms: 1200, created_at: AT,
}

/** 旧 spec：F004 时期的 8 张表（同名同版本），用来构造「升级之前」的真实目录。 */
function legacySpec() {
  const tables = ['tasks', 'rooms', 'participants', 'messages', 'dispatches', 'executions', 'operations', 'idempotency'] as const
  return defineDomain({
    ...CORE_DOMAIN_SPEC,
    tables: Object.fromEntries(tables.map(name => [name, domainTable<string, unknown>(recordSchemas[name])])),
  } as never)
}

test('旧 domain 升级：8 表目录用 12 表 spec 重开——旧记录原样读回、不进备份跳过，新表可写', async () => {
  const tmp = await tempRoot()
  try {
    const a = await bootRealDomain(tmp.root)
    const old = await a.facility.open(legacySpec()) as { table(n: string): { put(k: string, v: unknown): Promise<void> }; close(): Promise<void> }
    await old.table('dispatches').put(LEGACY_DISPATCH.dispatch_id, LEGACY_DISPATCH)
    await old.table('executions').put(LEGACY_EXECUTION.execution_id, LEGACY_EXECUTION)
    await old.close()
    await a.dispose()

    const b = await bootRealDomain(tmp.root)
    const store = createCoreStore(b.facility)
    await store.open()
    assert.deepEqual(store.get('dispatches', LEGACY_DISPATCH.dispatch_id), LEGACY_DISPATCH, 'F003 / F004 派工原样读回，不回填 F005 字段')
    assert.deepEqual(store.get('executions', LEGACY_EXECUTION.execution_id), LEGACY_EXECUTION, '历史执行没有 host_tools_available（= 未知）')
    await store.put('coordinator_calls', CALL)
    assert.deepEqual(store.get('coordinator_calls', CALL.id), CALL)
    await store.close()
    await b.dispose()
  } finally { await tmp.cleanup() }
})

test('F007 IR-005：host_tools_unavailable_reason = stub_unavailable 可经 CoreStore.put 写入、重启后原样读回；旧记录照常读', async () => {
  const tmp = await tempRoot()
  try {
    const a = await bootRealDomain(tmp.root)
    const s1 = createCoreStore(a.facility)
    await s1.open()
    await s1.put('executions', LEGACY_EXECUTION)
    await s1.put('executions', { ...LEGACY_EXECUTION, execution_id: 'exe_stub', host_tools_available: [], host_tools_unavailable_reason: 'stub_unavailable' })
    await s1.close()
    await a.dispose()

    const b = await bootRealDomain(tmp.root)
    const s2 = createCoreStore(b.facility)
    await s2.open()
    assert.equal(s2.get('executions', 'exe_stub')?.host_tools_unavailable_reason, 'stub_unavailable')
    assert.deepEqual(s2.get('executions', LEGACY_EXECUTION.execution_id), LEGACY_EXECUTION, '旧记录原样读回')
    await s2.close()
    await b.dispose()
  } finally { await tmp.cleanup() }
})

test('F005 全字段与四张新表：写入后重启原样读回（漏登记的字段会被静默剥离）', async () => {
  const tmp = await tempRoot()
  try {
    const a = await bootRealDomain(tmp.root)
    const s1 = createCoreStore(a.facility)
    await s1.open()
    await s1.put('dispatches', RECOMMENDED)
    await s1.put('executions', { ...LEGACY_EXECUTION, execution_id: 'exe_new', host_tools_available: [], host_tools_unavailable_reason: 'cli_rejected' })
    await s1.put('handoff_suggestions', SUGGESTION)
    await s1.put('combo_tiers', TIER)
    await s1.put('collab_meta_snapshots', SNAPSHOT)
    await s1.put('coordinator_calls', CALL)
    await s1.close()
    await a.dispose()

    const b = await bootRealDomain(tmp.root)
    const s2 = createCoreStore(b.facility)
    await s2.open()
    assert.deepEqual(s2.get('dispatches', RECOMMENDED.dispatch_id), RECOMMENDED)
    assert.deepEqual(s2.get('executions', 'exe_new')?.host_tools_unavailable_reason, 'cli_rejected')
    assert.deepEqual(s2.get('handoff_suggestions', SUGGESTION.id), SUGGESTION, '被拒 / 失效建议的原始入参原样留下')
    assert.deepEqual(s2.get('combo_tiers', TIER.id), TIER, '带 / 与 % 的 combo_ref 作为字段保存')
    assert.deepEqual(s2.get('collab_meta_snapshots', SNAPSHOT.id), SNAPSHOT)
    assert.deepEqual(s2.get('coordinator_calls', CALL.id), CALL)
    const snap = s2.snapshot()
    assert.deepEqual([snap.handoffSuggestions?.length, snap.comboTiers?.length, snap.coordinatorCalls?.length], [1, 1, 1])
    await s2.close()
    await b.dispose()
  } finally { await tmp.cleanup() }
})

test('经 CoreStore.put 写入：坏值当场被拒（静默失效清单 #11）；协作元信息是封闭字段集合', async () => {
  const tmp = await tempRoot()
  try {
    const a = await bootRealDomain(tmp.root)
    const store = createCoreStore(a.facility)
    await store.open()
    await assert.rejects(store.put('coordinator_calls', { ...CALL, outcome: 'maybe' } as never))
    await assert.rejects(store.put('handoff_suggestions', { ...SUGGESTION, verdict: 'ok' } as never))
    await assert.rejects(store.put('dispatches', { ...RECOMMENDED, origin: 'coordinator' } as never))
    await assert.rejects(store.put('dispatches', { ...RECOMMENDED, recommendation_outcome: 'ignored' } as never))
    const leaky = { ...SNAPSHOT, content: { ...SNAPSHOT.content, members: [{ ...SNAPSHOT.content.members[0], last_answer: '消息正文' }] } }
    await assert.rejects(store.put('collab_meta_snapshots', leaky as never), '快照里多一个字段（例如回答正文）就过不了 schema')
    const leakyCombo = { ...SNAPSHOT, content: { ...SNAPSHOT.content, combos: [{ ...SNAPSHOT.content.combos[0], last_output: 'diff…' }] } }
    await assert.rejects(store.put('collab_meta_snapshots', leakyCombo as never), '组合项同样是封闭字段集合')
    await assert.rejects(store.put('collab_meta_snapshots', { ...SNAPSHOT, content: { ...SNAPSHOT.content, body: '正文' } } as never), '顶层同样封闭')
    // BUG-20261004007：组合项追加的 optional cli_default 可写入（只认 true，其它值同样被拒）；旧快照不带它照常可写。
    const withDefault = { ...SNAPSHOT, id: 'cms_default', content: { ...SNAPSHOT.content, combos: [{ ...SNAPSHOT.content.combos[0], cli_default: true }] } }
    await store.put('collab_meta_snapshots', withDefault as never)
    assert.deepEqual(store.get('collab_meta_snapshots', 'cms_default'), withDefault)
    await assert.rejects(store.put('collab_meta_snapshots', { ...withDefault, id: 'cms_bad', content: { ...withDefault.content, combos: [{ ...withDefault.content.combos[0], cli_default: 'yes' }] } } as never))
    await store.close()
    await a.dispose()
  } finally { await tmp.cleanup() }
})

test('存储键与落盘单元不变：仍是 orkest_core、version 1（新表不需要迁移）', () => {
  assert.equal(CORE_DOMAIN_UNIT, 'orkest_core')
  assert.equal(CORE_DOMAIN_SPEC.version, 1)
})

test('BUG-20261023001：协作元信息组合项的 optional limits 可写入并在重启后原样读回；枚举外的值被拒', async () => {
  const tmp = await tempRoot()
  try {
    const a = await bootRealDomain(tmp.root)
    const s1 = createCoreStore(a.facility)
    await s1.open()
    const withLimits = { ...SNAPSHOT, id: 'cms_limits', content: { ...SNAPSHOT.content, combos: [{ ...SNAPSHOT.content.combos[0], limits: ['no_user_mcp', 'no_steer'] }] } }
    await s1.put('collab_meta_snapshots', withLimits as never)
    await assert.rejects(s1.put('collab_meta_snapshots', { ...withLimits, id: 'cms_bad_limit', content: { ...withLimits.content, combos: [{ ...withLimits.content.combos[0], limits: ['no_web'] }] } } as never))
    await s1.close()
    await a.dispose()
    const b = await bootRealDomain(tmp.root)
    const s2 = createCoreStore(b.facility)
    await s2.open()
    assert.deepEqual(s2.get('collab_meta_snapshots', 'cms_limits'), withLimits, '没登记的字段会被静默剥离——这里必须原样读回')
    await s2.close()
    await b.dispose()
  } finally { await tmp.cleanup() }
})
