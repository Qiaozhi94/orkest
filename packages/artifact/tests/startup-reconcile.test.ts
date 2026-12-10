/**
 * F015 T021（NFR-002 / AC-015）：插件启动对账。
 *
 * - 插件在事件之前被停：启动时经 `listDeclaredOutputs` 补登未处理的交付件；再重启一次不重复生成 revision、不再读写内容；
 * - 崩在「Revision 已落盘、指针未推进」之间：启动把每个 Artifact 的指针前推到已落盘的最大 rev；Artifact 记录缺失则由 revision 重建；
 * - 缺失的 OutputRef 补建（以 `target_ref` 去重在 Core 侧），facet 按主键 upsert；
 * - 补登用的是 Core 已落的结算结果：快照来源只读后快照树、capture 来源沿用落存引用——**从不读工作区**；
 *   已记「未登记」的确定性失败不重试；
 * - 插件激活即跑一次对账。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { reconcileOnStartup } from '../src/reconcile.ts'
import { artifactIdOf, idempotencyKeyOf } from '../src/schema.ts'
import { mountAttachments } from './support/attachments.ts'
import { bytesOf } from './support/fakes.ts'
import { declare, harness } from './support/harness.ts'
import { mountPlugin, until } from './support/plugin.ts'
import { tempDir } from './support/real-domain.ts'

const PLAN = 'docs/plan.md'
const ART = artifactIdOf('tsk_1', PLAN)

test('插件在事件前被停：启动补登（snapshot 读后快照树、capture 沿用引用、不读工作区）；再重启不重复', async () => {
  const h = await harness()
  try {
    declare(h.ws, { exec: 'exe_1', files: [{ path: PLAN, text: '后快照里的 v1' }] })
    h.ws.worktree.set(PLAN, bytesOf('之后工作区又被改了'))
    const captured = await h.att.port.saveFileStream({ data: (async function* () { yield bytesOf('bin') })(), name: 'out.bin' })
    h.ws.entries.push({
      execution_id: 'exe_2', dispatch_id: 'dsp_2', task_id: 'tsk_1', snapshot_state: 'failed', declared_settled_at: '2026-10-09T02:00:00.000Z',
      declared_results: [{ path: 'build/out.bin', origin: 'capture', capture_ref: captured, captured_at: '2026-10-09T01:59:00.000Z', quality: 'failed' }],
    })
    const saves = h.att.saves()
    const report = await reconcileOnStartup(h.rt)
    assert.equal(report.registered, 2)
    assert.deepEqual(await h.att.read(h.store.revision(ART, 1)!.attachment_ref), bytesOf('后快照里的 v1'))
    assert.deepEqual(h.store.revision(artifactIdOf('tsk_1', 'build/out.bin'), 1)?.attachment_ref, captured)
    assert.deepEqual(h.ws.calls.filter(c => c.method === 'readFile').map(c => c.args[0]), ['exe_1'], '只为 snapshot 来源读后快照树')
    assert.equal(h.att.saves(), saves + 1)
    assert.equal(h.outputs.records.size, 2)

    await h.restart()
    const [reads, saves2, revisions] = [h.ws.count('readFile'), h.att.saves(), h.store.revisions().length]
    const again = await reconcileOnStartup(h.rt)
    assert.equal(again.registered, 0)
    assert.equal(h.store.revisions().length, revisions)
    assert.equal(h.ws.count('readFile'), reads, '已登记的不再读')
    assert.equal(h.att.saves(), saves2)
    assert.equal(h.outputs.records.size, 2)
    assert.deepEqual(new Set(h.ws.calls.map(c => c.method)), new Set(['readFile', 'listDeclaredOutputs']), '对账不碰变更清单 / 差异等工作区读接口')
  } finally { await h.close() }
})

test('崩在 Revision 与指针之间：启动把指针前推到已落盘的最大 rev，补建缺失的 OutputRef、刷新 facet', async () => {
  const h = await harness()
  try {
    declare(h.ws, { exec: 'exe_1', files: [{ path: PLAN, text: 'v1' }] })
    await reconcileOnStartup(h.rt)
    const r1 = h.store.revision(ART, 1)!
    // 模拟：r2 已落盘，但指针、OutputRef、facet 都没跟上（进程在此崩溃）。
    await h.store.put('revisions', { ...r1, rev: 2, execution_id: 'exe_2', dispatch_id: 'dsp_2', idempotency_key: idempotencyKeyOf('exe_2', PLAN), same_as_rev: 1 })
    h.facets.records.clear()
    await h.restart()
    const report = await reconcileOnStartup(h.rt)
    assert.equal(report.forwarded, 1)
    assert.equal(h.store.artifact(ART)?.current_revision, 2)
    assert.ok(h.outputs.records.has(`artifact:${ART}@2`))
    assert.equal(h.outputs.records.get(`artifact:${ART}@2`)?.execution_id, 'exe_2')
    assert.equal(h.facets.records.get('task:tsk_1:artifact.count')?.summary, '产出 1')
  } finally { await h.close() }
})

test('Artifact 记录缺失（崩在首个 Revision 之后）：由 revision 重建 Artifact，指针指向最大 rev', async () => {
  const h = await harness()
  try {
    const other = artifactIdOf('tsk_9', 'notes/a.md')
    const ref = await h.att.port.saveFileStream({ data: (async function* () { yield bytesOf('a') })(), name: 'a.md' })
    await h.store.put('revisions', {
      artifact_id: other, rev: 1, task_id: 'tsk_9', path: 'notes/a.md', title: '笔记', sha256: ref.attachmentId.slice(7), bytes: ref.bytes, attachment_ref: ref,
      execution_id: 'exe_9', dispatch_id: 'dsp_9', source: 'member_declared', content_origin: 'snapshot', snapshot_quality: 'ok',
      idempotency_key: idempotencyKeyOf('exe_9', 'notes/a.md'), created_at: '2026-10-09T00:00:00.000Z',
    })
    const report = await reconcileOnStartup(h.rt)
    assert.equal(report.rebuilt, 1)
    const a = h.store.artifact(other)
    assert.deepEqual([a?.task_id, a?.source_path, a?.title, a?.current_revision, a?.state], ['tsk_9', 'notes/a.md', '笔记', 1, 'active'])
    assert.ok(h.outputs.records.has(`artifact:${other}@1`))
    assert.equal(h.facets.records.get('task:tsk_9:artifact.count')?.summary, '产出 1')
  } finally { await h.close() }
})

test('已记「未登记」的确定性失败：对账不重试', async () => {
  const h = await harness()
  try {
    const old = await h.att.port.saveFileStream({ data: (async function* () { yield bytesOf('v1') })(), name: 'plan.md' })
    await h.att.tamper(old)
    declare(h.ws, { exec: 'exe_1', files: [{ path: PLAN, text: 'v1' }] })
    await reconcileOnStartup(h.rt)
    assert.equal(h.store.unregistered().length, 1)
    const [reads, saves] = [h.ws.count('readFile'), h.att.saves()]
    await h.restart()
    await reconcileOnStartup(h.rt)
    assert.equal(h.ws.count('readFile'), reads)
    assert.equal(h.att.saves(), saves)
    assert.equal(h.store.revisions().length, 0)
  } finally { await h.close() }
})

test('插件激活即对账：停用期间结算的交付件在挂载后补登', async () => {
  const dir = await tempDir('orkest-artifact-wire-')
  const att = await mountAttachments(`${dir.path}/dsh-home`)
  try {
    const first = await mountPlugin(dir.path, att)
    await first.dispose()
    declare(first.ws, { exec: 'exe_1', files: [{ path: PLAN, text: 'v1' }] })
    const second = await mountPlugin(dir.path, att, { ws: first.ws, outputs: first.outputs, facets: first.facets })
    await until(() => second.outputs.records.has(`artifact:${ART}@1`), '对账补登 OutputRef')
    await second.dispose()
  } finally { await att.dispose(); await dir.cleanup() }
})
