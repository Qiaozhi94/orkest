/**
 * F015 T008：Core 三张新表与 `HandoffSuggestion.declared_outputs`（spec DR-001 / DR-002 / DR-003 / DR-004；design §3）。
 *
 * 锁住会静默失效的三件事：
 * 1. **旧 domain 升级**：没有 F015 三张表的旧目录用新 spec 重开——旧记录原样读回、不进备份跳过，新表可写（真实 domain 实测）；
 * 2. F015 字段全部登记进 schema：漏登记会被 zod 静默剥离，写进去读不回来；
 * 3. 写入一律经 `CoreStore.put`，坏值当场被拒（静默失效清单 #11）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import type { FacetEnvelopeRecord, HandoffSuggestion, OutputRefRecord, WorkspaceSnapshotRecord } from '@qiaozhi/orkest-core-domain'
import { facetIdOf, outputRefIdOf } from '@qiaozhi/orkest-core-domain'

import { CORE_DOMAIN_SPEC, CORE_TABLES, createCoreStore, recordSchemas } from '../src/index.ts'
import { bootRealDomain, tempRoot } from './support/real-domain.ts'

const AT = '2026-10-09T10:00:00.000Z'

const LEGACY_SUGGESTION: HandoffSuggestion = {
  id: 'hs_legacy', dispatch_id: 'dsp_1', execution_id: 'exe_1', call_seq: 1, args: { action: 'done' },
  verdict: 'accepted', reasons: [], observed_via: 'callback', created_at: AT,
}

const SNAPSHOT_ROW: WorkspaceSnapshotRecord = {
  execution_id: 'exe_1', dispatch_id: 'dsp_1', task_id: 'tsk_1', repo_key: '0123456789abcdef', workdir_rel: 'pkg',
  state: 'ok', before_tree: 'a'.repeat(40), after_tree: 'b'.repeat(40), before_at: AT, after_at: AT, window_start: AT,
  declared_results: [
    { path: 'docs/plan.md', title: '计划', origin: 'snapshot', blob: 'c'.repeat(40) },
    { path: 'dist/report.html', origin: 'capture', capture_ref: { attachmentId: `sha256:${'d'.repeat(64)}`, name: 'report.html', bytes: 12 }, captured_at: AT },
    { path: 'link.md', rejected: 'symlink' },
  ],
  declared_settled_at: AT,
}
const SKIPPED_ROW: WorkspaceSnapshotRecord = {
  execution_id: 'exe_2', dispatch_id: 'dsp_2', state: 'skipped_not_git', skip_reason: 'git_unavailable',
}
const FAILED_ROW: WorkspaceSnapshotRecord = {
  execution_id: 'exe_3', dispatch_id: 'dsp_3', task_id: 'tsk_1', repo_key: '0123456789abcdef', state: 'failed',
  failure: { phase: 'before', code: 'timeout', detail: '5000ms' }, window_start: AT,
}

const OUTPUT: OutputRefRecord = {
  id: outputRefIdOf('artifact:art_x@2'), task_id: 'tsk_1', room_id: 'rom_1', dispatch_id: 'dsp_1', execution_id: 'exe_1',
  kind: 'artifact', target_ref: 'artifact:art_x@2', title: 'plan.md', owner_capability: 'artifact', created_at: AT,
}
const FACET: FacetEnvelopeRecord = {
  id: facetIdOf('artifact', 'task', 'tsk_1', 'artifact.count'), owner_capability: 'artifact', subject_kind: 'task', subject_id: 'tsk_1',
  facet_kind: 'artifact.count', schema_version: 1, state_ref: 'artifact:count:tsk_1', summary: '产出 3', updated_at: AT,
}

/** 旧 spec：F015 之前的表集合（同名同版本），用来构造「升级之前」的真实目录。 */
function legacySpec() {
  const tables = CORE_TABLES.filter(t => !['workspace_snapshots', 'outputs', 'facets'].includes(t))
  return defineDomain({
    ...CORE_DOMAIN_SPEC,
    tables: Object.fromEntries(tables.map(name => [name, domainTable<string, unknown>(recordSchemas[name])])),
  } as never)
}

