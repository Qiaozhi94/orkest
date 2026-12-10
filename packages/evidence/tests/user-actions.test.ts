/**
 * F016 T029（`FR-008`, `FR-012`, `AC-009`, `AC-014`；design §4「成员拿到标识的来源」、§6 树顶动作）——验收视图里的用户动作。
 *
 * - 发起检视：冷启动检视的指令逐条冻结所选主张 `<claim_id>@<rev> 主张文本` 并要求按 `claim_results` 回报；勾选的待复检 Finding
 *   放进 `findingBrief`；经 Core `proposeForCapability`（行为「检视」）出推荐卡。
 * - 为主张设计验证：同样冻结主张，开新的「验证」实例（`startCombo: verify`，行为「实现」）。
 * - 手动把检视结论附为主张证据：派工须属本任务；实现行为派工记为自述。
 * - 上次查看：按（任务, 查看者）记一个时刻。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { CapabilityDispatchView } from '@qiaozhi/orkest-contracts'

import { approveProposal, createClaim, markNotApplicable, modifyClaim, recordProposal } from '../src/claims.ts'
import { applyFindingUpdates, dismissFinding, recordMemberFindings } from '../src/findings.ts'
import { attachEvidence } from '../src/links.ts'
import { isRejection } from '../src/runtime.ts'
import type { ClaimRecord } from '../src/schema.ts'
import { attachDispatchEvidence, designVerification, markSeen, startReview } from '../src/user-actions.ts'
import type { UserActionsCore } from '../src/user-actions.ts'
import { memoryRuntime } from './support/runtime.ts'

const view = (id: string, over: Partial<CapabilityDispatchView>): CapabilityDispatchView => ({
  dispatchId: id, taskId: 'tsk_1', roomId: 'rom_1', state: 'settled', origin: 'user', targetParticipantId: 'p', participantLabel: 'm', createdAt: 'x', outputRefs: [], ...over,
})

const SETTLED = '2026-10-09T08:00:05.000Z'
function core(views: CapabilityDispatchView[] = [view('dsp_impl', { mode: 'implement' }), view('dsp_rev', { mode: 'verify', coldStart: true, settledAt: SETTLED, verifyVerdict: 'pass' })]) {
  const proposed: Record<string, unknown>[] = []
  const c: UserActionsCore = {
    dispatchesOf: async () => views,
    proposeForCapability: async input => { proposed.push(input as Record<string, unknown>); return { dispatch_id: 'dsp_rec' } },
  }
  return { c, proposed }
}

/** 把 Finding 记为已发送（实现派工已提交）。 */
async function sent(rt: Awaited<ReturnType<typeof memoryRuntime>>, findingId: string) {
  await rt.store.put('finding_events', { id: `fev_${findingId.slice(-24)}`, finding_id: findingId, type: 'sent', by: 'dispatch:dsp_fix', idempotency_key: `sent:dsp_fix:${findingId}`, at: rt.now() })
}

async function claims() {
  const rt = await memoryRuntime()
  const a = await createClaim(rt, { taskId: 'tsk_1', text: '锁定三次', requestId: 'a' })
  const b = await createClaim(rt, { taskId: 'tsk_1', text: '十五分钟解锁', requestId: 'b' })
  assert.ok(!isRejection(a) && !isRejection(b))
  return { rt, a: a as ClaimRecord, b: b as ClaimRecord }
}

