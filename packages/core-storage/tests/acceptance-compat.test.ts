/**
 * F016 T011（`DR-005`；design §3「全部为新增，无迁移」；静默失效 #2）——追加 `acceptance_reports` 表与派工的 F016 可选字段之后：
 * 没有这张表的旧目录用新 spec 重开，旧派工原样读回、不进备份跳过、不回填；新表可读写；带 F016 字段的派工重启后原样读回。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import type { AcceptanceReport, Dispatch } from '@qiaozhi/orkest-core-domain'

import { CORE_DOMAIN_SPEC, CORE_TABLES, createCoreStore, recordSchemas } from '../src/index.ts'
import { bootRealDomain, tempRoot } from './support/real-domain.ts'

const AT = '2026-10-09T10:00:00.000Z'
const LEGACY_DISPATCH = {
  dispatch_id: 'dsp_legacy', room_id: 'rom_1', task_id: 'tsk_1', origin: 'user', target_participant_id: 'par_a',
  combo_snapshot: { executor_id: 'codex' }, instruction: '干活', context_sources: [], adoption: 'pending',
  state: 'settled', idempotency_key: 'k1', created_at: AT, submitted_at: AT, settled_at: AT, mode: 'implement', mode_source: 'default',
} as const satisfies Dispatch
const REPORT: AcceptanceReport = {
  id: 'acr_1', task_id: 'tsk_1', verdict: 'accepted', covered_dispatch_ids: ['dsp_legacy'], source_acceptance_id: 'acc_1', owner_capability: 'evidence', reported_at: AT,
}

function legacySpec() {
  const tables = CORE_TABLES.filter(name => name !== 'acceptance_reports')
  return defineDomain({ ...CORE_DOMAIN_SPEC, tables: Object.fromEntries(tables.map(name => [name, domainTable<string, unknown>(recordSchemas[name])])) } as never)
}

test('旧目录（无 acceptance_reports）用新 spec 重开：旧派工原样读回；新表与 F016 字段可写、重启后原样读回', async () => {
  const tmp = await tempRoot()
  try {
    const a = await bootRealDomain(tmp.root)
    const old = await a.facility.open(legacySpec()) as { table(n: string): { put(k: string, v: unknown): Promise<void> }; close(): Promise<void> }
    await old.table('dispatches').put(LEGACY_DISPATCH.dispatch_id, LEGACY_DISPATCH)
    await old.close()
    await a.dispose()

    const b = await bootRealDomain(tmp.root)
    const s1 = createCoreStore(b.facility)
    await s1.open()
    assert.deepEqual(s1.get('dispatches', LEGACY_DISPATCH.dispatch_id), LEGACY_DISPATCH, '旧派工没进备份跳过，也没被回填')
    assert.deepEqual(s1.list('acceptance_reports'), [], '新表起始为空')
    await s1.put('acceptance_reports', REPORT)
    await s1.put('dispatches', {
      ...LEGACY_DISPATCH, dispatch_id: 'dsp_new', mode: 'execute', track: 'test', behavior_bound_instance_id: 'bci:dev', target_defaulted: true,
      node_outcome: { outcome: 'test_error', source: 'evidence_check', check_ref: 'check:x', recorded_at: AT },
      finding_brief: { ids: ['fnd_1'], text: 'fnd_1 x' },
    })
    await s1.close()
    await b.dispose()

    const c = await bootRealDomain(tmp.root)
    const s2 = createCoreStore(c.facility)
    await s2.open()
    assert.deepEqual(s2.get('acceptance_reports', REPORT.id), REPORT)
    const fresh = s2.get('dispatches', 'dsp_new')
    assert.deepEqual([fresh?.track, fresh?.node_outcome?.outcome, fresh?.finding_brief?.ids, fresh?.target_defaulted], ['test', 'test_error', ['fnd_1'], true])
    await s2.close()
    await c.dispose()
  } finally { await tmp.cleanup() }
})
