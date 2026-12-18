/**
 * F018 T024 — 批量回复（spec FR-006 / IR-003；design §4 Core Service API、§5.4；AC-004）。
 *
 * 预览给出服务端快照与 token；应答只处理快照子集，逐项校验仍在待答账本、同一执行、同一会话，逐项回显原因；
 * 快照之后新到的请求（含红线卡）留在原处等待。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { CODEX, at, dispatchHarness } from './support/dispatch-harness.ts'
import { approvalOp, bash, observed, requestApproval } from './support/approval-harness.ts'
import { TaskService } from '../src/logic.ts'
import { APPROVAL_BATCH_TTL_MS, MAX_APPROVAL_BATCH_SNAPSHOTS } from '../src/approval-batch.ts'

type H = Awaited<ReturnType<typeof dispatchHarness>>

/** 第二个任务里也派一位成员（独立的会话与执行）。 */
async function secondTask(h: H) {
  const { room } = await new TaskService(h.f).createTask({ goal: '修 CI', idempotencyKey: 'k-2' })
  const r = await h.dispatch.send({ roomId: room.room_id, clientMessageId: 'b-1', body: '@codex 修', mentions: [{ comboRef: CODEX.comboRef }], mode: 'implement' })
  if (!r.ok) throw new Error(r.message)
  await h.elapse()
  const exec = h.f.store.list('executions').find(e => e.dispatch_id === r.dispatches[0]!.dispatch_id)!
  return { roomId: room.room_id, executionId: exec.execution_id, sessionId: exec.executor_session_id }
}

test('两个任务三张卡：Room 范围只列本 Room 的两张，全部范围列三张；全部允许逐张回送并逐项回显', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { approvals: true, approvals_active: true })
    const a = await h.dispatched()
    await requestApproval(h, a.sessionId, '1', bash('npm publish', 'a1'))
    await requestApproval(h, a.sessionId, '2', bash('npm run deploy', 'a2'))
    const b = await secondTask(h)
    await requestApproval(h, b.sessionId, '1', bash('make release', 'b1'))

    const room = await h.dispatch.previewApprovalBatch({ roomId: h.room.room_id })
    assert.ok(room.ok)
    assert.deepEqual(room.items.map(i => [i.executionId, i.requestId]), [[a.executionId, '1'], [a.executionId, '2']])
    const all = await h.dispatch.previewApprovalBatch({ all: true })
    assert.ok(all.ok)
    assert.equal(all.items.length, 3)
    const bTask = all.items.find(i => i.executionId === b.executionId)?.taskId
    assert.ok(bTask !== undefined && bTask !== h.task.task_id, '跨任务的项带各自的任务 id（跨任务二次确认据此列出所属任务）')
    assert.deepEqual(all.items.filter(i => i.executionId === a.executionId).map(i => i.taskId), [h.task.task_id, h.task.task_id])
    assert.deepEqual(all.items.find(i => i.executionId === b.executionId)?.subject, bash('make release', 'b1'))
    assert.ok(all.items.every(i => i.combo?.combo_ref !== undefined), 'F018-CODE-005：项带派工的组合快照（跨任务时界面据此给成员名）')

    const r = await h.dispatch.answerApprovalsBatch({ token: all.token, items: all.items.map(i => ({ executionId: i.executionId, requestId: i.requestId })), decision: 'allow' })
    assert.ok(r.ok)
    assert.deepEqual(r.results.map(x => x.outcome), ['answered', 'answered', 'answered'])
    assert.deepEqual(h.executors.calls.approve.map(x => [x.sessionId, x.requestId]), [[a.sessionId, '1'], [a.sessionId, '2'], [b.sessionId, '1']])
    assert.deepEqual((approvalOp(h, b.executionId, '1')!.intent as { basis?: unknown }).basis, { kind: 'batch', ref: all.token, ask_reason: 'no_rule' })
  } finally { await h.f.close() }
})