test('发起检视：冻结所选主张并要求 claim_results；待复检 Finding 进 brief；行为检视、对象可选', async () => {
  const { rt, a, b } = await claims()
  const ctx = { taskId: 'tsk_1', dispatch: view('dsp_rev', { mode: 'verify' }), executionId: 'exe', suggestionId: 'hsg' }
  const { recorded } = await recordMemberFindings(rt, async () => ({ kind: 'none', reason: 'no_artifact' }), ctx, [{ severity: 'major', body: '并发' }])
  await sent(rt, recorded[0]!.id)
  const { c, proposed } = core()
  const r = await startReview(rt, c, { taskId: 'tsk_1', claimIds: [a.id, b.id], findingIds: [recorded[0]!.id], subjectDispatchId: 'dsp_impl', comboRef: 'claude-code/x/y/z', requestId: 'q1' })
  assert.ok(!isRejection(r))
  const input = proposed[0]!
  assert.deepEqual([input.behavior, input.roomId, input.subjectDispatchId, input.comboRef, input.requestId], ['verify', 'rom_1', 'dsp_impl', 'claude-code/x/y/z', 'q1'])
  assert.match(String(input.instruction), new RegExp(`${a.id}@1 锁定三次\\n${b.id}@1 十五分钟解锁`, 'u'))
  assert.match(String(input.instruction), /evidence\.claim_results/u)
  assert.deepEqual((input.findingBrief as { ids: string[] }).ids, [recorded[0]!.id])
  const bad = await startReview(rt, c, { taskId: 'tsk_2', claimIds: [a.id], requestId: 'q2' })
  assert.ok(isRejection(bad) && bad.code === 'claim_not_in_task')
})

test('F016-CODE-031：发起检视的待复检 Finding 只收 sent / acknowledged——draft 拒（finding_not_sent），已关闭拒（finding_closed），都不出推荐卡', async () => {
  const { rt, a } = await claims()
  const ctx = { taskId: 'tsk_1', dispatch: view('dsp_rev', { mode: 'verify' }), executionId: 'exe', suggestionId: 'hsg' }
  const { recorded } = await recordMemberFindings(rt, async () => ({ kind: 'none', reason: 'no_artifact' }), ctx, [
    { severity: 'major', body: '草稿' }, { severity: 'major', body: '已发送' }, { severity: 'major', body: '已确认' }, { severity: 'major', body: '已驳回' },
  ])
  const [draft, sentOne, acked, closed] = recorded.map(f => f.id) as [string, string, string, string]
  await sent(rt, sentOne)
  await sent(rt, acked)
  await applyFindingUpdates(rt, { ...ctx, dispatch: view('dsp_fix', { mode: 'implement', findingIds: [acked] }) }, [{ id: acked, state: 'acknowledged' }])
  assert.ok(!isRejection(await dismissFinding(rt, { findingId: closed, reason: '不改', requestId: 'u1' })))
  const { c, proposed } = core()
  const base = { taskId: 'tsk_1', claimIds: [a.id] }
  const notSent = await startReview(rt, c, { ...base, findingIds: [sentOne, draft], requestId: 'q1' })
  assert.ok(isRejection(notSent) && notSent.code === 'finding_not_sent', '草稿还没交给实现成员，不能复检')
  const gone = await startReview(rt, c, { ...base, findingIds: [closed], requestId: 'q2' })
  assert.ok(isRejection(gone) && gone.code === 'finding_closed')
  assert.deepEqual(proposed, [])
  assert.ok(!isRejection(await startReview(rt, c, { ...base, findingIds: [sentOne, acked], requestId: 'q3' })))
  const brief = (proposed as Record<string, unknown>[])[0]!.findingBrief as { ids: string[] }
  assert.deepEqual([...brief.ids].sort(), [sentOne, acked].sort())
})

test('为主张设计验证：开新的验证实例（实现、startCombo verify），冻结主张并要求给出命令清单', async () => {
  const { rt, a } = await claims()
  const { c, proposed } = core()
  await designVerification(rt, c, { taskId: 'tsk_1', claimIds: [a.id], requestId: 'q1' })
  const input = proposed[0]!
  assert.deepEqual([input.behavior, input.startCombo], ['implement', { comboId: 'verify' }])
  assert.match(String(input.instruction), new RegExp(`${a.id}@1 锁定三次`, 'u'))
  assert.match(String(input.instruction), /evidence\.commands/u)
})

