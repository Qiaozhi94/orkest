/**
 * T102 [TEST] · 旅程 J2 交付件回执（spec US-003；AC-007、AC-009；FR-005 / FR-006 / FR-007；TR-001）。
 *
 * 替身成员在本轮里经**登记的宿主工具** `handoff` 声明 `outputs: [{ path: 'docs/plan.md' }]`（Core 受理、按会话盖章当前执行）→
 * 本轮结束 → Core 后快照 + 交付件结算（origin = snapshot）并发 `orkest/outputs-declared` → Artifact 插件生成 r1，回执齐全
 * （本次执行 / 派工、相对路径、sha256、字节数、登记来源、内容来源、快照质量）；之后改工作区里的 docs/plan.md，r1 内容不变；
 * 再派一次并声明同一路径 → 同一 Artifact 的 r2，r1 不变；篡改 attachments 里 r1 的存储对象 → 解析返回 `hash_mismatch`、不交出任何正文。
 * 另：派工用途拒绝浮动引用、跨任务引用 `out_of_scope`（AC-009）。
 *
 * Core 一段（声明 → 结算 → 事件）与插件一段分成两个用例：插件未落地时前者照常可验、后者在装载插件处挂红。
 * 插件形状只经 `artifact-api.ts` 访问。
 *
 * 执行：`npm run build:core-service && node --test tests/journeys/f015/j2-receipt.test.ts`
 */
import assert from 'node:assert/strict'
import { chmodSync, readFileSync, writeFileSync } from 'node:fs'
import { test } from 'node:test'

import type { DeclaredResult, OutputsDeclaredEvent } from '@qiaozhi/orkest-contracts'

import { attachmentObjectPath, listArtifacts, onlyArtifact, resolveRef, settledAt } from './artifact-api.ts'
import { CLAUDE, createHarness, put, sha256Hex, skipWithoutDshOnCi, waitFor } from './harness.ts'
import type { Harness } from './harness.ts'

const PLAN_V1 = '# 计划\n\n1. 先写测试\n2. 再实现\n'
const PLAN_V2 = '# 计划 v2\n\n1. 先写测试\n2. 再实现\n3. 收口\n'
const FILES = { 'README.md': '# 项目\n', 'docs/.keep': '' }

/** 「实现」之后合法的建议是交给检视（F033 出边）；交付件随同一次调用声明（design §4）。 */
const handoffWithPlan = { action: 'next_member', combo_ref: CLAUDE, mode: 'verify', instruction: '请检视 docs/plan.md', reason: '计划写好了', outputs: [{ path: 'docs/plan.md', title: '实施计划' }] }

/** 一次派工：成员写 docs/plan.md、经 handoff 声明、结束本轮；等后快照与交付件结算落盘。 */
async function deliverPlan(h: Harness, roomId: string, key: string, content: string) {
  const { dispatch, exec } = await h.send(roomId, key)
  put(h.repo, 'docs/plan.md', content)
  const verdict = await h.handoff(exec, handoffWithPlan)
  assert.match(verdict.text, /docs\/plan\.md/u, `handoff 应答说明交付件将在本轮结束时登记：${verdict.text}`)
  await h.finishTurn(roomId, exec, '计划写好了。')
  const row = await h.settled(exec.execution_id, 'ok', true)
  return { dispatch, exec, row }
}

