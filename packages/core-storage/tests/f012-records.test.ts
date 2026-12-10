/**
 * F012 T003（`DR-001` / `DR-002` / `DR-003` / `DR-007` / `DR-008` / `DR-009`，`AC-012`；静默失效 #2 / #7 / #11）——
 * 两张新表 `projects` / `repo_refs`，以及既有三张表上的 optional 追加与失败码枚举扩大。
 *
 * 锁：旧记录原样通过、不回填；旧 domain 升级后旧数据还在、新表可写；新字段被识别（不被静默剥离）、非法值当场拒；写入后重启原样读回。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { CORE_FAILURE_CODES, DISPATCH_FAILURE_CODES } from '@qiaozhi/orkest-core-domain'
import type { Dispatch, Project, RepoRef, WorkspaceSnapshotRecord } from '@qiaozhi/orkest-core-domain'

import { CORE_DOMAIN_SPEC, CORE_TABLES, createCoreStore, recordSchemas } from '../src/index.ts'
import { bootRealDomain, tempRoot } from './support/real-domain.ts'

const AT = '2026-11-05T10:00:00.000Z'
const LEGACY_DISPATCH = {
  dispatch_id: 'dsp_legacy', room_id: 'rom_1', origin: 'user', target_participant_id: 'par_1', combo_snapshot: { executorId: 'claude-code' },
  instruction: '做点事', context_sources: [], adoption: 'pending', state: 'settled', idempotency_key: 'idm_1', created_at: AT,
} as const satisfies Dispatch
const LEGACY_IDEMPOTENCY = { idempotency_key: 'idm_1', kind: 'create_task', object_id: 'tsk_1', created_at: AT } as const
const LEGACY_SNAPSHOT = { execution_id: 'exe_1', dispatch_id: 'dsp_legacy', repo_key: '0123456789abcdef', workdir_rel: '', state: 'ok' } as const satisfies WorkspaceSnapshotRecord
const PROJECT: Project = { project_id: 'prj_1', title: 'Orkest', description: '说明', state: 'active', created_at: AT, updated_at: AT }
const PRIMARY: RepoRef = { repo_id: 'rep_1', project_id: 'prj_1', role: 'primary', resolved_path: '/work/orkest', display_name: 'orkest', created_at: AT, updated_at: AT }

test('旧记录（无 F012 字段）原样通过、不回填', () => {
  assert.deepEqual(recordSchemas.dispatches.parse(LEGACY_DISPATCH), LEGACY_DISPATCH)
  assert.deepEqual(recordSchemas.idempotency.parse(LEGACY_IDEMPOTENCY), LEGACY_IDEMPOTENCY)
  assert.deepEqual(recordSchemas.workspace_snapshots.parse(LEGACY_SNAPSHOT), LEGACY_SNAPSHOT)
})

test('既有表的新字段被识别，不被静默剥离', () => {
  const dispatch = { ...LEGACY_DISPATCH, workspace_path: '/work/orkest', reference_repo_ids: ['rep_2', 'rep_3'] }
  assert.deepEqual(recordSchemas.dispatches.parse(dispatch), dispatch)
  const idempotency = { ...LEGACY_IDEMPOTENCY, project_id: 'prj_1' }
  assert.deepEqual(recordSchemas.idempotency.parse(idempotency), idempotency)
  const snapshot = { ...LEGACY_SNAPSHOT, worktree_root: '/work/orkest' }
  assert.deepEqual(recordSchemas.workspace_snapshots.parse(snapshot), snapshot)
})

test('新字段的非法值当场拒', () => {
  assert.throws(() => recordSchemas.dispatches.parse({ ...LEGACY_DISPATCH, workspace_path: '' }))
  assert.throws(() => recordSchemas.dispatches.parse({ ...LEGACY_DISPATCH, reference_repo_ids: [''] }))
  assert.throws(() => recordSchemas.workspace_snapshots.parse({ ...LEGACY_SNAPSHOT, worktree_root: '' }))
})

test('projects：state 只能是 active / archived，字段完整保留', () => {
  assert.deepEqual(recordSchemas.projects.parse(PROJECT), PROJECT)
  const { description: _unused, ...withoutDescription } = PROJECT
  assert.deepEqual(recordSchemas.projects.parse(withoutDescription), withoutDescription)
  assert.throws(() => recordSchemas.projects.parse({ ...PROJECT, state: 'deleted' }))
  assert.throws(() => recordSchemas.projects.parse({ ...PROJECT, title: '' }))
})

test('repo_refs：role 只能是 primary / reference，路径非空，软删字段保留', () => {
  assert.deepEqual(recordSchemas.repo_refs.parse(PRIMARY), PRIMARY)
  const removed = { ...PRIMARY, role: 'reference', removed_at: AT }
  assert.deepEqual(recordSchemas.repo_refs.parse(removed), removed)
  assert.throws(() => recordSchemas.repo_refs.parse({ ...PRIMARY, role: 'mirror' }))
  assert.throws(() => recordSchemas.repo_refs.parse({ ...PRIMARY, resolved_path: '' }))
})

test('失败码 workspace_unavailable 进两份枚举，派工能落盘', () => {
  assert.ok((CORE_FAILURE_CODES as readonly string[]).includes('workspace_unavailable'))
  assert.ok((DISPATCH_FAILURE_CODES as readonly string[]).includes('workspace_unavailable'))
  const failed = { ...LEGACY_DISPATCH, state: 'failed', failure_code: 'workspace_unavailable', failure_detail: '/work/orkest' }
  assert.deepEqual(recordSchemas.dispatches.parse(failed), failed)
})

/** 旧 spec：F012 之前的表集合（同名同版本），用来构造「升级之前」的真实目录。 */
function legacySpec() {
  const tables = CORE_TABLES.filter(t => !['projects', 'repo_refs'].includes(t))
  return defineDomain({
    ...CORE_DOMAIN_SPEC,
    tables: Object.fromEntries(tables.map(name => [name, domainTable<string, unknown>(recordSchemas[name])])),
  } as never)
}

