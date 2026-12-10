/**
 * F015-CODE-017（插件侧）—— 幂等键查找走内存索引：启动对账逐条 `revisionByKey` / `unregisteredByKey` 不再每次全表扫描、
 * 逐条解析（O(条目 × revision)）。索引在首次查找时由一次扫描建成，之后随 `put` 更新；查找结果仍是校验过的记录。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { idempotencyKeyOf, unregisteredKeyOf } from '../src/schema.ts'
import type { RevisionRecord, UnregisteredRecord } from '../src/schema.ts'
import { createArtifactStore } from '../src/store.ts'

const SHA = 'a'.repeat(64)

/** 内存 domain 替身：记下每张表被整表遍历（`entries()`）的次数。 */
function facility() {
  const scans = new Map<string, number>()
  const tables = new Map<string, Map<string, unknown>>()
  const table = (name: string) => {
    const rows = tables.get(name) ?? new Map<string, unknown>()
    tables.set(name, rows)
    return {
      get: (key: string) => rows.get(key),
      entries: () => { scans.set(name, (scans.get(name) ?? 0) + 1); return rows.entries() },
      put: async (key: string, value: unknown) => { rows.set(key, value) },
    }
  }
  return { scans, facility: { open: async () => ({ table, close: async () => {} }) } }
}

function revision(i: number): RevisionRecord {
  return {
    artifact_id: `art_${i.toString(16).padStart(20, '0')}`, rev: 1, task_id: 'tsk_1', path: `f${String(i)}.md`, title: `f${String(i)}.md`, sha256: SHA, bytes: 1,
    attachment_ref: { attachmentId: `sha256:${SHA}`, name: 'f.md', bytes: 1 }, execution_id: 'exe_1', dispatch_id: 'dsp_1', source: 'member_declared',
    content_origin: 'snapshot', snapshot_quality: 'ok', idempotency_key: idempotencyKeyOf('exe_1', `f${String(i)}.md`), created_at: '2026-10-09T00:00:00.000Z',
  }
}

function unregistered(i: number): UnregisteredRecord {
  const key = idempotencyKeyOf('exe_2', `u${String(i)}.md`)
  return {
    id: unregisteredKeyOf(key), idempotency_key: key, task_id: 'tsk_1', execution_id: 'exe_2', dispatch_id: 'dsp_2', path: `u${String(i)}.md`,
    reason: 'not_readable', created_at: '2026-10-09T00:00:00.000Z',
  }
}

test('幂等键查找：N 条记录、N 次查找只整表扫描一次；put 之后的新记录查得到（索引随写更新）', async () => {
  const { scans, facility: f } = facility()
  const store = createArtifactStore(f)
  await store.open()
  const N = 50
  for (let i = 0; i < N; i++) await store.put('revisions', revision(i))
  for (let i = 0; i < N; i++) await store.put('unregistered', unregistered(i))
  for (let i = 0; i < N; i++) {
    assert.equal(store.revisionByKey(idempotencyKeyOf('exe_1', `f${String(i)}.md`))?.path, `f${String(i)}.md`)
    assert.equal(store.unregisteredByKey(idempotencyKeyOf('exe_2', `u${String(i)}.md`))?.path, `u${String(i)}.md`)
    assert.equal(store.revisionByKey(idempotencyKeyOf('exe_9', `f${String(i)}.md`)), undefined)
  }
  assert.ok((scans.get('revisions') ?? 0) <= 1, `revisions 整表扫描 ${String(scans.get('revisions'))} 次`)
  assert.ok((scans.get('unregistered') ?? 0) <= 1, `unregistered 整表扫描 ${String(scans.get('unregistered'))} 次`)
  await store.put('revisions', revision(N))
  assert.equal(store.revisionByKey(idempotencyKeyOf('exe_1', `f${String(N)}.md`))?.rev, 1)
  assert.ok((scans.get('revisions') ?? 0) <= 1)
  await store.close()
})

test('索引不越过开关：关闭后查找照样结构化失败；重开后从介质重建', async () => {
  const { facility: f } = facility()
  const store = createArtifactStore(f)
  await store.open()
  await store.put('revisions', revision(1))
  assert.ok(store.revisionByKey(idempotencyKeyOf('exe_1', 'f1.md')) !== undefined)
  await store.close()
  assert.throws(() => store.revisionByKey(idempotencyKeyOf('exe_1', 'f1.md')), /not open/)
  await store.open()
  assert.equal(store.revisionByKey(idempotencyKeyOf('exe_1', 'f1.md'))?.path, 'f1.md')
  await store.close()
})