test('J2.1 Core：handoff 声明的交付件在执行结束时按后快照结算（origin = snapshot），落盘后发 orkest/outputs-declared', async () => {
  const h = await createHarness({ files: FILES })
  try {
    const { task, room } = await h.task('F015 J2.1 交付件结算')
    const { dispatch, exec, row } = await deliverPlan(h, room.room_id, '@codex 写实施计划', PLAN_V1)
    const results = row.declared_results as readonly DeclaredResult[]
    assert.equal(results.length, 1)
    const plan = results[0]!
    assert.deepEqual([plan.path, plan.title, plan.origin, plan.rejected, plan.quality], ['docs/plan.md', '实施计划', 'snapshot', undefined, 'ok'])
    assert.ok(typeof plan.blob === 'string' && plan.blob.length >= 40, '记后快照树里的 blob')
    await waitFor(() => h.declaredEvents.length > 0, '交付件已声明事件')
    const event = h.declaredEvents[0] as OutputsDeclaredEvent
    assert.deepEqual([event.execution_id, event.dispatch_id, event.task_id, event.snapshot_state], [exec.execution_id, dispatch.dispatch_id, task.task_id, 'ok'])
    assert.deepEqual(event.declared_results, results, '事件载荷与快照行里落盘的结算结果一致')
    const ws = h.service<{ readFile(e: string, p: string): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; code: string }>; listDeclaredOutputs(): readonly { execution_id: string }[] }>('orkestWorkspace')!
    const read = await ws.readFile(exec.execution_id, 'docs/plan.md')
    assert.ok(read.ok, JSON.stringify(read))
    put(h.repo, 'docs/plan.md', '工作区里后来改掉了\n')
    assert.equal(Buffer.from(read.bytes).toString('utf8'), PLAN_V1, '服务端读到的是后快照里的内容')
    assert.deepEqual(ws.listDeclaredOutputs().map(e => e.execution_id), [exec.execution_id], '插件对账入口能取到这次结算')
  } finally { await h.close() }
})