test('手动附检视结论：须属本任务；实现派工记自述；上次查看记时刻', async () => {
  const { rt, a } = await claims()
  const { c } = core()
  const ok = await attachDispatchEvidence(rt, c, { taskId: 'tsk_1', claimId: a.id, dispatchId: 'dsp_rev', stance: 'supports', requestId: 'u1' })
  assert.ok(!isRejection(ok) && ok.self_report === false && ok.origin === 'user')
  const self = await attachDispatchEvidence(rt, c, { taskId: 'tsk_1', claimId: a.id, dispatchId: 'dsp_impl', stance: 'supports', requestId: 'u2' })
  assert.ok(!isRejection(self) && self.self_report === true)
  const foreign = await attachDispatchEvidence(rt, c, { taskId: 'tsk_1', claimId: a.id, dispatchId: 'dsp_other', stance: 'supports', requestId: 'u3' })
  assert.ok(isRejection(foreign) && foreign.code === 'dispatch_not_in_task')
  await markSeen(rt, { taskId: 'tsk_1', viewer: 'user' })
  assert.equal(rt.store.list('seen_marks')[0]?.seen_at, rt.now())
})

test('F016-CODE-003：附检视结论只收已结算、有结论的检视，立场须与结论一致；运行中 / 不通过附为支持都被拒', async () => {
  const { rt, a } = await claims()
  const { c } = core([
    view('dsp_run', { mode: 'verify', coldStart: true, state: 'running' }),
    view('dsp_fail', { mode: 'verify', coldStart: true, settledAt: SETTLED, verifyVerdict: 'fail' }),
    view('dsp_pass', { mode: 'verify', coldStart: true, settledAt: SETTLED, verifyVerdict: 'pass' }),
    view('dsp_und', { mode: 'verify', coldStart: true, settledAt: SETTLED, verifyVerdict: 'undetermined' }),
    view('dsp_nores', { mode: 'verify', coldStart: true, settledAt: SETTLED, verifyVerdict: 'no_result' }),
    view('dsp_legacy', { settledAt: SETTLED }),
  ])
  const attach = (dispatchId: string, stance: 'supports' | 'refutes', requestId: string) => attachDispatchEvidence(rt, c, { taskId: 'tsk_1', claimId: a.id, dispatchId, stance, requestId })
  const code = (r: unknown) => (isRejection(r) ? r.code : 'ok')
  assert.equal(code(await attach('dsp_run', 'supports', 'r1')), 'review_not_settled', '运行中的检视')
  assert.equal(code(await attach('dsp_fail', 'supports', 'r2')), 'stance_mismatch', '不通过的检视不能附为支持')
  assert.equal(code(await attach('dsp_pass', 'refutes', 'r3')), 'stance_mismatch', '通过的检视不能附为反驳')
  assert.equal(code(await attach('dsp_und', 'supports', 'r4')), 'review_no_verdict')
  assert.equal(code(await attach('dsp_nores', 'supports', 'r5')), 'review_no_verdict')
  assert.equal(code(await attach('dsp_legacy', 'supports', 'r6')), 'review_no_verdict', '无行为记录的历史派工没有可核对的检视结论')
  const refuted = await attach('dsp_fail', 'refutes', 'r7')
  assert.ok(!isRejection(refuted) && refuted.stance === 'refutes')
  const passed = await attach('dsp_pass', 'supports', 'r8')
  assert.ok(!isRejection(passed) && passed.stance === 'supports' && passed.self_report === false)
  assert.equal(rt.store.list('evidence_links').length, 2, '被拒的不落链接')
})