test('旧 domain 升级：旧派工原样读回、不进备份跳过；新表可写；写入后重启原样读回', async () => {
  const tmp = await tempRoot()
  try {
    const a = await bootRealDomain(tmp.root)
    const old = await a.facility.open(legacySpec()) as { table(n: string): { put(k: string, v: unknown): Promise<void> }; close(): Promise<void> }
    await old.table('dispatches').put(LEGACY_DISPATCH.dispatch_id, LEGACY_DISPATCH)
    await old.close()
    await a.dispose()

    const b = await bootRealDomain(tmp.root)
    const store = createCoreStore(b.facility)
    await store.open()
    assert.deepEqual(store.get('dispatches', LEGACY_DISPATCH.dispatch_id), LEGACY_DISPATCH)
    await store.put('projects', PROJECT)
    await store.put('repo_refs', PRIMARY)
    await store.close()
    await b.dispose()

    const c = await bootRealDomain(tmp.root)
    const reopened = createCoreStore(c.facility)
    await reopened.open()
    assert.deepEqual(reopened.get('projects', PROJECT.project_id), PROJECT)
    assert.deepEqual(reopened.get('repo_refs', PRIMARY.repo_id), PRIMARY)
    await reopened.close()
    await c.dispose()
  } finally {
    await tmp.cleanup()
  }
})

test('写入经 CoreStore.put：坏值当场被拒（#11）', async () => {
  const tmp = await tempRoot()
  try {
    const a = await bootRealDomain(tmp.root)
    const store = createCoreStore(a.facility)
    await store.open()
    await assert.rejects(store.put('repo_refs', { ...PRIMARY, role: 'mirror' } as never))
    assert.equal(store.get('repo_refs', PRIMARY.repo_id), undefined)
    await store.close()
    await a.dispose()
  } finally {
    await tmp.cleanup()
  }
})