test('J2.2 Artifact：r1 回执齐全且不随工作区变化；同路径再交付得 r2；篡改存储 → hash_mismatch 且无正文；派工用途拒浮动引用、跨任务 out_of_scope', { skip: skipWithoutDshOnCi() }, async t => {
  const h = await createHarness({ files: FILES, artifact: true })
  try {
    const { task, room } = await h.task('F015 J2.2 交付件回执')
    const first = await deliverPlan(h, room.room_id, '@codex 写实施计划', PLAN_V1)
    await waitFor(async () => (await listArtifacts(h.ctx, task.task_id)).some(a => settledAt(a, 1)), 'r1 已生成')

    await t.test('r1 回执：本次执行 / 派工、相对路径、sha256、字节数、成员声明、内容取自后快照、快照质量正常（AC-007）', async () => {
      const art = await onlyArtifact(h.ctx, task.task_id, 'docs/plan.md')
      assert.equal(art.task_id, task.task_id)
      assert.equal(art.current_revision, 1)
      assert.equal(art.revisions.length, 1)
      const r1 = art.revisions[0]!
      assert.deepEqual(
        [r1.rev, r1.path, r1.execution_id, r1.dispatch_id, r1.sha256, r1.bytes, r1.source, r1.content_origin, r1.snapshot_quality],
        [1, 'docs/plan.md', first.exec.execution_id, first.dispatch.dispatch_id, sha256Hex(PLAN_V1), Buffer.byteLength(PLAN_V1), 'member_declared', 'snapshot', 'ok'],
      )
      assert.equal(r1.ref, `artifact:${art.id}@1`)
      assert.equal(r1.attachment_ref?.attachmentId, `sha256:${sha256Hex(PLAN_V1)}`, '内容存进 dsh attachments（内容寻址）')
    })

    await t.test('之后改工作区里的 docs/plan.md：r1 内容不变（AC-007）', async () => {
      put(h.repo, 'docs/plan.md', '用户后来随手改的\n')
      const art = await onlyArtifact(h.ctx, task.task_id, 'docs/plan.md')
      const r = await resolveRef(h.ctx, `artifact:${art.id}@1`, { purpose: 'dispatch', taskId: task.task_id })
      assert.equal(r.status, 'ready', JSON.stringify(r.raw))
      assert.equal(r.content, PLAN_V1)
    })

    await t.test('再派一次并声明同一路径：同一 Artifact 的 r2，r1 不变（FR-006 场景）', async () => {
      const second = await deliverPlan(h, room.room_id, '@codex 更新实施计划', PLAN_V2)
      await waitFor(async () => settledAt(await onlyArtifact(h.ctx, task.task_id, 'docs/plan.md'), 2), 'r2 已生成')
      const art = await onlyArtifact(h.ctx, task.task_id, 'docs/plan.md')
      assert.equal(art.current_revision, 2)
      const [r1, r2] = art.revisions
      assert.deepEqual([r2!.rev, r2!.execution_id, r2!.sha256], [2, second.exec.execution_id, sha256Hex(PLAN_V2)])
      assert.deepEqual([r1!.execution_id, r1!.sha256], [first.exec.execution_id, sha256Hex(PLAN_V1)], 'r1 不变')
      const read1 = await resolveRef(h.ctx, `artifact:${art.id}@1`, { purpose: 'read', taskId: task.task_id })
      const read2 = await resolveRef(h.ctx, `artifact:${art.id}@2`, { purpose: 'read', taskId: task.task_id })
      assert.deepEqual([read1.content, read2.content], [PLAN_V1, PLAN_V2])
      const floating = await resolveRef(h.ctx, `artifact:${art.id}`, { purpose: 'read', taskId: task.task_id })
      assert.equal(floating.content, PLAN_V2, '交互读取：不带 revision 的引用解析到当前 revision')
    })

    await t.test('派工用途拒绝浮动引用；其它任务的引用 out_of_scope（AC-009）', async () => {
      const art = await onlyArtifact(h.ctx, task.task_id, 'docs/plan.md')
      const floating = await resolveRef(h.ctx, `artifact:${art.id}`, { purpose: 'dispatch', taskId: task.task_id })
      assert.equal(floating.status, 'floating_rejected')
      assert.equal(floating.content, undefined)
      const other = await h.task('F015 J2.2 另一个任务')
      const foreign = await resolveRef(h.ctx, `artifact:${art.id}@1`, { purpose: 'dispatch', taskId: other.task.task_id })
      assert.equal(foreign.status, 'out_of_scope')
      assert.equal(foreign.content, undefined)
    })

    await t.test('篡改 attachments 里 r1 的存储对象：解析返回 hash_mismatch，不交出任何正文（AC-009 / US-003 场景 2）', async () => {
      const art = await onlyArtifact(h.ctx, task.task_id, 'docs/plan.md')
      const file = attachmentObjectPath(h.home, sha256Hex(PLAN_V1))
      const original = readFileSync(file)
      chmodSync(file, 0o600)
      const flipped = Buffer.from(original)
      flipped[0] = flipped[0]! ^ 0xff // 同长度翻转一个字节
      writeFileSync(file, flipped)
      const r = await resolveRef(h.ctx, `artifact:${art.id}@1`, { purpose: 'dispatch', taskId: task.task_id })
      assert.equal(r.status, 'hash_mismatch', JSON.stringify(r.raw))
      assert.equal(r.content, undefined, '校验失败不交出任何内容')
      assert.ok(!JSON.stringify(r.raw).includes('先写测试'), '返回值里没有正文片段')
    })
  } finally { await h.close() }
})

test('J2.3 Artifact：成员声明的路径不存在 → 不生成 revision，产出区可见「未登记：not_found」（US-003 场景 3）', { skip: skipWithoutDshOnCi() }, async () => {
  const h = await createHarness({ files: FILES, artifact: true })
  try {
    const { task, room } = await h.task('F015 J2.3 未登记')
    const { exec } = await h.send(room.room_id, '@codex 写计划（但没写）')
    await h.handoff(exec, handoffWithPlan)
    await h.finishTurn(room.room_id, exec, '我说写了，其实没写。')
    const row = await h.settled(exec.execution_id, 'ok', true)
    assert.deepEqual((row.declared_results as readonly DeclaredResult[]).map(r => [r.path, r.rejected]), [['docs/plan.md', 'not_found']], 'Core 结算记 not_found')
    await waitFor(() => h.declaredEvents.length > 0, '事件已发')
    const all = await listArtifacts(h.ctx, task.task_id)
    assert.equal(all.flatMap(a => a.revisions).length, 0, '不生成 revision')
  } finally { await h.close() }
})