test('F016-CODE-056（#33）：检视对该主张已有自己的 claim_result 时以它为准——整体通过、但判该主张不通过的检视不能附为支持，可附为反驳', async () => {
  const { rt, a } = await claims()
  const { c } = core([view('dsp_v', { mode: 'verify', coldStart: true, settledAt: SETTLED, verifyVerdict: 'pass' })])
  // 检视 V 按冻结指令回报：主张 a 不通过（V 的整体结论仍是 pass）。
  const own = await attachEvidence(rt, { claimId: a.id, rev: 1, stance: 'refutes', ref: 'dispatch:dsp_v', origin: 'claim_result', fromDispatchId: 'dsp_v', selfReport: false, key: ['hsg_v', '0'] })
  assert.ok(!isRejection(own))
  rt.tick()
  const over = await attachDispatchEvidence(rt, c, { taskId: 'tsk_1', claimId: a.id, dispatchId: 'dsp_v', stance: 'supports', requestId: 'u1' })
  assert.ok(isRejection(over) && over.code === 'stance_mismatch', '用户附加不得盖过检视者对该主张的驳回')
  assert.equal(rt.store.list('evidence_links').length, 1, '被拒的不落链接')
  const agree = await attachDispatchEvidence(rt, c, { taskId: 'tsk_1', claimId: a.id, dispatchId: 'dsp_v', stance: 'refutes', requestId: 'u2' })
  assert.ok(!isRejection(agree) && agree.stance === 'refutes', '与检视者自己对该主张的结论一致即可附')
})

test('F016-CODE-056：同一检视对同一主张有多条结论（先通过、后不通过）时驳回优先——不能附为支持', async () => {
  const { rt, a } = await claims()
  const { c } = core([view('dsp_v', { mode: 'verify', coldStart: true, settledAt: SETTLED, verifyVerdict: 'pass' })])
  // 先落「通过」、再落「不通过」：按写入顺序取第一条会得到「通过」，判据须是驳回优先。
  assert.ok(!isRejection(await attachEvidence(rt, { claimId: a.id, rev: 1, stance: 'supports', ref: 'dispatch:dsp_v', origin: 'claim_result', fromDispatchId: 'dsp_v', selfReport: false, key: ['hsg_v', '0'] })))
  assert.ok(!isRejection(await attachEvidence(rt, { claimId: a.id, rev: 1, stance: 'refutes', ref: 'dispatch:dsp_v', origin: 'claim_result', fromDispatchId: 'dsp_v', selfReport: false, key: ['hsg_v2', '0'] })))
  assert.equal(rt.store.list('evidence_links')[0]?.stance, 'supports', '前置：第一条是通过')
  const over = await attachDispatchEvidence(rt, c, { taskId: 'tsk_1', claimId: a.id, dispatchId: 'dsp_v', stance: 'supports', requestId: 'u1' })
  assert.ok(isRejection(over) && over.code === 'stance_mismatch', '有一条驳回即不能附为支持')
  const agree = await attachDispatchEvidence(rt, c, { taskId: 'tsk_1', claimId: a.id, dispatchId: 'dsp_v', stance: 'refutes', requestId: 'u2' })
  assert.ok(!isRejection(agree) && agree.stance === 'refutes')
})

test('F016-CODE-057：链接钉在校验时的 revision——校验之后、写入之前主张被改，链接不顺延到新 revision', async () => {
  const { rt, a } = await claims()
  const { c } = core([view('dsp_v', { mode: 'verify', coldStart: true, settledAt: SETTLED, verifyVerdict: 'pass' })])
  let release = () => {}
  const gate = new Promise<void>(r => { release = r })
  const blocker = rt.queue.run(() => gate) // 占住队列：改写与附加都排在它后面
  const attaching = attachDispatchEvidence(rt, c, { taskId: 'tsk_1', claimId: a.id, dispatchId: 'dsp_v', stance: 'supports', requestId: 'u1' })
  rt.tick(10_000)
  const modifying = modifyClaim(rt, { claimId: a.id, text: '锁定五次', requestId: 'm1' }) // 先于附加的写入入队
  await new Promise(r => setImmediate(r)) // 附加完成校验（读到 r1）并入队
  release()
  await blocker
  const rev = await modifying
  assert.ok(!isRejection(rev) && rev.rev === 2, '前置：写入前主张已改为 r2')
  const link = await attaching
  assert.ok(!isRejection(link) && link.claim_rev === 1, '校验的是 r1，链接只挂在 r1 下，不支撑 r2')
})

