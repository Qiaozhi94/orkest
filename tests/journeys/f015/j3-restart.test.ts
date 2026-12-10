/**
 * T103 [TEST] · 旅程 J3 崩溃与重启（spec AC-005、AC-015；FR-001 / FR-004 / NFR-002；TR-001）。
 *
 * - J3.1 宿主在执行中崩溃：成员写完、本轮在**会话日志**里已结束，但 Core 没来得及处理（先停 Core、再让替身 CLI 结束本轮，
 *   真实 executor-shared 把轮次结束写进 JSONL）→ 同目录重开，接管 / 对账把执行结算到终态时补拍后快照：快照行 `late`、有 `after_tree`，
 *   变更清单带 `late` 标注且只含成员改动。
 * - J3.2 同样的崩溃，执行里声明过交付件、插件在：重启后交付件照常结算（late），插件生成的 revision 快照质量为 `late`。
 * - J3.3 插件在事件之前被停（卸掉 loader 条目）：第二次派工声明同一路径，事件没人收 → 重启（插件在）后启动对账按快照行里已落的结算结果
 *   补登 r2 **恰好一次**、指针前推到 r2，补登不读工作区（事后改了工作区，r2 仍是结算时的内容）；再重启一次仍不重复。
 *
 * 执行：`npm run build:core-service && node --test tests/journeys/f015/j3-restart.test.ts`
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { DeclaredResult, WorkspaceChangeSet } from '@qiaozhi/orkest-contracts'

import { onlyArtifact, settledAt, resolveRef } from './artifact-api.ts'
import { CLAUDE, createHarness, put, sha256Hex, skipWithoutDshOnCi, stamp, waitFor } from './harness.ts'
import type { Harness } from './harness.ts'
import type { ExecutionRef } from '@qiaozhi/orkest-core-domain'

const FILES = { 'src/a.ts': 'export const a = 1\n', 'docs/.keep': '' }
const handoffWithPlan = { action: 'next_member', combo_ref: CLAUDE, mode: 'verify', instruction: '请检视 docs/plan.md', reason: '计划写好了', outputs: [{ path: 'docs/plan.md' }] }

/** 崩溃：先停 Core，再让替身 CLI 在日志里结束本轮（Core 不在、没处理），之后才停其余宿主并同目录重开。 */
async function crashAfterTurnEndedInLog(h: Harness, exec: ExecutionRef): Promise<void> {
  const { session } = h.process(exec)
  await h.restart({
    crashCoreFirst: async () => {
      session.emit({ kind: 'text', delta: '写完了。', ...stamp })
      session.emit({ kind: 'turn_completed', ...stamp })
      await new Promise(resolve => setTimeout(resolve, 50)) // 让 executor-shared 把事件写进会话日志（Core 已不在）
    },
  })
}

test('J3.1 执行中宿主崩溃（轮次已在日志里结束、未处理）：重开后补拍后快照，快照行 late + after_tree，变更清单标 late（AC-005 / AC-015）', async () => {
  const h = await createHarness({ files: FILES })
  try {
    const { task, room } = await h.task('F015 J3.1 崩溃补拍')
    const { exec } = await h.send(room.room_id, '@codex 改 a')
    assert.equal(h.snapshotRow(exec.execution_id)?.state, 'before_ok')
    put(h.repo, 'src/a.ts', 'export const a = 2\n')
    await crashAfterTurnEndedInLog(h, exec)
    await waitFor(async () => (await h.execution(room.room_id, exec.dispatch_id)).observed_state === 'completed', '重启接管 / 对账把执行结算到终态')
    const row = await h.settled(exec.execution_id, 'late')
    assert.ok(row.after_tree !== undefined, '补拍出后快照树')
    const remote = h.service<{ listChangeSets(i: { taskId: string }): Promise<readonly WorkspaceChangeSet[]> }>('orkestWorkspaceRemote')!
    const set = (await remote.listChangeSets({ taskId: task.task_id })).find(s => s.execution_id === exec.execution_id)
    assert.ok(set, '该派工有一组变更')
    assert.deepEqual([set.state, set.late], ['late', true], '界面据此标「后快照晚于执行结束（宿主重启）」')
    assert.deepEqual(set.files.map(f => [f.path, f.status]), [['src/a.ts', 'modified']])
    // 再重启一次：对账再调终态出口，按快照行幂等，不重拍、不覆盖
    await h.restart()
    await new Promise(resolve => setTimeout(resolve, 200))
    const pick = (r: typeof row | undefined) => [r?.state, r?.before_tree, r?.after_tree, r?.after_at]
    assert.deepEqual(pick(h.snapshotRow(exec.execution_id)), pick(row), '重复结算不重拍、不覆盖已有后快照')
  } finally { await h.close() }
})

