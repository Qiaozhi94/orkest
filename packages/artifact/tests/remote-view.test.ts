/**
 * F015 T024（`FR-010`, `IR-004`）—— `orkestArtifacts` 浏览器 Remote 门面的委派逻辑（装饰器只进构建产物，这里测普通函数）：
 * 列表投影带确定性 OutputRef id（focus 用）、正文先校验再交出（文本 / Markdown / 二进制、2 MiB 截断）、下载上限、登记结果投影。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

import { outputRefIdOf } from '@qiaozhi/orkest-core-domain'

import {
  BROWSER_DOWNLOAD_MAX_BYTES, BROWSER_TEXT_MAX_BYTES, listViewOf, registerFromChangeViewOf, revisionContentOf, revisionDownloadOf,
} from '../src/remote-view.ts'
import type { ArtifactsServiceLike } from '../src/remote-view.ts'
import type { ArtifactRecord, RevisionRecord } from '../src/schema.ts'

const ART = 'art_0123456789abcdef0123'
const enc = (s: string): Uint8Array => new TextEncoder().encode(s)
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex')

function artifactRec(path = 'docs/plan.md'): ArtifactRecord {
  return { id: ART, task_id: 'tsk_1', source_path: path, title: 'plan.md', kind: 'file', current_revision: 2, state: 'active', created_at: '2026-10-09T01:00:00.000Z', updated_at: '2026-10-09T02:00:00.000Z' }
}

function revisionRec(rev: number, content: Uint8Array, over: Partial<RevisionRecord> = {}): RevisionRecord {
  const hex = sha(content)
  return {
    artifact_id: ART, rev, task_id: 'tsk_1', path: 'docs/plan.md', title: 'plan.md', sha256: hex, bytes: content.byteLength,
    attachment_ref: { attachmentId: `sha256:${hex}`, name: 'plan.md', bytes: content.byteLength }, execution_id: `exe_${String(rev)}`, dispatch_id: `dsp_${String(rev)}`,
    source: 'member_declared', content_origin: 'snapshot', snapshot_quality: 'ok', idempotency_key: `exe_${String(rev)}:docs/plan.md`, created_at: `2026-10-09T0${String(rev)}:00:00.000Z`, ...over,
  }
}

function service(content: Uint8Array, over: Partial<ArtifactsServiceLike> = {}, path = 'docs/plan.md'): ArtifactsServiceLike {
  const artifact = artifactRec(path)
  const r1 = revisionRec(1, enc('old'))
  const r2 = revisionRec(2, content, { path, same_as_rev: 1 })
  return {
    list: () => ({ artifacts: [{ artifact, revisions: [r1, r2] }], unregistered: [{ id: 'unr_0123456789abcdef01234567', idempotency_key: 'exe_9:x.bin', task_id: 'tsk_1', execution_id: 'exe_9', dispatch_id: 'dsp_9', path: 'x.bin', reason: 'store_corrupt', created_at: '2026-10-09T03:00:00.000Z' }] }),
    lookup: () => ({ status: 'ready', ref: `artifact:${ART}@2`, artifact, revision: r2 }),
    resolve: async () => ({ status: 'ready', ref: `artifact:${ART}@2`, artifact, revision: r2, content }),
    registerFromChange: async () => ({ ok: true, created: true, revision: r2 }),
    ...over,
  }
}

test('列表投影：revision 新的在前、带持久引用与 Core OutputRef id（由引用确定性派生）、回执字段齐；未登记项可见', () => {
  const view = listViewOf(service(enc('new')).list('tsk_1'))
  const [a] = view.artifacts
  assert.equal(a?.currentRevision, 2)
  assert.deepEqual(a?.revisions.map(r => r.rev), [2, 1])
  const r2 = a?.revisions[0]
  assert.equal(r2?.ref, `artifact:${ART}@2`)
  assert.equal(r2?.outputRefId, outputRefIdOf(`artifact:${ART}@2`))
  assert.equal(r2?.sameAsRev, 1)
  assert.equal(r2?.contentOrigin, 'snapshot')
  assert.equal(r2?.executionId, 'exe_2')
  assert.deepEqual(view.unregistered.map(u => [u.path, u.reason, u.dispatchId]), [['x.bin', 'store_corrupt', 'dsp_9']])
})

test('正文：UTF-8 文本原样、.md 按 Markdown、含 NUL 或非 UTF-8 为二进制；超过 2 MiB 截断并标注', async () => {
  const md = await revisionContentOf(service(enc('# 计划\n- a')), { taskId: 'tsk_1', ref: `artifact:${ART}@2` })
  assert.deepEqual(md, { status: 'ready', ref: `artifact:${ART}@2`, kind: 'markdown', text: '# 计划\n- a', truncated: false, bytes: enc('# 计划\n- a').byteLength })
  const ts = await revisionContentOf(service(enc('let x = 1'), {}, 'src/a.ts'), { taskId: 'tsk_1', ref: `artifact:${ART}@2` })
  assert.equal(ts.status === 'ready' && ts.kind, 'text')
  const bin = await revisionContentOf(service(new Uint8Array([0x89, 0x50, 0x00, 0xff])), { taskId: 'tsk_1', ref: `artifact:${ART}@2` })
  assert.deepEqual(bin, { status: 'ready', ref: `artifact:${ART}@2`, kind: 'binary', bytes: 4 })
  const big = new Uint8Array(BROWSER_TEXT_MAX_BYTES + 10).fill(0x61)
  const cut = await revisionContentOf(service(big, {}, 'big.txt'), { taskId: 'tsk_1', ref: `artifact:${ART}@2` })
  assert.ok(cut.status === 'ready' && cut.kind === 'text')
  if (cut.status === 'ready' && cut.kind === 'text') {
    assert.equal(cut.truncated, true)
    assert.equal(cut.text.length, BROWSER_TEXT_MAX_BYTES)
    assert.equal(cut.bytes, BROWSER_TEXT_MAX_BYTES + 10)
  }
})

test('正文读不出：缺失 / 校验失败 / 越权原样带回、不带任何内容；服务按 read 用途、带任务范围解析', async () => {
  const seen: unknown[] = []
  for (const status of ['missing', 'hash_mismatch', 'out_of_scope'] as const) {
    const svc = service(enc('x'), { resolve: async (ref, opts) => { seen.push([ref, opts.purpose, opts.taskId]); return { status, message: `m-${status}` } } })
    const r = await revisionContentOf(svc, { taskId: 'tsk_1', ref: `artifact:${ART}@1` })
    assert.deepEqual(r, { status, message: `m-${status}` })
    const d = await revisionDownloadOf(svc, { taskId: 'tsk_1', ref: `artifact:${ART}@1` })
    assert.deepEqual(d, { status, message: `m-${status}` })
  }
  assert.deepEqual(seen[0], [`artifact:${ART}@1`, 'read', 'tsk_1'])
})

test('下载：校验后的字节以 base64 交出、文件名取路径最后一段；超过浏览器上限返回 too_large', async () => {
  const d = await revisionDownloadOf(service(enc('hello')), { taskId: 'tsk_1', ref: `artifact:${ART}@2` })
  assert.deepEqual(d, { status: 'ready', ref: `artifact:${ART}@2`, name: 'plan.md', base64: Buffer.from('hello').toString('base64'), bytes: 5 })
  const huge = await revisionDownloadOf(service(new Uint8Array(BROWSER_DOWNLOAD_MAX_BYTES + 1)), { taskId: 'tsk_1', ref: `artifact:${ART}@2` })
  assert.equal(huge.status, 'too_large')
})

test('CODE-017 下载：先按记录的 revision.bytes 比上限，超过即 too_large、不读内容；引用查不到原样带回、也不读', async () => {
  let reads = 0
  const artifact = artifactRec()
  const big = revisionRec(2, enc('x'), { bytes: BROWSER_DOWNLOAD_MAX_BYTES + 1 })
  const svc = service(enc('x'), {
    lookup: () => ({ status: 'ready', ref: `artifact:${ART}@2`, artifact, revision: big }),
    resolve: async () => { reads++; return { status: 'ready', ref: `artifact:${ART}@2`, artifact, revision: big, content: enc('x') } },
  })
  const d = await revisionDownloadOf(svc, { taskId: 'tsk_1', ref: `artifact:${ART}@2` })
  assert.equal(d.status, 'too_large')
  assert.equal(reads, 0, '超过上限的 revision 不读内容（不先读完至多 64 MiB 再拒）')
  const gone = await revisionDownloadOf(service(enc('x'), {
    lookup: () => ({ status: 'out_of_scope', message: '不属于任务' }),
    resolve: async () => { reads++; return { status: 'out_of_scope', message: '不属于任务' } },
  }), { taskId: 'tsk_1', ref: `artifact:${ART}@2` })
  assert.deepEqual(gone, { status: 'out_of_scope', message: '不属于任务' })
  assert.equal(reads, 0)
})

test('登记为产出：成功投影成 revision 视图（带 OutputRef id）、被拒原样带回原因', async () => {
  const calls: unknown[] = []
  const ok = await registerFromChangeViewOf(service(enc('n'), {
    registerFromChange: async (executionId, path, opts) => { calls.push([executionId, path, opts]); return { ok: true, created: false, revision: revisionRec(2, enc('n')) } },
  }), { taskId: 'tsk_1', executionId: 'exe_2', path: 'docs/plan.md', title: '计划' })
  assert.deepEqual(calls[0], ['exe_2', 'docs/plan.md', { taskId: 'tsk_1', title: '计划' }])
  assert.ok(ok.ok)
  if (ok.ok) {
    assert.equal(ok.created, false)
    assert.equal(ok.revision.outputRefId, outputRefIdOf(`artifact:${ART}@2`))
  }
  const no = await registerFromChangeViewOf(service(enc('n'), { registerFromChange: async () => ({ ok: false, code: 'path_not_in_change_set', message: '不在清单' }) }),
    { taskId: 'tsk_1', executionId: 'exe_2', path: 'x' })
  assert.deepEqual(no, { ok: false, code: 'path_not_in_change_set', message: '不在清单' })
})
