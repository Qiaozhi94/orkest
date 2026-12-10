/**
 * F015 T021（FR-006 / AC-007）：Core 结算的交付件 → 不可变 revision。
 *
 * - `snapshot` 来源经 `orkestWorkspace.readFile` 取后快照内容，存进 dsh `attachments`，Revision 记上游返回的完整引用；
 *   `capture` 来源原样沿用 Core 落存的引用，插件自己不读也不存；
 * - 确定性 Artifact id、`rev` = 已有最大 + 1、先写 Revision 再推指针；冻结快照质量；同内容记 `same_as_rev`；
 * - 每个 revision 建一条 OutputRef（`artifact:<id>@<rev>`），并刷新任务的「产出 N」facet；
 * - 幂等键 `<execution_id>:<path>`：重复事件不重复登记、不重复读写内容；两执行并发首登同一路径 → 同一 Artifact 的 r1 / r2；
 * - `ATTACHMENT_CORRUPT`（已存对象损坏、再存同内容仍报错）不重试，记「未登记」；存出的 id 与内容不符同样记未登记；
 *   Core 暂时不可用只跳过、不记，之后再来照常登记。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { OUTPUTS_DECLARED_EVENT } from '@qiaozhi/orkest-contracts'
import type { OutputsDeclaredEvent } from '@qiaozhi/orkest-contracts'

import { onOutputsDeclared } from '../src/revisions.ts'
import { artifactIdOf } from '../src/schema.ts'
import { bytesOf } from './support/fakes.ts'
import { declare, harness, sha256Hex } from './support/harness.ts'
import { mountPlugin, until } from './support/plugin.ts'
import { tempDir } from './support/real-domain.ts'
import { mountAttachments } from './support/attachments.ts'

const PLAN = 'docs/plan.md'
const ART = artifactIdOf('tsk_1', PLAN)

test('snapshot 来源：后快照内容存进 attachments，回执字段齐全；指针、OutputRef 与「产出 N」facet', async () => {
  const h = await harness()
  try {
    const event = declare(h.ws, { exec: 'exe_1', dispatch: 'dsp_1', files: [{ path: PLAN, text: '# 计划 v1\n', title: '实施计划' }] })
    const [outcome] = await onOutputsDeclared(h.rt, event)
    assert.equal(outcome?.kind, 'registered')
    const rev = h.store.revision(ART, 1)
    const bytes = bytesOf('# 计划 v1\n')
    assert.deepEqual(rev, {
      artifact_id: ART, rev: 1, task_id: 'tsk_1', path: PLAN, title: '实施计划', sha256: sha256Hex(bytes), bytes: bytes.byteLength,
      attachment_ref: { attachmentId: `sha256:${sha256Hex(bytes)}`, name: 'plan.md', bytes: bytes.byteLength },
      execution_id: 'exe_1', dispatch_id: 'dsp_1', before_tree: 'before-exe_1', after_tree: 'after-exe_1',
      source: 'member_declared', content_origin: 'snapshot', snapshot_quality: 'ok', idempotency_key: `exe_1:${PLAN}`, created_at: rev?.created_at,
    })
    assert.deepEqual(await h.att.read(rev!.attachment_ref), bytes)
    const artifact = h.store.artifact(ART)
    assert.equal(artifact?.current_revision, 1)
    assert.equal(artifact?.state, 'active')
    assert.equal(artifact?.source_path, PLAN)
    assert.equal(artifact?.title, '实施计划')
    const out = h.outputs.records.get(`artifact:${ART}@1`)
    assert.deepEqual(
      { kind: out?.kind, title: out?.title, task_id: out?.task_id, dispatch_id: out?.dispatch_id, execution_id: out?.execution_id, source_path: out?.source_path },
      // F016 请求（orkest-7c，2026-10-09）：OutputRef 带来源路径（检视成员给 Finding 锚点用；标题是自由文本，不进协作元信息）。
      { kind: 'artifact', title: '实施计划', task_id: 'tsk_1', dispatch_id: 'dsp_1', execution_id: 'exe_1', source_path: PLAN },
    )
    const facet = h.facets.records.get('task:tsk_1:artifact.count')
    assert.deepEqual({ ...facet, id: undefined, owner_capability: undefined, updated_at: undefined }, {
      id: undefined, owner_capability: undefined, updated_at: undefined,
      subject_kind: 'task', subject_id: 'tsk_1', facet_kind: 'artifact.count', schema_version: 1, state_ref: 'artifact:count:tsk_1', summary: '产出 1',
    })
    assert.deepEqual(h.ws.calls.find(c => c.method === 'readFile')?.args.slice(0, 2), ['exe_1', PLAN])
  } finally { await h.close() }
})

test('幂等：同一事件再来不重复登记、不再读后快照、不再存内容', async () => {
  const h = await harness()
  try {
    const event = declare(h.ws, { exec: 'exe_1', files: [{ path: PLAN, text: 'v1' }] })
    await onOutputsDeclared(h.rt, event)
    const [reads, saves] = [h.ws.count('readFile'), h.att.saves()]
    const [again] = await onOutputsDeclared(h.rt, event)
    assert.equal(again?.kind, 'registered')
    assert.equal(again?.kind === 'registered' && again.created, false)
    assert.equal(h.store.revisions(ART).length, 1)
    assert.equal(h.ws.count('readFile'), reads)
    assert.equal(h.att.saves(), saves)
    assert.equal(h.outputs.records.size, 1)
  } finally { await h.close() }
})

test('同一路径再交付：同一 Artifact 得 r2，r1 不变（之后工作区再改也不影响）；同内容记 same_as_rev；标题缺省取文件名', async () => {
  const h = await harness()
  try {
    await onOutputsDeclared(h.rt, declare(h.ws, { exec: 'exe_1', files: [{ path: PLAN, text: 'v1' }] }))
    h.ws.worktree.set(PLAN, bytesOf('用户之后手改'))
    await onOutputsDeclared(h.rt, declare(h.ws, { exec: 'exe_2', files: [{ path: PLAN, text: 'v2' }], quality: 'late', state: 'late' }))
    await onOutputsDeclared(h.rt, declare(h.ws, { exec: 'exe_3', files: [{ path: PLAN, text: 'v2' }], quality: 'overlap' }))
    const revs = h.store.revisions(ART)
    assert.deepEqual(revs.map(r => [r.rev, r.execution_id, r.snapshot_quality, r.same_as_rev]), [[1, 'exe_1', 'ok', undefined], [2, 'exe_2', 'late', undefined], [3, 'exe_3', 'overlap', 2]])
    assert.equal(revs[0]?.title, 'plan.md')
    assert.deepEqual(await h.att.read(revs[0]!.attachment_ref), bytesOf('v1'))
    assert.deepEqual(await h.att.read(revs[1]!.attachment_ref), bytesOf('v2'))
    assert.equal(h.store.artifacts().length, 1)
    assert.equal(h.store.artifact(ART)?.current_revision, 3)
    assert.deepEqual([...h.outputs.records.keys()], [1, 2, 3].map(n => `artifact:${ART}@${n}`))
    assert.equal(h.facets.records.get('task:tsk_1:artifact.count')?.summary, '产出 1', '产出按 Artifact 计')
  } finally { await h.close() }
})

test('两次执行并发首次声明同一路径：同一 Artifact 的 r1 / r2，而非两个 Artifact', async () => {
  const h = await harness()
  try {
    const a = declare(h.ws, { exec: 'exe_a', files: [{ path: PLAN, text: 'A' }] })
    const b = declare(h.ws, { exec: 'exe_b', files: [{ path: PLAN, text: 'B' }, { path: 'docs/other.md', text: 'o' }] })
    await Promise.all([onOutputsDeclared(h.rt, a), onOutputsDeclared(h.rt, b), onOutputsDeclared(h.rt, a)])
    assert.equal(h.store.artifacts().length, 2)
    assert.deepEqual(h.store.revisions(ART).map(r => [r.rev, r.execution_id]), [[1, 'exe_a'], [2, 'exe_b']])
    assert.equal(h.store.artifact(ART)?.current_revision, 2)
    assert.equal(h.facets.records.get('task:tsk_1:artifact.count')?.summary, '产出 2')
  } finally { await h.close() }
})

test('capture 来源：原样沿用 Core 落存的引用，插件不读后快照、不再存内容；被拒的结算结果跳过', async () => {
  const h = await harness()
  try {
    const captured = await h.att.port.saveFileStream({ data: (async function* () { yield bytesOf('<h1>报告</h1>') })(), name: 'report.html' })
    const saves = h.att.saves()
    const event: OutputsDeclaredEvent = {
      execution_id: 'exe_1', dispatch_id: 'dsp_1', task_id: 'tsk_1', snapshot_state: 'skipped_not_git',
      declared_results: [
        { path: 'out/report.html', origin: 'capture', capture_ref: captured, captured_at: '2026-10-09T01:00:00.000Z', quality: 'none' },
        { path: 'docs/missing.md', rejected: 'not_found' },
        { path: 'docs/link.md', rejected: 'symlink' },
      ],
    }
    h.ws.entries.push({ ...event, declared_settled_at: '2026-10-09T01:00:01.000Z' })
    const outcomes = await onOutputsDeclared(h.rt, event)
    assert.deepEqual(outcomes.map(o => o.kind), ['registered'])
    const rev = h.store.revision(artifactIdOf('tsk_1', 'out/report.html'), 1)
    assert.deepEqual(rev?.attachment_ref, captured)
    assert.equal(rev?.content_origin, 'capture')
    assert.equal(rev?.snapshot_quality, 'none')
    assert.equal(rev?.sha256, captured.attachmentId.slice('sha256:'.length))
    assert.equal(rev?.before_tree, undefined)
    assert.equal(h.ws.count('readFile'), 0)
    assert.equal(h.att.saves(), saves)
    assert.equal(h.store.artifacts().length, 1)
  } finally { await h.close() }
})

test('ATTACHMENT_CORRUPT：不重试，记「未登记：store_corrupt」，不建 revision；再来事件也不再尝试', async () => {
  const h = await harness()
  try {
    const old = await h.att.port.saveFileStream({ data: (async function* () { yield bytesOf('v1') })(), name: 'plan.md' })
    await h.att.tamper(old)
    const event = declare(h.ws, { exec: 'exe_1', files: [{ path: PLAN, text: 'v1' }] })
    const saves = h.att.saves()
    const [outcome] = await onOutputsDeclared(h.rt, event)
    assert.equal(outcome?.kind, 'unregistered')
    assert.equal(h.att.saves(), saves + 1, '只存一次，不重试')
    assert.equal(h.store.revisions().length, 0)
    assert.equal(h.store.artifacts().length, 0)
    const [note] = h.store.unregistered('tsk_1')
    assert.deepEqual({ reason: note?.reason, path: note?.path, execution_id: note?.execution_id, key: note?.idempotency_key }, { reason: 'store_corrupt', path: PLAN, execution_id: 'exe_1', key: `exe_1:${PLAN}` })
    await onOutputsDeclared(h.rt, event)
    assert.equal(h.att.saves(), saves + 1)
    assert.equal(h.store.unregistered().length, 1)
    assert.equal(h.outputs.records.size, 0)
  } finally { await h.close() }
})

test('内容核对：存出的 id 与流式 sha256 不符、或后快照 blob 与结算记录不符 → 未登记 content_mismatch', async () => {
  const h = await harness()
  try {
    h.att.lieOnSave(ref => ({ ...ref, attachmentId: `sha256:${'0'.repeat(64)}` }))
    const [lied] = await onOutputsDeclared(h.rt, declare(h.ws, { exec: 'exe_1', files: [{ path: PLAN, text: 'v1' }] }))
    h.att.lieOnSave(undefined)
    assert.equal(lied?.kind, 'unregistered')
    const event = declare(h.ws, { exec: 'exe_2', files: [{ path: 'docs/b.md', text: 'b' }] })
    const tampered: OutputsDeclaredEvent = { ...event, declared_results: event.declared_results.map(r => ({ ...r, blob: 'f'.repeat(40) })) }
    const saves = h.att.saves()
    const [blob] = await onOutputsDeclared(h.rt, tampered)
    assert.equal(blob?.kind, 'unregistered')
    assert.equal(h.att.saves(), saves, 'blob 不符时不存内容')
    assert.deepEqual(h.store.unregistered().map(u => u.reason), ['content_mismatch', 'content_mismatch'])
    assert.equal(h.store.revisions().length, 0)
  } finally { await h.close() }
})

test('Core 暂时不可用（readFile unavailable）：只跳过、不记未登记；恢复后同一事件照常登记', async () => {
  const h = await harness()
  try {
    const event = declare(h.ws, { exec: 'exe_1', files: [{ path: PLAN, text: 'v1' }] })
    h.ws.readFileRejects = 'unavailable'
    const [skipped] = await onOutputsDeclared(h.rt, event)
    assert.equal(skipped?.kind, 'skipped')
    assert.equal(h.store.unregistered().length, 0)
    assert.equal(h.store.revisions().length, 0)
    h.ws.readFileRejects = undefined
    const [ok] = await onOutputsDeclared(h.rt, event)
    assert.equal(ok?.kind, 'registered')
  } finally { await h.close() }
})

test('插件接线：经 ctx.emit 收到 orkest/outputs-declared 即登记 revision 与 OutputRef', async () => {
  const dir = await tempDir('orkest-artifact-wire-')
  const att = await mountAttachments(`${dir.path}/dsh-home`)
  try {
    const m = await mountPlugin(dir.path, att)
    const event = declare(m.ws, { exec: 'exe_1', files: [{ path: PLAN, text: 'v1' }] })
    m.emit(OUTPUTS_DECLARED_EVENT, event)
    await until(() => m.outputs.records.has(`artifact:${ART}@1`), 'OutputRef 建立')
    assert.equal(m.facets.records.get('task:tsk_1:artifact.count')?.summary, '产出 1')
    await m.dispose()
  } finally { await att.dispose(); await dir.cleanup() }
})
