/**
 * F012 T102 [TEST] · 旅程 J2 工作目录的一生（`US-001`、`AC-004`、`AC-005`、`AC-007`）。
 *
 * 主目录消失 → 新派工显式失败、不起进程、不退回全局目录；改路径后老成员换新会话，之后续派留在新目录；重启不改目录；
 * 交付窗口内的 `handoff` 按派工目录校验产出；窗口内崩溃后字段还在，任务仍锁定。
 *
 * 执行：`npm run build:core-service && node --test tests/journeys/f012/j2-workspace-lifecycle.test.ts`
 */
import assert from 'node:assert/strict'
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { executionIdOf, handoffSuggestionIdOf, taskProjectLocked } from '@qiaozhi/orkest-core-domain'

import { workspaceRotationNoteOf, WORKSPACE_ROTATED_TEXT } from '../../../packages/core-ui/src/client/views/session-note-model.ts'
import { CLAUDE, accepted, createHarness, handoffOf, projectWithTask, projectsOf, put, repoIn, waitFor } from './harness.ts'
import type { Harness } from './harness.ts'

test('J2.1 主目录消失：显式失败不起进程、不退回全局目录；改路径后老成员换新会话，之后续派与重启都留在新目录（AC-004 / AC-005）', async () => {
  const h = await createHarness({ files: { 'global.txt': 'x\n' } })
  try {
    const oldRepo = repoIn(h, 'old', { 'a.txt': 'a\n' })
    const newRepo = repoIn(h, 'new', { 'a.txt': 'a\n' })
    const p = await projectWithTask(h, '项目', oldRepo)

    const first = await h.send(p.roomId, '@codex 第一次')
    await h.finishTurn(p.roomId, first.exec)
    const oldSession = first.exec.executor_session_id
    assert.equal(h.openWorkspaceOf(first.exec.execution_id), oldRepo)

    // 主目录没了：同一任务的新成员（验证）显式失败。
    rmSync(oldRepo, { recursive: true, force: true })
    const failed = accepted(await h.services.dispatch.send({ roomId: p.roomId, clientMessageId: 'gone', body: '@claude 检视', mentions: [{ comboRef: CLAUDE }], mode: 'verify' }))
    assert.ok(failed.ok)
    const failedId = failed.dispatches[0]!.dispatch_id
    await waitFor(() => h.store.get('dispatches', failedId)?.state === 'failed', '新成员派工结算')
    assert.equal(h.store.get('dispatches', failedId)?.failure_code, 'workspace_unavailable')
    assert.equal(h.openWorkspaceOf(executionIdOf(failedId)), undefined, '不拉起进程')

    // 主目录不在时允许改路径（用户 2026-11-05）。
    accepted(await projectsOf(h).setPrimaryRepo({ projectId: p.projectId, path: newRepo }))

    const second = await h.send(p.roomId, '@codex 第二次')
    assert.equal(second.exec.rotated_from_session_id, oldSession, '写明换自哪个会话')
    assert.notEqual(second.exec.executor_session_id, oldSession)
    assert.equal(h.openWorkspaceOf(second.exec.execution_id), newRepo, '不在旧目录起进程')
    await h.finishTurn(p.roomId, second.exec)

    // 旧目录恢复了也不回去。
    mkdirSync(oldRepo, { recursive: true })
    const third = await h.send(p.roomId, '@codex 第三次')
    assert.equal(third.exec.rotated_from_session_id, undefined, '留在新会话续派')
    assert.equal(third.exec.executor_session_id, second.exec.executor_session_id)
    assert.equal(h.store.get('dispatches', third.dispatch.dispatch_id)?.workspace_path, newRepo)
    await h.finishTurn(p.roomId, third.exec)

    // 时间线事件行由这些事实派生：换目录那条有，之后那条没有，都还在。
    const view = await h.view(p.roomId)
    const noteOf = (dispatchId: string): string | undefined => {
      const dispatch = view.dispatches.find(d => d.dispatch_id === dispatchId)
      assert.ok(dispatch)
      return workspaceRotationNoteOf(dispatch, view.executions.find(e => e.dispatch_id === dispatchId), view.dispatches, view.executions)
    }
    assert.equal(noteOf(second.dispatch.dispatch_id), WORKSPACE_ROTATED_TEXT)
    assert.equal(noteOf(third.dispatch.dispatch_id), undefined)

    // 重启后接管续派：目录不变。
    await h.restart()
    const openedBefore = h.openedWorkspaces().length
    const fourth = await h.send(p.roomId, '@codex 第四次')
    assert.equal(fourth.exec.executor_session_id, second.exec.executor_session_id, '接管不换会话')
    assert.equal(h.store.get('dispatches', fourth.dispatch.dispatch_id)?.workspace_path, newRepo)
    const reopened = h.openedWorkspaces().slice(openedBefore)
    assert.ok(reopened.length > 0, '重启后续派确实重新拉起了进程')
    assert.deepEqual([...new Set(reopened)], [newRepo], '接管也在新目录')
  } finally { await h.close() }
})

