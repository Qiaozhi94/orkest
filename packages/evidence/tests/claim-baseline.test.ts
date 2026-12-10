/**
 * F016 T019（`FR-001`, `AC-001`；design §3 `claims` / `claim_revisions` / `claim_proposals`）——主张与验收基线。
 *
 * - 用户新建 / 改写 / 撤回 / 标为不适用：各自直接生成新 revision（不可变、只前进）；同一请求 id 重复提交返回已有结果。
 * - 成员提议 → 基线变更请求（pending），批准前主张按旧 revision；批准 → 新 revision（origin member_proposal、带 proposal_id），
 *   旧 revision 仍可读；拒绝 → 保持原 revision；同一主张新的 pending 请求使旧的 superseded。
 * - 先写 revision 后推指针；崩在两步之间 → 启动前推（含新建主张的 claims 记录、已应用请求的决定）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  approveProposal, claimsOf, createClaim, forwardClaimPointers, modifyClaim, markNotApplicable, recordProposal, rejectProposal, revisionsOf, withdrawClaim,
} from '../src/claims.ts'
import { isRejection } from '../src/runtime.ts'
import { memoryRuntime } from './support/runtime.ts'

const ok = <T>(value: T): Exclude<T, { ok: false }> => {
  assert.ok(!isRejection(value), JSON.stringify(value))
  return value as Exclude<T, { ok: false }>
}

test('用户新建 / 改写 / 撤回：各自直接生成新 revision；同一请求 id 幂等；撤回后不能再改', async () => {
  const rt = await memoryRuntime()
  const a = ok(await createClaim(rt, { taskId: 'tsk_1', text: '登录失败三次锁定账号', requestId: 'r1' }))
  const again = ok(await createClaim(rt, { taskId: 'tsk_1', text: '别的', requestId: 'r1' }))
  assert.equal(again.id, a.id, '同一请求 id 返回同一主张')
  const b = ok(await createClaim(rt, { taskId: 'tsk_1', text: '锁定 15 分钟后自动解锁', requestId: 'r2' }))
  assert.deepEqual(claimsOf(rt, 'tsk_1').map(c => [c.id, c.order]), [[a.id, 0], [b.id, 1]])
  ok(await modifyClaim(rt, { claimId: a.id, text: '登录失败五次锁定账号', requestId: 'r3' }))
  ok(await modifyClaim(rt, { claimId: a.id, text: '登录失败五次锁定账号', requestId: 'r3' }))
  assert.deepEqual(revisionsOf(rt, a.id).map(r => [r.rev, r.kind, r.text, r.origin]), [[1, 'create', '登录失败三次锁定账号', 'user'], [2, 'modify', '登录失败五次锁定账号', 'user']])
  assert.equal(rt.store.get('claims', a.id)?.current_rev, 2)
  ok(await withdrawClaim(rt, { claimId: a.id, reason: '需求取消', requestId: 'r4' }))
  const withdrawn = rt.store.get('claims', a.id)
  assert.deepEqual([withdrawn?.state, withdrawn?.current_rev], ['withdrawn', 3])
  assert.equal(revisionsOf(rt, a.id)[2]?.text, '登录失败五次锁定账号', '撤回 revision 保留撤回时的文本')
  const late = await modifyClaim(rt, { claimId: a.id, text: 'x', requestId: 'r5' })
  assert.ok(isRejection(late) && late.code === 'claim_withdrawn')
  ok(await markNotApplicable(rt, { claimId: b.id, reason: '本期不做', requestId: 'r6' }))
  assert.equal(revisionsOf(rt, b.id).at(-1)?.kind, 'not_applicable')
  assert.ok(isRejection(await modifyClaim(rt, { claimId: 'clm_000000000000000000000000', text: 'x', requestId: 'r7' })))
})

test('成员提议：批准前按旧 revision；批准生成新 revision（旧的仍可读）；拒绝保持原样；新请求使旧 pending superseded', async () => {
  const rt = await memoryRuntime()
  const a = ok(await createClaim(rt, { taskId: 'tsk_1', text: '登录失败三次锁定账号', requestId: 'r1' }))
  const from = { fromDispatchId: 'dsp_1', fromSuggestionId: 'hsg_1' }
  const p1 = ok(await recordProposal(rt, { taskId: 'tsk_1', kind: 'modify', claimId: a.id, text: '登录失败十次锁定', reason: '用户反馈太严', index: 0, ...from }))
  assert.equal(p1.state, 'pending')
  assert.equal(rt.store.get('claims', a.id)?.current_rev, 1, '批准前不生效')
  const p1Again = ok(await recordProposal(rt, { taskId: 'tsk_1', kind: 'modify', claimId: a.id, text: '登录失败十次锁定', reason: '用户反馈太严', index: 0, ...from }))
  assert.equal(p1Again.id, p1.id, '同一建议同一序号只记一次')
  const p2 = ok(await recordProposal(rt, { taskId: 'tsk_1', kind: 'modify', claimId: a.id, text: '登录失败五次锁定', reason: '折中', index: 0, fromDispatchId: 'dsp_2', fromSuggestionId: 'hsg_2' }))
  assert.equal(rt.store.get('claim_proposals', p1.id)?.state, 'superseded')
  const stale = await approveProposal(rt, { proposalId: p1.id, requestId: 'r2' })
  assert.ok(isRejection(stale) && stale.code === 'proposal_not_pending')
  ok(await approveProposal(rt, { proposalId: p2.id, requestId: 'r3', note: '同意' }))
  const revs = revisionsOf(rt, a.id)
  assert.deepEqual(revs.map(r => [r.rev, r.text, r.origin, r.proposal_id]), [[1, '登录失败三次锁定账号', 'user', undefined], [2, '登录失败五次锁定', 'member_proposal', p2.id]])
  assert.deepEqual([rt.store.get('claim_proposals', p2.id)?.state, rt.store.get('claim_proposals', p2.id)?.decision_note], ['approved', '同意'])
  const p3 = ok(await recordProposal(rt, { taskId: 'tsk_1', kind: 'withdraw', claimId: a.id, reason: '不需要了', index: 0, fromDispatchId: 'dsp_3', fromSuggestionId: 'hsg_3' }))
  ok(await rejectProposal(rt, { proposalId: p3.id, requestId: 'r4', note: '还需要' }))
  assert.deepEqual([rt.store.get('claims', a.id)?.state, rt.store.get('claims', a.id)?.current_rev, rt.store.get('claim_proposals', p3.id)?.state], ['active', 2, 'rejected'])
})

test('F016-CODE-030：撤回主张时它仍 pending 的变更请求记 superseded（之后批准被拒）；崩在两步之间由启动前推补', async () => {
  const rt = await memoryRuntime()
  const a = ok(await createClaim(rt, { taskId: 'tsk_1', text: 'A', requestId: 'r1' }))
  const p = ok(await recordProposal(rt, { taskId: 'tsk_1', kind: 'modify', claimId: a.id, text: 'A（放宽）', reason: '做不到', index: 0, fromDispatchId: 'dsp_impl', fromSuggestionId: 'hsg_1' }))
  ok(await withdrawClaim(rt, { claimId: a.id, reason: '需求取消', requestId: 'w' }))
  assert.equal(rt.store.get('claim_proposals', p.id)?.state, 'superseded')
  const late = await approveProposal(rt, { proposalId: p.id, requestId: 'x' })
  assert.ok(isRejection(late) && late.code === 'proposal_not_pending')
  // 崩在「写撤回 revision / 推指针」之后、取代请求之前。
  const b = ok(await createClaim(rt, { taskId: 'tsk_1', text: 'B', requestId: 'r2' }))
  const q = ok(await recordProposal(rt, { taskId: 'tsk_1', kind: 'modify', claimId: b.id, text: 'B2', reason: 'r', index: 0, fromDispatchId: 'dsp_impl', fromSuggestionId: 'hsg_2' }))
  rt.failAfter(2)
  await withdrawClaim(rt, { claimId: b.id, reason: '取消', requestId: 'w2' }).catch(() => undefined)
  rt.failAfter(undefined)
  assert.deepEqual([rt.store.get('claims', b.id)?.state, rt.store.get('claim_proposals', q.id)?.state], ['withdrawn', 'pending'])
  await forwardClaimPointers(rt)
  assert.equal(rt.store.get('claim_proposals', q.id)?.state, 'superseded')
})

test('成员提议新建：批准后建出主张（origin member_proposal）；不属于本任务的主张不收', async () => {
  const rt = await memoryRuntime()
  const p = ok(await recordProposal(rt, { taskId: 'tsk_1', kind: 'create', text: '密码错误提示不泄露账号是否存在', reason: '安全', index: 2, fromDispatchId: 'dsp_1', fromSuggestionId: 'hsg_1' }))
  const created = ok(await approveProposal(rt, { proposalId: p.id, requestId: 'r1' }))
  const [claim] = claimsOf(rt, 'tsk_1')
  assert.equal(claim?.id, created.claim_id)
  assert.deepEqual(revisionsOf(rt, created.claim_id).map(r => [r.rev, r.kind, r.origin]), [[1, 'create', 'member_proposal']])
  const other = ok(await createClaim(rt, { taskId: 'tsk_2', text: '别的任务', requestId: 'r2' }))
  const cross = await recordProposal(rt, { taskId: 'tsk_1', kind: 'modify', claimId: other.id, text: 'x', reason: 'y', index: 0, fromDispatchId: 'dsp_1', fromSuggestionId: 'hsg_1' })
  assert.ok(isRejection(cross) && cross.code === 'claim_not_in_task')
  const noText = await recordProposal(rt, { taskId: 'tsk_1', kind: 'create', reason: 'y', index: 3, fromDispatchId: 'dsp_1', fromSuggestionId: 'hsg_1' })
  assert.ok(isRejection(noText) && noText.code === 'invalid_proposal')
})

test('先写 revision 后推指针：崩在两步之间 → 启动前推（改写、新建、已应用的请求）', async () => {
  const tables = new Map<string, Map<string, unknown>>()
  const rt = await memoryRuntime(undefined, tables)
  const a = ok(await createClaim(rt, { taskId: 'tsk_1', text: 't1', requestId: 'r1' }))
  rt.failAfter(1)
  await assert.rejects(modifyClaim(rt, { claimId: a.id, text: 't2', requestId: 'r2' }))
  rt.failAfter(1)
  await assert.rejects(createClaim(rt, { taskId: 'tsk_1', text: 'new', requestId: 'r3' }))
  rt.failAfter(undefined)
  const p = ok(await recordProposal(rt, { taskId: 'tsk_1', kind: 'not_applicable', claimId: a.id, reason: 'n/a', index: 0, fromDispatchId: 'dsp_1', fromSuggestionId: 'hsg_1' }))
  assert.equal(rt.store.get('claims', a.id)?.current_rev, 1, '崩溃：指针没推')
  const restarted = await memoryRuntime(undefined, tables)
  await forwardClaimPointers(restarted)
  assert.equal(restarted.store.get('claims', a.id)?.current_rev, 2)
  assert.equal(claimsOf(restarted, 'tsk_1').length, 2, '新建主张的 claims 记录补建')
  // 应用请求时崩在推指针之后、记决定之前：启动补记 approved。
  restarted.failAfter(2)
  await assert.rejects(approveProposal(restarted, { proposalId: p.id, requestId: 'r4' }))
  restarted.failAfter(undefined)
  assert.equal(restarted.store.get('claim_proposals', p.id)?.state, 'pending')
  await forwardClaimPointers(restarted)
  assert.deepEqual([restarted.store.get('claims', a.id)?.current_rev, restarted.store.get('claim_proposals', p.id)?.state], [3, 'approved'])
})
