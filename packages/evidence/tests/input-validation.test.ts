/**
 * F016-CODE-032 — 浏览器经插件 Remote 传来的入参只有类型声明、没有运行期校验：
 *
 * - 形状不对（缺字段、类型不对）→ `invalid_input` / `reason_required` 拒绝，不抛 TypeError；
 * - 发起检视的对象派工与待复检 Finding 须属本任务（不把别的任务的派工当对象、不静默丢掉跨任务的 Finding）；
 * - fail 边补附 `not_proposed` 记 info 并带原因码（design §5「可观测性」），日志不含 Finding 正文。
 *
 * 整批交回的目标成员是否在本 Room 由 Core 能力推荐入口判（插件读不到 Room 成员表），这里只校验形状。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { CapabilityDispatchView } from '@qiaozhi/orkest-contracts'

import { decideAcceptance } from '../src/acceptance.ts'
import type { AcceptanceCore } from '../src/acceptance.ts'
import { createClaim } from '../src/claims.ts'
import { amendAfterReview, sendFindings } from '../src/findings-send.ts'
import type { FindingsSendCore } from '../src/findings-send.ts'
import { dismissFinding, markFindingResolved, recordMemberFindings, reopenFinding } from '../src/findings.ts'
import { addUserNote } from '../src/links.ts'
import { isRejection } from '../src/runtime.ts'
import type { ClaimRecord, FindingRecord } from '../src/schema.ts'
import { attachDispatchEvidence, designVerification, startReview } from '../src/user-actions.ts'
import { memoryRuntime } from './support/runtime.ts'

const view = (id: string, over: Partial<CapabilityDispatchView> = {}): CapabilityDispatchView => ({
  dispatchId: id, taskId: 'tsk_1', roomId: 'rom_1', state: 'settled', origin: 'user', targetParticipantId: `p_${id}`, participantLabel: 'm',
  createdAt: '2026-10-09T08:00:00.000Z', outputRefs: [], ...over,
})
const review = view('dsp_rev', { mode: 'verify', coldStart: true, subjectDispatchId: 'dsp_impl' })

async function setup() {
  const rt = await memoryRuntime()
  const claim = await createClaim(rt, { taskId: 'tsk_1', text: '锁定三次', requestId: 'c1' })
  assert.ok(!isRejection(claim))
  const ctx = (taskId: string) => ({ taskId, dispatch: review, executionId: `exe_${taskId}`, suggestionId: `hsg_${taskId}` })
  const none = async () => ({ kind: 'none' as const, reason: 'no_artifact' as const })
  const mine = (await recordMemberFindings(rt, none, ctx('tsk_1'), [{ severity: 'major', body: '并发' }])).recorded[0] as FindingRecord
  const other = (await recordMemberFindings(rt, none, ctx('tsk_2'), [{ severity: 'major', body: '别的任务' }])).recorded[0] as FindingRecord
  const proposed: unknown[] = []
  const core: FindingsSendCore = {
    dispatchesOf: async taskId => (taskId === 'tsk_1' ? [review, view('dsp_impl', { mode: 'implement' })] : [view('dsp_b', { taskId: 'tsk_2', roomId: 'rom_2' })]),
    dispatchView: async () => undefined,
    proposeForCapability: async input => { proposed.push(input); return { dispatch_id: 'dsp_rec' } },
    amendProposed: async () => ({ ok: false, code: 'not_proposed', message: '已处理' }),
  }
  return { rt, claim: claim as ClaimRecord, mine, other, core, proposed }
}

const code = (r: unknown): string | undefined => (isRejection(r) ? r.code : undefined)

test('Finding 用户操作：缺 reason / 缺 id / note 类型不对 → 拒绝，不抛 TypeError', async () => {
  const { rt, mine } = await setup()
  assert.equal(code(await dismissFinding(rt, { findingId: mine.id, requestId: 'u1' } as never)), 'reason_required')
  assert.equal(code(await dismissFinding(rt, { findingId: mine.id, requestId: 'u1', reason: 42 } as never)), 'reason_required')
  assert.equal(code(await dismissFinding(rt, { requestId: 'u1', reason: '不改' } as never)), 'invalid_input')
  assert.equal(code(await markFindingResolved(rt, { findingId: mine.id, requestId: 'u2', note: { x: 1 } } as never)), 'invalid_input')
  assert.equal(code(await reopenFinding(rt, { findingId: mine.id } as never)), 'invalid_input')
  assert.equal(rt.store.list('finding_events').length, 0)
})

test('发起检视：对象派工 / 待复检 Finding 不属本任务 → 拒绝；入参形状不对 → invalid_input；都不出推荐卡', async () => {
  const { rt, claim, mine, other, core, proposed } = await setup()
  const base = { taskId: 'tsk_1', claimIds: [claim.id], requestId: 'q1' }
  assert.equal(code(await startReview(rt, core, { ...base, subjectDispatchId: 'dsp_b' })), 'dispatch_not_in_task')
  assert.equal(code(await startReview(rt, core, { ...base, findingIds: [mine.id, other.id] })), 'finding_not_in_task')
  assert.equal(code(await startReview(rt, core, { ...base, claimIds: undefined } as never)), 'invalid_input')
  assert.equal(code(await startReview(rt, core, { ...base, findingIds: 'fnd_x' } as never)), 'invalid_input')
  assert.equal(code(await startReview(rt, core, { ...base, comboRef: 7 } as never)), 'invalid_input')
  assert.equal(code(await designVerification(rt, core, { taskId: 'tsk_1', requestId: 'q2' } as never)), 'invalid_input')
  assert.deepEqual(proposed, [])
  await rt.store.put('finding_events', { id: 'fev_000000000000000000000001', finding_id: mine.id, type: 'sent', by: 'dispatch:dsp_fix', idempotency_key: 'sent:x', at: rt.now() })
  const ok = await startReview(rt, core, { ...base, subjectDispatchId: 'dsp_impl', findingIds: [mine.id] })
  assert.ok(!isRejection(ok))
  assert.equal(proposed.length, 1)
})

test('整批交回：findingIds / 目标形状不对 → invalid_input，不出推荐卡', async () => {
  const { rt, mine, core, proposed } = await setup()
  assert.equal(code(await sendFindings(rt, core, { taskId: 'tsk_1', requestId: 'q1' } as never)), 'invalid_input')
  assert.equal(code(await sendFindings(rt, core, { taskId: 'tsk_1', requestId: 'q1', findingIds: [mine.id], targetParticipantId: { id: 'p' } } as never)), 'invalid_input')
  assert.equal(code(await sendFindings(rt, core, { taskId: 'tsk_1', requestId: 'q1', findingIds: [mine.id], instruction: 1 } as never)), 'invalid_input')
  assert.deepEqual(proposed, [])
})

test('fail 边补附 not_proposed：记 info 并带原因码，不含 Finding 正文', async () => {
  const { rt, mine, core } = await setup()
  const infos: string[] = []
  const logged = { ...rt, log: { info: (m: string) => { infos.push(m) }, warn: rt.log.warn } }
  assert.equal(await amendAfterReview(logged, core, { taskId: 'tsk_1', reviewDispatchId: 'dsp_rev', findingIds: [mine.id] }), 'not_proposed')
  const rec = view('dsp_fix', { state: 'proposed', parentDispatchId: 'dsp_rev', mode: 'implement' })
  assert.equal(await amendAfterReview(logged, { ...core, dispatchesOf: async () => [review, rec] }, { taskId: 'tsk_1', reviewDispatchId: 'dsp_rev', findingIds: [mine.id] }), 'not_proposed')
  assert.equal(infos.length, 2)
  assert.match(infos[0] ?? '', /not_proposed（no_proposed_implement）.*dsp_rev/u)
  assert.match(infos[1] ?? '', /not_proposed（not_proposed）/u)
  assert.ok(infos.every(m => !m.includes('并发')), '日志不含 Finding 正文')
})

test('F016-CODE-062：附注、验收决定、附检视（含自述路径的立场）缺字段或类型不对 → invalid_input，不抛 TypeError、不落记录', async () => {
  const { rt, claim } = await setup()
  assert.equal(code(await addUserNote(rt, { claimId: claim.id, requestId: 'n1' } as never)), 'invalid_input', '缺 text')
  assert.equal(code(await addUserNote(rt, { claimId: claim.id, requestId: 'n1', text: 7 } as never)), 'invalid_input')
  assert.equal(code(await addUserNote(rt, { text: '线下手测过', requestId: 'n1' } as never)), 'invalid_input', '缺 claimId')
  assert.equal(code(await addUserNote(rt, { claimId: claim.id, text: '线下手测过' } as never)), 'invalid_input', '缺 requestId')
  const acc: AcceptanceCore = { dispatchesOf: async () => [review], reportAcceptance: async () => ({}), artifactDispatchOf: async () => undefined }
  const decide = (input: unknown) => decideAcceptance(rt, acc, input as never)
  assert.equal(code(await decide({ taskId: 'tsk_1', verdict: 'rejected', requestId: 'a1', confirmNonVerified: false })), 'invalid_input', '缺 note')
  assert.equal(code(await decide({ taskId: 'tsk_1', verdict: 'maybe', note: 'x', requestId: 'a2', confirmNonVerified: true })), 'invalid_input', 'verdict 不在取值内')
  assert.equal(code(await decide({ taskId: 'tsk_1', note: 'x', requestId: 'a3', confirmNonVerified: true })), 'invalid_input', '缺 verdict')
  assert.equal(code(await decide({ taskId: 'tsk_1', verdict: 'accepted', note: 'x', requestId: 'a4', confirmNonVerified: 'yes' })), 'invalid_input')
  assert.equal(code(await decide({ verdict: 'accepted', note: 'x', requestId: 'a5', confirmNonVerified: true })), 'invalid_input', '缺 taskId')
  const att = { dispatchesOf: async () => [review, view('dsp_impl', { mode: 'implement' })] }
  const attach = (input: unknown) => attachDispatchEvidence(rt, att, input as never)
  const base = { taskId: 'tsk_1', claimId: claim.id, dispatchId: 'dsp_impl', requestId: 'd1' }
  assert.equal(code(await attach(base)), 'invalid_input', '自述路径缺 stance')
  assert.equal(code(await attach({ ...base, stance: 'maybe' })), 'invalid_input')
  assert.equal(code(await attach({ ...base, dispatchId: undefined, stance: 'supports' })), 'invalid_input')
  assert.equal(code(await attach({ ...base, requestId: 3, stance: 'supports' })), 'invalid_input')
  assert.deepEqual([rt.store.list('evidence_links').length, rt.store.list('acceptances').length], [0, 0])
})