test('J2.2 换会话（带摘要）：新会话在项目主目录，不是全局目录（AC-005）', async () => {
  const h = await createHarness({ files: { 'global.txt': 'x\n' } })
  try {
    const repo = repoIn(h, 'r', { 'a.txt': 'a\n' })
    const p = await projectWithTask(h, '项目', repo)
    const first = await h.send(p.roomId, '@codex 第一次')
    await h.finishTurn(p.roomId, first.exec)
    const participantId = first.dispatch.target_participant_id
    const rotated = accepted(await h.services.dispatch.rotateMemberSession({ roomId: p.roomId, participantId, idempotencyKey: 'rotate' }))
    assert.ok(rotated.ok)
    const summaryId = rotated.dispatch.dispatch_id
    await waitFor(async () => (await h.view(p.roomId)).executions.some(e => e.dispatch_id === summaryId), '摘要派工交付')
    const summary = await h.execution(p.roomId, summaryId)
    assert.equal(summary.executor_session_id, first.exec.executor_session_id, '摘要在旧会话里写')
    await h.finishTurn(p.roomId, summary, '这是交接摘要。')
    const next = await h.send(p.roomId, '@codex 换会话之后')
    assert.notEqual(next.exec.executor_session_id, first.exec.executor_session_id)
    assert.equal(h.openWorkspaceOf(next.exec.execution_id), repo)
    assert.equal(h.store.get('dispatches', next.dispatch.dispatch_id)?.workspace_path, repo)
    const view = await h.view(p.roomId)
    const dispatch = view.dispatches.find(d => d.dispatch_id === next.dispatch.dispatch_id)
    assert.ok(dispatch)
    assert.equal(workspaceRotationNoteOf(dispatch, next.exec, view.dispatches, view.executions), undefined, '目录没变，不写「主目录改过」')
  } finally { await h.close() }
})

test('J2.3 交付窗口内的 handoff：字段已在派工上，产出按派工目录校验，结算也按它（AC-007）', async () => {
  const h = await createHarness({ files: { 'global.txt': 'x\n', 'dist/keep': 'x\n' } })
  try {
    const repo = repoIn(h, 'r', { 'a.txt': 'a\n', 'only-project/keep': 'x\n' })
    const p = await projectWithTask(h, '项目', repo)
    const hold = h.holdOpen()
    const before = hold.entered()
    const sent = accepted(await h.services.dispatch.send({ roomId: p.roomId, clientMessageId: 'window', body: '@codex 干活', mentions: [{ comboRef: CLAUDE }], mode: 'implement' }))
    assert.ok(sent.ok)
    const dispatchId = sent.dispatches[0]!.dispatch_id
    const executionId = executionIdOf(dispatchId)
    await waitFor(() => hold.entered() > before, '进入 open（已写 handing_off）')
    const inWindow = h.store.get('dispatches', dispatchId)
    assert.deepEqual([inWindow?.submitted_at, inWindow?.workspace_path], [undefined, repo], '窗口内字段已在')

    put(repo, 'report.md', '项目里的报告\n')
    await h.handoffInWindow(executionId, { ...handoffOf('report.md', CLAUDE), outputs: [{ path: 'report.md' }, { path: 'only-project' }, { path: 'dist' }] })
    const suggestion = h.store.get('handoff_suggestions', handoffSuggestionIdOf(executionId, 1))
    assert.deepEqual(suggestion?.declared_outputs?.rejected.map(r => [r.path, r.reason]), [['only-project', 'is_directory']], '按项目目录判；dist 只在全局目录里是目录')
    assert.deepEqual(suggestion?.declared_outputs?.accepted.map(o => o.path), ['report.md', 'dist'])

    hold.release()
    await waitFor(() => h.store.get('dispatches', dispatchId)?.submitted_at !== undefined, '交付完成')
    const exec = await h.execution(p.roomId, dispatchId)
    await h.finishTurn(p.roomId, exec)
    const row = await h.settled(executionId, 'ok', true)
    const results = row.declared_results as readonly { readonly path: string; readonly rejected?: string }[]
    assert.equal(results.find(r => r.path === 'report.md')?.rejected, undefined, '结算按项目目录，读得到')
  } finally { await h.close() }
})