test('确认期间新到的红线卡不被一并应答，仍在等待；快照外的项回显 not_in_snapshot', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { approvals: true, approvals_active: true })
    const { executionId, sessionId } = await h.dispatched()
    await requestApproval(h, sessionId, '1', bash('npm publish', 'c1'))
    const preview = await h.dispatch.previewApprovalBatch({ roomId: h.room.room_id })
    assert.ok(preview.ok)
    await requestApproval(h, sessionId, '2', bash('git push --force origin main', 'c2'))
    const r = await h.dispatch.answerApprovalsBatch({
      token: preview.token, items: [{ executionId, requestId: '1' }, { executionId, requestId: '2' }], decision: 'allow',
    })
    assert.ok(r.ok)
    assert.deepEqual(r.results.map(x => [x.requestId, x.outcome]), [['1', 'answered'], ['2', 'not_in_snapshot']])
    assert.deepEqual(h.executors.calls.approve.map(x => x.requestId), ['1'])
    assert.equal(observed(h, executionId), 'waiting_approval')
    const again = await h.dispatch.previewApprovalBatch({ roomId: h.room.room_id })
    assert.deepEqual(again.ok ? again.items.map(i => i.requestId) : again.code, ['2'], '红线卡仍在待答')
    // T029：确认框逐项写明来问原因与红线名
    assert.deepEqual(again.ok ? again.items.map(i => [i.askReason, i.redLineId, i.redLineLabel]) : again.code, [['red_line', 'force_push', '强推远端']])
  } finally { await h.f.close() }
})

test('旧执行结束后同一会话的新执行重用 requestId：快照里的旧项回显已过期 / 已换执行，不误答新请求', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { approvals: true, approvals_active: true })
    const first = await h.dispatched()
    await requestApproval(h, first.sessionId, '1', bash('npm publish', 'c1'))
    const preview = await h.dispatch.previewApprovalBatch({ roomId: h.room.room_id })
    assert.ok(preview.ok)
    await h.emit(first.sessionId, { kind: 'turn_completed', ...at(5) })
    const second = await h.dispatched('m-2', '@codex 再来')
    assert.equal(second.sessionId, first.sessionId, '续用同一会话')
    await requestApproval(h, second.sessionId, '1', bash('npm publish', 'c9'))
    const r = await h.dispatch.answerApprovalsBatch({ token: preview.token, items: [{ executionId: first.executionId, requestId: '1' }], decision: 'allow' })
    assert.ok(r.ok)
    assert.equal(r.results[0]?.outcome, 'execution_changed')
    assert.deepEqual(h.executors.calls.approve, [])
    assert.equal(approvalOp(h, second.executionId, '1'), undefined, '新执行的同号请求未被误答')
  } finally { await h.f.close() }
})

test('与人工 / 自动竞争：快照后被人工答掉的项回显 already_answered，只回送一次；未知 token 拒绝', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { approvals: true, approvals_active: true })
    const { executionId, sessionId } = await h.dispatched()
    await requestApproval(h, sessionId, '1', bash('npm publish', 'c1'))
    await requestApproval(h, sessionId, '2', bash('npm run deploy', 'c2'))
    const preview = await h.dispatch.previewApprovalBatch({ roomId: h.room.room_id })
    assert.ok(preview.ok)
    const items = preview.items.map(i => ({ executionId: i.executionId, requestId: i.requestId }))
    const [manual, batch] = await Promise.all([
      h.dispatch.answerApproval({ executionId, requestId: '1', decision: 'deny' }),
      h.dispatch.answerApprovalsBatch({ token: preview.token, items, decision: 'allow' }),
    ])
    assert.ok(manual.ok && batch.ok)
    assert.deepEqual(batch.results.map(x => [x.requestId, x.outcome, x.decision]), [['1', 'already_answered', 'deny'], ['2', 'answered', 'allow']])
    assert.deepEqual(h.executors.calls.approve.map(x => [x.requestId, x.decision]), [['1', 'deny'], ['2', 'allow']])
    // 已被自动应答的请求从不进快照（自动档下没有卡）
    const unknown = await h.dispatch.answerApprovalsBatch({ token: 'tok_missing', items, decision: 'allow' })
    assert.equal('code' in unknown ? unknown.code : 'ok', 'approval_batch_expired')
  } finally { await h.f.close() }
})

test('快照有 TTL：预览满 10 分钟后 token 失效（approval_batch_expired），未满照常应答', async () => {
  const h = await dispatchHarness()
  try {
    const stale = await h.dispatch.previewApprovalBatch({ all: true })
    assert.ok(stale.ok)
    h.f.tick(APPROVAL_BATCH_TTL_MS - 1000)
    const fresh = await h.dispatch.previewApprovalBatch({ all: true })
    assert.ok(fresh.ok)
    h.f.tick(1001)
    const expired = await h.dispatch.answerApprovalsBatch({ token: stale.token, items: [], decision: 'allow' })
    assert.equal('code' in expired ? expired.code : 'ok', 'approval_batch_expired')
    const ok = await h.dispatch.answerApprovalsBatch({ token: fresh.token, items: [], decision: 'allow' })
    assert.ok(ok.ok)
    // 过期的 token 已被清掉：时钟回拨也不复活
    h.f.tick(-APPROVAL_BATCH_TTL_MS)
    const gone = await h.dispatch.answerApprovalsBatch({ token: stale.token, items: [], decision: 'allow' })
    assert.equal('code' in gone ? gone.code : 'ok', 'approval_batch_expired')
  } finally { await h.f.close() }
})