test('F016-CODE-057（#33）：主张当前 revision 生效之前结算的检视、或检视自己回报的是旧 revision，都不能附到当前 revision', async () => {
  const { rt, a } = await claims()
  const late = '2026-10-09T08:00:20.000Z'
  const { c } = core([
    view('dsp_old', { mode: 'verify', coldStart: true, settledAt: SETTLED, verifyVerdict: 'pass' }),
    view('dsp_r1', { mode: 'verify', coldStart: true, settledAt: late, verifyVerdict: 'pass' }),
    view('dsp_new', { mode: 'verify', coldStart: true, settledAt: late, verifyVerdict: 'pass' }),
  ])
  // dsp_r1 按冻结指令验的是 r1（结算晚于 r2 生效）。
  assert.ok(!isRejection(await attachEvidence(rt, { claimId: a.id, rev: 1, stance: 'supports', ref: 'dispatch:dsp_r1', origin: 'claim_result', fromDispatchId: 'dsp_r1', selfReport: false, key: ['hsg_r1', '0'] })))
  rt.tick(10_000) // 08:00:10 改为 r2：检视 dsp_old 在 08:00:05 就结算了，验的是 r1
  assert.ok(!isRejection(await modifyClaim(rt, { claimId: a.id, text: '锁定五次', requestId: 'm1' })))
  const code = (r: unknown) => (isRejection(r) ? r.code : 'ok')
  const attach = (dispatchId: string, requestId: string) => attachDispatchEvidence(rt, c, { taskId: 'tsk_1', claimId: a.id, dispatchId, stance: 'supports', requestId })
  assert.equal(code(await attach('dsp_old', 'u1')), 'review_predates_revision', 'r2 生效前结算的检视')
  assert.equal(code(await attach('dsp_r1', 'u2')), 'review_predates_revision', '检视自己回报的是 r1')
  assert.equal(rt.store.list('evidence_links').filter(l => l.origin === 'user').length, 0, '被拒的不落链接')
  const ok = await attach('dsp_new', 'u3')
  assert.ok(!isRejection(ok) && ok.claim_rev === 2, 'r2 生效之后结算、没有旧 revision 回报的检视可附')
})

test('F016-CODE-078（US-002 验收 6）：「开发」检视先结算、主张后写——检视早于主张创建（r1），可附到 r1', async () => {
  const rt = await memoryRuntime()
  const { c } = core([view('dsp_dev', { mode: 'verify', coldStart: true, settledAt: SETTLED, verifyVerdict: 'pass' })])
  rt.tick(10_000) // 08:00:10 才写主张：检视 08:00:05 已结算，它的指令里本来就没有主张
  const a = await createClaim(rt, { taskId: 'tsk_1', text: '锁定三次', requestId: 'a' })
  assert.ok(!isRejection(a))
  const ok = await attachDispatchEvidence(rt, c, { taskId: 'tsk_1', claimId: a.id, dispatchId: 'dsp_dev', stance: 'supports', requestId: 'u1' })
  assert.ok(!isRejection(ok) && ok.claim_rev === 1 && ok.stance === 'supports', '第 1 版不是文本「改变」：早于创建结算的检视可附')
})

test('F016-CODE-078：检视早于成员提议被批准（r1 来自提议），可附到 r1', async () => {
  const rt = await memoryRuntime()
  const { c } = core([view('dsp_dev', { mode: 'verify', coldStart: true, settledAt: SETTLED, verifyVerdict: 'pass' })])
  const p = await recordProposal(rt, { taskId: 'tsk_1', kind: 'create', text: '锁定三次', reason: '补一条', index: 0, fromDispatchId: 'dsp_impl', fromSuggestionId: 'hsg_1' })
  assert.ok(!isRejection(p))
  rt.tick(10_000)
  const rev = await approveProposal(rt, { proposalId: p.id, requestId: 'ap1' })
  assert.ok(!isRejection(rev) && rev.rev === 1)
  const ok = await attachDispatchEvidence(rt, c, { taskId: 'tsk_1', claimId: rev.claim_id, dispatchId: 'dsp_dev', stance: 'supports', requestId: 'u1' })
  assert.ok(!isRejection(ok) && ok.claim_rev === 1)
})

