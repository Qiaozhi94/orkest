/**
 * F015 T023（FR-007 / AC-009）：解析与取差服务。
 *
 * - `resolve(ref, { purpose, taskId })`：派工用途只收 `artifact:<id>@<rev>`（浮动引用 `floating_rejected`）；交互读取的浮动引用
 *   解析到当前 revision；不属于调用方任务 `out_of_scope`；不存在 `not_found`；已退役 `retired`；
 * - 正文读完并校验（上游只在流末尾校验）后才交出：篡改 → `hash_mismatch` 且**没有任何内容**；对象缺失 → `missing`；
 * - `diffOf(ref, { taskId })`：修改 / 新增（Core 以空为基线）照 Core 的 `revisionDiff` 返回；capture 来源或 Core 报无前快照 → `no_baseline`；
 * - `list(taskId)`：Artifact、revision 与「未登记」；
 * - 插件激活后以 Cordis 服务 `orkestArtifacts` 提供。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { OutputsDeclaredEvent, WorkspaceFileDiff } from '@qiaozhi/orkest-contracts'

import { diffOf, listArtifacts, resolveArtifact } from '../src/resolve.ts'
import type { ResolveResult } from '../src/resolve.ts'
import { onOutputsDeclared } from '../src/revisions.ts'
import { artifactIdOf } from '../src/schema.ts'
import { mountAttachments } from './support/attachments.ts'
import { bytesOf } from './support/fakes.ts'
import { declare, harness } from './support/harness.ts'
import type { Harness } from './support/harness.ts'
import { mountPlugin, until } from './support/plugin.ts'
import { tempDir } from './support/real-domain.ts'

const PLAN = 'docs/plan.md'
const ART = artifactIdOf('tsk_1', PLAN)
const REPORT = artifactIdOf('tsk_1', 'out/report.html')

async function seeded(): Promise<Harness> {
  const h = await harness()
  await onOutputsDeclared(h.rt, declare(h.ws, { exec: 'exe_1', files: [{ path: PLAN, text: 'v1' }] }))
  await onOutputsDeclared(h.rt, declare(h.ws, { exec: 'exe_2', files: [{ path: PLAN, text: 'v2' }] }))
  const captured = await h.att.port.saveFileStream({ data: (async function* () { yield bytesOf('<p>r</p>') })(), name: 'report.html' })
  const event: OutputsDeclaredEvent = {
    execution_id: 'exe_3', dispatch_id: 'dsp_3', task_id: 'tsk_1', snapshot_state: 'skipped_not_git',
    declared_results: [{ path: 'out/report.html', origin: 'capture', capture_ref: captured, captured_at: '2026-10-09T01:00:00.000Z', quality: 'none' }],
  }
  await onOutputsDeclared(h.rt, event)
  return h
}

const text = (r: ResolveResult): string | undefined => (r.status === 'ready' ? new TextDecoder().decode(r.content) : undefined)

test('派工用途拒浮动引用；带 revision 的引用读出已校验内容；交互读取的浮动引用解析到当前 revision', async () => {
  const h = await seeded()
  try {
    const floating = await resolveArtifact(h.rt, `artifact:${ART}`, { purpose: 'dispatch', taskId: 'tsk_1' })
    assert.equal(floating.status, 'floating_rejected')
    assert.equal('content' in floating, false)
    const pinned = await resolveArtifact(h.rt, `artifact:${ART}@1`, { purpose: 'dispatch', taskId: 'tsk_1' })
    assert.equal(pinned.status, 'ready')
    assert.equal(text(pinned), 'v1')
    assert.equal(pinned.status === 'ready' && pinned.revision.rev, 1)
    assert.equal(pinned.status === 'ready' && pinned.ref, `artifact:${ART}@1`)
    const current = await resolveArtifact(h.rt, `artifact:${ART}`, { purpose: 'read', taskId: 'tsk_1' })
    assert.equal(text(current), 'v2')
    assert.equal(current.status === 'ready' && current.ref, `artifact:${ART}@2`)
    assert.equal(text(await resolveArtifact(h.rt, `artifact:${REPORT}@1`, { purpose: 'read', taskId: 'tsk_1' })), '<p>r</p>')
  } finally { await h.close() }
})

test('跨任务 out_of_scope；不存在 / 形状不对 not_found；已退役 retired', async () => {
  const h = await seeded()
  try {
    const status = async (ref: string, taskId = 'tsk_1') => (await resolveArtifact(h.rt, ref, { purpose: 'read', taskId })).status
    assert.equal(await status(`artifact:${ART}@1`, 'tsk_2'), 'out_of_scope')
    assert.equal(await status(`artifact:art_${'0'.repeat(20)}@1`), 'not_found')
    assert.equal(await status(`artifact:${ART}@9`), 'not_found')
    assert.equal(await status('artifact:xyz'), 'not_found')
    assert.equal(await status(`evidence:${ART}@1`), 'not_found')
    await h.store.put('artifacts', { ...h.store.artifact(ART)!, state: 'retired' })
    assert.equal(await status(`artifact:${ART}@1`), 'retired')
  } finally { await h.close() }
})

test('存储被篡改 → hash_mismatch 且不交出任何内容；对象缺失 → missing', async () => {
  const h = await seeded()
  try {
    await h.att.tamper(h.store.revision(ART, 1)!.attachment_ref)
    const tampered = await resolveArtifact(h.rt, `artifact:${ART}@1`, { purpose: 'dispatch', taskId: 'tsk_1' })
    assert.equal(tampered.status, 'hash_mismatch')
    assert.equal('content' in tampered, false)
    assert.equal('revision' in tampered, false)
    await h.att.remove(h.store.revision(ART, 2)!.attachment_ref)
    const missing = await resolveArtifact(h.rt, `artifact:${ART}@2`, { purpose: 'read', taskId: 'tsk_1' })
    assert.equal(missing.status, 'missing')
    assert.equal('content' in missing, false)
  } finally { await h.close() }
})

test('diffOf：修改 / 新增照 Core revisionDiff 返回；capture 来源与 Core 无前快照 → no_baseline；跨任务 out_of_scope', async () => {
  const h = await seeded()
  try {
    const added: WorkspaceFileDiff = { kind: 'text', coarse: false, hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 1, lines: ['+v1'] }] }
    const modified: WorkspaceFileDiff = { kind: 'text', coarse: false, hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-v1', '+v2'] }] }
    h.ws.diffs.set(`exe_1:${PLAN}`, added)
    h.ws.diffs.set(`exe_2:${PLAN}`, modified)
    const d1 = await diffOf(h.rt, `artifact:${ART}@1`, { taskId: 'tsk_1' })
    const d2 = await diffOf(h.rt, `artifact:${ART}@2`, { taskId: 'tsk_1' })
    assert.deepEqual(d1, { status: 'ok', ref: `artifact:${ART}@1`, diff: added })
    assert.deepEqual(d2, { status: 'ok', ref: `artifact:${ART}@2`, diff: modified })
    const calls = h.ws.count('revisionDiff')
    assert.deepEqual(await diffOf(h.rt, `artifact:${REPORT}@1`, { taskId: 'tsk_1' }), { status: 'ok', ref: `artifact:${REPORT}@1`, diff: { kind: 'no_baseline' } })
    assert.equal(h.ws.count('revisionDiff'), calls, 'capture 来源不问 Core')
    h.ws.diffs.set(`exe_1:${PLAN}`, { ok: false, code: 'no_snapshot', message: '前快照失败' })
    assert.deepEqual(await diffOf(h.rt, `artifact:${ART}@1`, { taskId: 'tsk_1' }), { status: 'ok', ref: `artifact:${ART}@1`, diff: { kind: 'no_baseline' } })
    h.ws.diffs.set(`exe_1:${PLAN}`, { ok: false, code: 'snapshot_incomplete', message: '缺对象' })
    const incomplete = await diffOf(h.rt, `artifact:${ART}@1`, { taskId: 'tsk_1' })
    assert.equal(incomplete.status, 'unavailable')
    assert.equal(incomplete.status === 'unavailable' && incomplete.code, 'snapshot_incomplete')
    assert.equal((await diffOf(h.rt, `artifact:${ART}@1`, { taskId: 'tsk_2' })).status, 'out_of_scope')
  } finally { await h.close() }
})

test('list(taskId)：按 Artifact 列 revision（rev 升序）与未登记项；别的任务看不到', async () => {
  const h = await seeded()
  try {
    const listing = listArtifacts(h.rt, 'tsk_1')
    assert.deepEqual(listing.artifacts.map(a => [a.artifact.id, a.revisions.map(r => r.rev)]), [[ART, [1, 2]], [REPORT, [1]]])
    assert.deepEqual(listing.unregistered, [])
    assert.deepEqual(listArtifacts(h.rt, 'tsk_2'), { artifacts: [], unregistered: [] })
  } finally { await h.close() }
})

test('插件激活后提供 orkestArtifacts 服务：resolve / diffOf / list / registerFromChange', async () => {
  const dir = await tempDir('orkest-artifact-svc-')
  const att = await mountAttachments(`${dir.path}/dsh-home`)
  try {
    const m = await mountPlugin(dir.path, att)
    declare(m.ws, { exec: 'exe_1', files: [{ path: PLAN, text: 'v1' }] })
    type Svc = {
      resolve(ref: string, opts: { purpose: 'read' | 'dispatch'; taskId: string }): Promise<ResolveResult>
      list(taskId: string): ReturnType<typeof listArtifacts>
      diffOf(ref: string, opts: { taskId: string }): Promise<{ status: string }>
      registerFromChange(executionId: string, path: string, opts: { taskId: string }): Promise<{ ok: boolean }>
    }
    let svc: Svc | undefined
    await until(() => (svc = m.domain.ctx.get('orkestArtifacts' as never) as Svc | undefined) !== undefined, 'orkestArtifacts 服务就绪')
    m.emit('orkest/outputs-declared', m.ws.entries[0])
    await until(() => m.outputs.records.size === 1, '登记')
    assert.equal(text(await svc!.resolve(`artifact:${ART}@1`, { purpose: 'dispatch', taskId: 'tsk_1' })), 'v1')
    assert.equal(svc!.list('tsk_1').artifacts.length, 1)
    assert.equal((await svc!.diffOf(`artifact:${ART}@1`, { taskId: 'tsk_9' })).status, 'out_of_scope')
    assert.equal((await svc!.registerFromChange('exe_1', PLAN, { taskId: 'tsk_1' })).ok, false, '变更清单里没有它')
    await m.dispose()
  } finally { await att.dispose(); await dir.cleanup() }
})