test('J3.2 崩溃时执行里声明过交付件：重启后交付件照常结算（quality late），插件生成的 revision 快照质量为 late（AC-015 / FR-006）', { skip: skipWithoutDshOnCi() }, async () => {
  const h = await createHarness({ files: FILES, artifact: true })
  try {
    const { task, room } = await h.task('F015 J3.2 崩溃 + 交付件')
    const { exec } = await h.send(room.room_id, '@codex 写计划')
    put(h.repo, 'docs/plan.md', '# 崩溃前写好的计划\n')
    await h.handoff(exec, handoffWithPlan)
    await crashAfterTurnEndedInLog(h, exec)
    const row = await h.settled(exec.execution_id, 'late', true)
    assert.deepEqual((row.declared_results as readonly DeclaredResult[]).map(r => [r.path, r.origin, r.quality]), [['docs/plan.md', 'snapshot', 'late']])
    await waitFor(async () => settledAt(await onlyArtifact(h.ctx, task.task_id, 'docs/plan.md').catch(() => undefined), 1), 'r1 已生成')
    const r1 = (await onlyArtifact(h.ctx, task.task_id, 'docs/plan.md')).revisions[0]!
    assert.deepEqual([r1.rev, r1.execution_id, r1.snapshot_quality, r1.sha256], [1, exec.execution_id, 'late', sha256Hex('# 崩溃前写好的计划\n')])
  } finally { await h.close() }
})

test('J3.3 插件在事件之前被停：重启后按快照行补登 r2 恰好一次、指针前推、不读工作区；再重启仍不重复（AC-015 / NFR-002 / TR-001）', { skip: skipWithoutDshOnCi() }, async () => {
  const h = await createHarness({ files: FILES, artifact: true })
  try {
    const { task, room } = await h.task('F015 J3.3 插件补登')
    const one = await h.send(room.room_id, '@codex 写计划')
    put(h.repo, 'docs/plan.md', '# 计划 v1\n')
    await h.handoff(one.exec, handoffWithPlan)
    await h.finishTurn(room.room_id, one.exec)
    await h.settled(one.exec.execution_id, 'ok', true)
    await waitFor(async () => settledAt(await onlyArtifact(h.ctx, task.task_id, 'docs/plan.md').catch(() => undefined), 1), 'r1 已生成（插件在线）')

    // 插件停用（卸 loader 条目），之后的事件没人收
    h.services.unmountArtifact()
    await waitFor(() => h.ctx.get('orkestArtifacts' as never) === undefined, '插件已停')
    const two = await h.send(room.room_id, '@codex 更新计划')
    put(h.repo, 'docs/plan.md', '# 计划 v2\n')
    await h.handoff(two.exec, handoffWithPlan)
    await h.finishTurn(room.room_id, two.exec)
    const row = await h.settled(two.exec.execution_id, 'ok', true)
    assert.equal((row.declared_results as readonly DeclaredResult[])[0]?.origin, 'snapshot')
    // 事后工作区又被改：补登只能取结算结果（后快照），不得读工作区
    put(h.repo, 'docs/plan.md', '# 插件停用期间用户改的\n')

    await h.restart()
    await waitFor(async () => settledAt(await onlyArtifact(h.ctx, task.task_id, 'docs/plan.md').catch(() => undefined), 2), '重启后补登 r2')
    const art = await onlyArtifact(h.ctx, task.task_id, 'docs/plan.md')
    assert.equal(art.current_revision, 2, '指针前推到 r2')
    assert.deepEqual(art.revisions.map(r => [r.rev, r.execution_id]), [[1, one.exec.execution_id], [2, two.exec.execution_id]])
    assert.equal(art.revisions[1]!.sha256, sha256Hex('# 计划 v2\n'), '补登内容取自该执行的后快照，不是当前工作区')
    const r2 = await resolveRef(h.ctx, `artifact:${art.id}@2`, { purpose: 'dispatch', taskId: task.task_id })
    assert.equal(r2.content, '# 计划 v2\n')

    await h.restart()
    await new Promise(resolve => setTimeout(resolve, 300)) // 对账有机会再跑一遍
    const again = await onlyArtifact(h.ctx, task.task_id, 'docs/plan.md')
    assert.deepEqual([again.current_revision, again.revisions.length], [2, 2], '再重启：补登幂等（<execution_id>:<path>），不重复生成')
  } finally { await h.close() }
})