test('F016-CODE-078：不改文本的 revision（标为不适用、按原文改回）不算基线变化——之前结算的检视仍可附；文本真改过之后，更早的检视被拒', async () => {
  const { rt, a } = await claims()
  const early = '2026-10-09T08:00:01.000Z' // 晚于 r1（08:00:00）
  const mid = '2026-10-09T08:00:25.000Z'
  const { c } = core([
    view('dsp_early', { mode: 'verify', coldStart: true, settledAt: early, verifyVerdict: 'pass' }),
    view('dsp_mid', { mode: 'verify', coldStart: true, settledAt: mid, verifyVerdict: 'pass' }),
  ])
  const code = (r: unknown) => (isRejection(r) ? r.code : 'ok')
  const attach = (dispatchId: string, requestId: string) => attachDispatchEvidence(rt, c, { taskId: 'tsk_1', claimId: a.id, dispatchId, stance: 'supports', requestId })
  rt.tick(10_000) // 08:00:10 r2：标为不适用（文本不变）
  assert.ok(!isRejection(await markNotApplicable(rt, { claimId: a.id, reason: '本期不做', requestId: 'n1' })))
  rt.tick(10_000) // 08:00:20 r3：按原文改回（文本仍不变）
  assert.ok(!isRejection(await modifyClaim(rt, { claimId: a.id, text: '锁定三次', requestId: 'm1' })))
  const r3 = await attach('dsp_early', 'u1')
  assert.ok(!isRejection(r3) && r3.claim_rev === 3, 'r2 / r3 都没改文本：r2 之前结算的检视仍可附到当前 revision')
  rt.tick(10_000) // 08:00:30 r4：真改文本
  assert.ok(!isRejection(await modifyClaim(rt, { claimId: a.id, text: '锁定五次', requestId: 'm2' })))
  rt.tick(10_000) // 08:00:40 r5：再标为不适用（不改文本）——基准仍是 r4
  assert.ok(!isRejection(await markNotApplicable(rt, { claimId: a.id, reason: '本期不做', requestId: 'n2' })))
  const rejected = await attach('dsp_mid', 'u2')
  assert.ok(isRejection(rejected) && rejected.code === 'review_predates_revision', '文本在 r4 改过：r4 之前结算的检视不能附')
  assert.match(rejected.message, /r4/u, '文案点名文本改变的那个 revision')
  assert.equal(code(await attach('dsp_early', 'u3')), 'review_predates_revision')
})

test('F016-CODE-078：文本改过两次时以最近一次为准——两次之间结算的检视不能附', async () => {
  const { rt, a } = await claims()
  const between = '2026-10-09T08:00:15.000Z'
  const { c } = core([view('dsp_between', { mode: 'verify', coldStart: true, settledAt: between, verifyVerdict: 'pass' })])
  rt.tick(10_000) // 08:00:10 r2 改文本
  assert.ok(!isRejection(await modifyClaim(rt, { claimId: a.id, text: '锁定四次', requestId: 'm1' })))
  rt.tick(10_000) // 08:00:20 r3 再改文本
  assert.ok(!isRejection(await modifyClaim(rt, { claimId: a.id, text: '锁定五次', requestId: 'm2' })))
  const r = await attachDispatchEvidence(rt, c, { taskId: 'tsk_1', claimId: a.id, dispatchId: 'dsp_between', stance: 'supports', requestId: 'u1' })
  assert.ok(isRejection(r) && r.code === 'review_predates_revision' && /r3/u.test(r.message), '检视验过 r2 的文本，没见过 r3')
})