test('旧 domain 升级：没有 F015 三表的目录用新 spec 重开——旧建议原样读回，新表可写', async () => {
  const tmp = await tempRoot()
  try {
    const a = await bootRealDomain(tmp.root)
    const old = await a.facility.open(legacySpec()) as { table(n: string): { put(k: string, v: unknown): Promise<void> }; close(): Promise<void> }
    await old.table('handoff_suggestions').put(LEGACY_SUGGESTION.id, LEGACY_SUGGESTION)
    await old.close()
    await a.dispose()

    const b = await bootRealDomain(tmp.root)
    const store = createCoreStore(b.facility)
    await store.open()
    assert.deepEqual(store.get('handoff_suggestions', LEGACY_SUGGESTION.id), LEGACY_SUGGESTION, '没有 declared_outputs 的旧建议原样读回')
    await store.put('workspace_snapshots', SNAPSHOT_ROW)
    assert.deepEqual(store.get('workspace_snapshots', SNAPSHOT_ROW.execution_id), SNAPSHOT_ROW)
    await store.close()
    await b.dispose()
  } finally { await tmp.cleanup() }
})

test('F015 全字段：三张新表与 declared_outputs 写入后重启原样读回（漏登记的字段会被静默剥离）', async () => {
  const tmp = await tempRoot()
  try {
    const a = await bootRealDomain(tmp.root)
    const s1 = createCoreStore(a.facility)
    await s1.open()
    const declared: HandoffSuggestion = {
      ...LEGACY_SUGGESTION, id: 'hs_new', call_seq: 2,
      declared_outputs: { accepted: [{ path: 'docs/plan.md', title: '计划' }], rejected: [{ path: '../etc/passwd', reason: 'invalid_path' }] },
    }
    await s1.put('handoff_suggestions', declared)
    for (const row of [SNAPSHOT_ROW, SKIPPED_ROW, FAILED_ROW]) await s1.put('workspace_snapshots', row)
    await s1.put('outputs', OUTPUT)
    await s1.put('facets', FACET)
    await s1.close()
    await a.dispose()

    const b = await bootRealDomain(tmp.root)
    const s2 = createCoreStore(b.facility)
    await s2.open()
    assert.deepEqual(s2.get('handoff_suggestions', 'hs_new'), declared)
    for (const row of [SNAPSHOT_ROW, SKIPPED_ROW, FAILED_ROW]) assert.deepEqual(s2.get('workspace_snapshots', row.execution_id), row)
    assert.deepEqual(s2.get('outputs', OUTPUT.id), OUTPUT)
    assert.deepEqual(s2.get('facets', FACET.id), FACET)
    await s2.close()
    await b.dispose()
  } finally { await tmp.cleanup() }
})

test('坏值经 CoreStore.put 当场被拒（静默失效清单 #11）：未知状态、非法 origin、缺必填', async () => {
  const tmp = await tempRoot()
  try {
    const a = await bootRealDomain(tmp.root)
    const s = createCoreStore(a.facility)
    await s.open()
    await assert.rejects(s.put('workspace_snapshots', { ...SNAPSHOT_ROW, state: 'weird' } as never))
    await assert.rejects(s.put('workspace_snapshots', { ...SNAPSHOT_ROW, declared_results: [{ path: 'x', origin: 'disk' }] } as never))
    await assert.rejects(s.put('outputs', { ...OUTPUT, target_ref: undefined } as never))
    await assert.rejects(s.put('facets', { ...FACET, subject_kind: 'workspace' } as never))
    await s.close()
    await a.dispose()
  } finally { await tmp.cleanup() }
})

test('确定性 id：同一 target_ref / facet 主键得到同一个 path-safe id', () => {
  assert.equal(outputRefIdOf('artifact:art_x@2'), outputRefIdOf('artifact:art_x@2'))
  assert.notEqual(outputRefIdOf('artifact:art_x@2'), outputRefIdOf('artifact:art_x@3'))
  assert.match(facetIdOf('artifact', 'task', 'tsk_1', 'artifact.count'), /^[a-zA-Z0-9_-]+$/)
  assert.notEqual(facetIdOf('artifact', 'task', 'tsk_1', 'a'), facetIdOf('artifact', 'task', 'tsk_2', 'a'))
})