test(`快照数有上限（${MAX_APPROVAL_BATCH_SNAPSHOTS}）：超出先淘汰最旧的，被淘汰的 token 返回 approval_batch_expired`, async () => {
  const h = await dispatchHarness()
  try {
    const tokens: string[] = []
    for (let n = 0; n <= MAX_APPROVAL_BATCH_SNAPSHOTS; n++) {
      const p = await h.dispatch.previewApprovalBatch({ all: true })
      assert.ok(p.ok)
      tokens.push(p.token)
    }
    const oldest = await h.dispatch.answerApprovalsBatch({ token: tokens[0]!, items: [], decision: 'allow' })
    assert.equal('code' in oldest ? oldest.code : 'ok', 'approval_batch_expired')
    for (const token of [tokens[1]!, tokens[tokens.length - 1]!]) {
      const r = await h.dispatch.answerApprovalsBatch({ token, items: [], decision: 'allow' })
      assert.ok(r.ok, token)
    }
  } finally { await h.f.close() }
})

test('F056-CODE-001：taskIds 与 items 过滤严格限定预览与提交快照，绝不越界应答其他项目或独立会话请求', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { approvals: true, approvals_active: true })
    const a1 = await h.dispatched()
    await requestApproval(h, a1.sessionId, 'a1-1', bash('npm test', 'a1-1'))
    await requestApproval(h, a1.sessionId, 'a1-2', bash('npm run lint', 'a1-2'))

    const a2Task = await new TaskService(h.f).createTask({ goal: '项目A任务2', idempotencyKey: 'k-a2' })
    const rA2 = await h.dispatch.send({ roomId: a2Task.room.room_id, clientMessageId: 'a2-1', body: '@codex 做', mentions: [{ comboRef: CODEX.comboRef }], mode: 'implement' })
    assert.ok(rA2.ok)
    await h.elapse()
    const a2Exec = h.f.store.list('executions').find(e => e.dispatch_id === rA2.dispatches[0]!.dispatch_id)!
    await requestApproval(h, a2Exec.executor_session_id, 'a2-1', bash('npm run build', 'a2-1'))

    const b = await secondTask(h)
    await requestApproval(h, b.sessionId, 'b-1', bash('make deploy', 'b-1'))

    // 仅预览项目 A 的两个任务（taskIds 限定）：不得包含任务 B 的 b-1
    const scoped = await h.dispatch.previewApprovalBatch({ all: true, taskIds: [h.task.task_id, a2Task.task.task_id] })
    assert.ok(scoped.ok)
    assert.deepEqual(
      scoped.items.map(i => [i.executionId, i.requestId]).sort(),
      [[a1.executionId, 'a1-1'], [a1.executionId, 'a1-2'], [a2Exec.execution_id, 'a2-1']].sort(),
      'taskIds 限定后不得混入范围外任务的请求',
    )

    // 即使客户端误提交快照外的 b-1，服务端也必须拒绝为 not_in_snapshot，只应答 A 的请求
    const ans = await h.dispatch.answerApprovalsBatch({
      token: scoped.token,
      items: [...scoped.items.map(i => ({ executionId: i.executionId, requestId: i.requestId })), { executionId: b.executionId, requestId: 'b-1' }],
      decision: 'deny',
    })
    assert.ok(ans.ok)
    assert.equal(ans.results.find(r => r.requestId === 'b-1')?.outcome, 'not_in_snapshot')
    assert.equal(h.executors.calls.approve.some(c => c.sessionId === b.sessionId), false, '任务 B 的审批不得被提交')

    // 仅预览明确勾选的 items 子集（F056-CODE-023 共用底座）
    await requestApproval(h, b.sessionId, 'b-2', bash('make check', 'b-2'))
    const picked = await h.dispatch.previewApprovalBatch({ roomId: b.roomId, items: [{ executionId: b.executionId, requestId: 'b-2' }] })
    assert.ok(picked.ok)
    assert.deepEqual(picked.items.map(i => i.requestId), ['b-2'], 'items 子集限定只拍所选请求')
  } finally { await h.f.close() }
})