/** 把一次派工卡在 open 里（已写 handing_off、Core 还没拿到 start 的结果）。 */
async function heldDelivery(h: Harness, roomId: string, key: string): Promise<{ readonly dispatchId: string; readonly release: () => void }> {
  const hold = h.holdOpen()
  const before = hold.entered()
  const sent = accepted(await h.services.dispatch.send({ roomId, clientMessageId: key, body: '@codex 干活', mentions: [{ comboRef: CLAUDE }], mode: 'implement' }))
  assert.ok(sent.ok)
  await waitFor(() => hold.entered() > before, '进入 open（已写 handing_off）')
  return { dispatchId: sent.dispatches[0]!.dispatch_id, release: hold.release }
}

/** 该任务锁定：改项目被拒，原因明确。 */
async function assertLocked(h: Harness, taskId: string): Promise<void> {
  assert.equal(taskProjectLocked({ dispatches: h.store.list('dispatches'), rooms: h.store.list('rooms') }, taskId), true)
  const other = repoIn(h, 'other', { 'o.txt': 'o\n' })
  const otherProject = accepted(await projectsOf(h).createProject({ title: '另一个', path: other, idempotencyKey: 'other' }))
  const refused = await h.services.tasks.setTaskProject({ taskId, projectId: otherProject.project_id })
  assert.equal((refused as { code?: string }).code, 'task_project_locked')
}

test('J2.4 交付窗口内崩溃、日志里有这一轮：补写已交付，字段不丢，任务锁定（AC-007）', async () => {
  const h = await createHarness({ files: { 'global.txt': 'x\n' } })
  try {
    const repo = repoIn(h, 'r', { 'a.txt': 'a\n' })
    const ref = repoIn(h, 'ref', { 'r.txt': 'r\n' })
    const p = await projectWithTask(h, '项目', repo)
    const added = accepted(await projectsOf(h).addRepo({ projectId: p.projectId, path: ref }))
    const { dispatchId, release } = await heldDelivery(h, p.roomId, 'crash')
    // 不放行 open：Core 还没拿到 start 的结果就没了，这才是窗口内崩溃。
    await h.restart({ crashCoreFirst: async () => { /* 崩溃时刻什么也没发生 */ } })
    release()
    await waitFor(() => h.store.get('dispatches', dispatchId)?.state !== 'pending_start', '重启对账结算')
    const after = h.store.get('dispatches', dispatchId)
    assert.ok(after?.submitted_at, '对账判为已交付')
    assert.deepEqual([after.workspace_path, after.reference_repo_ids], [repo, [added.repo_id]], '字段早于 handing_off 落盘，崩溃不丢')
    assert.equal(h.store.get('executions', executionIdOf(dispatchId))?.executor_session_id !== undefined, true, '重建了执行记录')
    await assertLocked(h, p.taskId)
  } finally { await h.close() }
})

test('J2.5 交付窗口内崩溃、会话日志读不出：交付结果不明，字段不丢，任务仍锁定（AC-007）', async () => {
  const h = await createHarness({ files: { 'global.txt': 'x\n' } })
  try {
    const repo = repoIn(h, 'r', { 'a.txt': 'a\n' })
    const p = await projectWithTask(h, '项目', repo)
    const { dispatchId, release } = await heldDelivery(h, p.roomId, 'crash')
    await h.restart({ crashCoreFirst: async () => {
      // 日志内容换成读不懂的东西：读日志得到的是错误，不是「没有这个会话」。
      const logs = readdirSync(join(h.home, 'sessions'), { recursive: true, withFileTypes: true }).filter(e => e.isFile())
      assert.ok(logs.length > 0, '会话日志已写出')
      for (const log of logs) writeFileSync(join(log.parentPath, log.name), '{不是 JSON\n')
    } })
    release()
    await waitFor(() => h.store.get('dispatches', dispatchId)?.state !== 'pending_start', '重启对账结算')
    const after = h.store.get('dispatches', dispatchId)
    assert.deepEqual([after?.state, after?.failure_code, after?.submitted_at], ['failed', 'delivery_unknown', undefined], '不当作没发生')
    assert.equal(after?.workspace_path, repo, '字段早于 handing_off 落盘，崩溃不丢')
    await assertLocked(h, p.taskId)
  } finally { await h.close() }
})
