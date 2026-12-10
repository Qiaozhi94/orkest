/**
 * F016 T022（`FR-004`, `AC-004`；design §3 `acceptances`、§4「验收结论上报」、§5「采纳判定接入」）——验收结论。
 *
 * - 有未达 ✓ 的主张时「验收通过」须二次确认（列出这些主张）并附一句说明；「验收不通过」须附说明。
 * - 每次结论一条不可变记录：冻结当时每条主张的 revision、派生状态与当前 revision 下的证据链接；之后状态变化不改写它。
 * - 覆盖派工只在「验收通过」时计算：冻结主张里 `supports` 的可支撑检视所指派工 + `artifact:` revision 回执所指派工；
 *   只保留进采纳判定的行为（不含 execute / discuss；无 mode 的历史派工不判）。实现方自述与执行核对不覆盖。
 * - 经 Core（`orkestCapabilityApi.reportAcceptance`）上报，`sourceAcceptanceId` = 记录 id；先落本地记录后上报，上报失败由
 *   启动对账重报（Core 按 id 幂等）。插件从不写 Dispatch。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { CapabilityDispatchView } from '@qiaozhi/orkest-contracts'

import { currentAcceptanceOf, decideAcceptance, reconcileAcceptanceReports } from '../src/acceptance.ts'
import type { AcceptanceCore } from '../src/acceptance.ts'
import { createClaim } from '../src/claims.ts'
import { attachEvidence } from '../src/links.ts'
import { isRejection } from '../src/runtime.ts'
import type { ClaimRecord } from '../src/schema.ts'
import { memoryRuntime } from './support/runtime.ts'

const AT = '2026-10-09T08:00:05.000Z'
const view = (id: string, over: Partial<CapabilityDispatchView>): CapabilityDispatchView => ({
  dispatchId: id, taskId: 'tsk_1', roomId: 'rom_1', state: 'settled', origin: 'capability_recommended', targetParticipantId: 'p', participantLabel: 'm',
  createdAt: AT, settledAt: AT, outputRefs: [], ...over,
})
const independent = { verdict: 'independent' as const, newSession: true, newParticipant: true, sameCombo: false, expanded: false, subjectDispatchId: 'dsp_impl' }

function fakeCore(over: Partial<AcceptanceCore> = {}) {
  const reports: unknown[] = []
  const views = [
    view('dsp_rev', { mode: 'verify', coldStart: true, independence: independent }),
    view('dsp_impl', { mode: 'implement', coldStart: false }),
    view('dsp_disc', { mode: 'discuss' }),
    view('dsp_exe', { mode: 'execute', coldStart: true }),
  ]
  const core: AcceptanceCore = {
    dispatchesOf: async () => views,
    reportAcceptance: async input => { reports.push(input); return { id: 'acr_x' } },
    artifactDispatchOf: async ref => (ref === 'artifact:art_a@1' ? 'dsp_impl' : ref === 'artifact:art_d@1' ? 'dsp_disc' : undefined),
    ...over,
  }
  return { core, reports }
}

async function threeClaims() {
  const rt = await memoryRuntime()
  const mk = async (n: string) => { const c = await createClaim(rt, { taskId: 'tsk_1', text: n, requestId: n }); assert.ok(!isRejection(c)); return c as ClaimRecord }
  const [a, b, c] = [await mk('A'), await mk('B'), await mk('C')]
  // A：独立检视通过 + 实现产出的 revision 回执 + 讨论派工的回执（讨论不进采纳判定）；B：只有实现方自述；C：没有证据。
  await attachEvidence(rt, { claimId: a.id, stance: 'supports', ref: 'dispatch:dsp_rev', origin: 'claim_result', fromDispatchId: 'dsp_rev', selfReport: false, key: ['1'] })
  await attachEvidence(rt, { claimId: a.id, stance: 'supports', ref: 'artifact:art_a@1', origin: 'user', selfReport: false, key: ['2'] })
  await attachEvidence(rt, { claimId: a.id, stance: 'supports', ref: 'artifact:art_d@1', origin: 'user', selfReport: false, key: ['3'] })
  await attachEvidence(rt, { claimId: a.id, stance: 'supports', ref: 'check:exe_1', origin: 'execute_check', selfReport: false, key: ['4'] })
  await rt.store.put('command_checks', { execution_id: 'exe_1', dispatch_id: 'dsp_exe', executor_id: 'claude-code', plan: [], items: [], extra_calls: [], verdict: 'pass', divergent: false, checked_at: AT })
  await attachEvidence(rt, { claimId: b.id, stance: 'supports', ref: 'dispatch:dsp_impl', origin: 'claim_result', fromDispatchId: 'dsp_impl', selfReport: true, key: ['5'] })
  return { rt, a, b, c }
}

test('有未达 ✓ 的主张：验收通过须二次确认（列出它们）与一句说明；确认后冻结并上报，覆盖只含可支撑检视与回执所指派工', async () => {
  const { rt, a, b, c } = await threeClaims()
  const { core, reports } = fakeCore()
  const first = await decideAcceptance(rt, core, { taskId: 'tsk_1', verdict: 'accepted', note: '', requestId: 'q1', confirmNonVerified: false })
  assert.ok(isRejection(first) && first.code === 'needs_confirmation')
  assert.deepEqual((first as unknown as { claims: readonly string[] }).claims, [b.id, c.id])
  const noNote = await decideAcceptance(rt, core, { taskId: 'tsk_1', verdict: 'accepted', note: ' ', requestId: 'q1', confirmNonVerified: true })
  assert.ok(isRejection(noNote) && noNote.code === 'note_required')
  assert.equal(reports.length, 0)
  const rec = await decideAcceptance(rt, core, { taskId: 'tsk_1', verdict: 'accepted', note: 'B、C 线下确认过', requestId: 'q1', confirmNonVerified: true })
  assert.ok(!isRejection(rec))
  assert.deepEqual(rec.claims.map(x => [x.claim_id, x.rev, x.status]), [[a.id, 1, 'verified'], [b.id, 1, 'pending'], [c.id, 1, 'unsupported']])
  assert.equal(rec.claims[0]?.evidence_link_ids.length, 4)
  assert.equal(rec.confirmed_non_verified, true)
  assert.deepEqual([...rec.covered_dispatch_ids].sort(), ['dsp_impl', 'dsp_rev'], '自述、执行核对、讨论派工都不覆盖')
  assert.deepEqual(reports, [{ taskId: 'tsk_1', verdict: 'accepted', coveredDispatchIds: rec.covered_dispatch_ids, sourceAcceptanceId: rec.id, decidedAt: rec.decided_at, note: 'B、C 线下确认过' }])
  const again = await decideAcceptance(rt, core, { taskId: 'tsk_1', verdict: 'accepted', note: 'x', requestId: 'q1', confirmNonVerified: true })
  assert.ok(!isRejection(again) && again.id === rec.id && again.note === 'B、C 线下确认过', '同一请求 id 返回已有记录')
})

test('F016-CODE-069：Core 拒绝 artifactDispatchOf（读不到回执）→ 返回该拒绝、不落验收记录、不上报（不冻结一份少了覆盖的结论）', async () => {
  const { rt } = await threeClaims()
  const { core, reports } = fakeCore({ artifactDispatchOf: async () => ({ ok: false, code: 'not_ready', message: '核心服务未就绪' }) })
  const r = await decideAcceptance(rt, core, { taskId: 'tsk_1', verdict: 'accepted', note: '线下确认过', requestId: 'q1', confirmNonVerified: true })
  assert.ok(isRejection(r) && r.code === 'not_ready')
  assert.deepEqual([rt.store.list('acceptances').length, reports.length], [0, 0])
})

test('冻结：之后证据变化不改写记录；最新一条为当前结论；验收不通过须说明、不覆盖任何派工', async () => {
  const { rt, c } = await threeClaims()
  const { core, reports } = fakeCore()
  const acc = await decideAcceptance(rt, core, { taskId: 'tsk_1', verdict: 'accepted', note: 'ok', requestId: 'q1', confirmNonVerified: true })
  assert.ok(!isRejection(acc))
  await attachEvidence(rt, { claimId: c.id, stance: 'supports', ref: 'dispatch:dsp_rev', origin: 'claim_result', selfReport: false, key: ['later'] })
  assert.deepEqual(rt.store.get('acceptances', acc.id), acc, '记录不变')
  assert.ok(isRejection(await decideAcceptance(rt, core, { taskId: 'tsk_1', verdict: 'rejected', note: '', requestId: 'q2', confirmNonVerified: false })))
  rt.tick()
  const rej = await decideAcceptance(rt, core, { taskId: 'tsk_1', verdict: 'rejected', note: '性能不达标', requestId: 'q2', confirmNonVerified: false })
  assert.ok(!isRejection(rej))
  assert.deepEqual(rej.covered_dispatch_ids, [])
  assert.equal(currentAcceptanceOf(rt, 'tsk_1')?.id, rej.id)
  assert.equal((reports.at(-1) as { verdict: string }).verdict, 'rejected')
})

test('F016-CODE-002：别的派工在 refs 里引用 dispatch:<检视> 不让该检视进覆盖', async () => {
  const rt = await memoryRuntime()
  const a = await createClaim(rt, { taskId: 'tsk_1', text: 'A', requestId: 'a' })
  assert.ok(!isRejection(a))
  await attachEvidence(rt, { claimId: a.id, stance: 'supports', ref: 'dispatch:dsp_rev', origin: 'claim_result', fromDispatchId: 'dsp_rw', selfReport: false, key: ['rw', '0', 'dispatch:dsp_rev'] })
  const { core } = fakeCore()
  const rec = await decideAcceptance(rt, core, { taskId: 'tsk_1', verdict: 'accepted', note: '线下确认', requestId: 'q1', confirmNonVerified: true })
  assert.ok(!isRejection(rec))
  assert.deepEqual(rec.claims.map(c => c.status), ['pending'])
  assert.deepEqual(rec.covered_dispatch_ids, [])
})

test('Core 上报失败：本地记录照落、返回上报失败；启动对账重报（不重复建记录）', async () => {
  const { rt } = await threeClaims()
  let down = true
  const { core, reports } = fakeCore({ reportAcceptance: async input => (down ? { ok: false, code: 'not_ready', message: '未就绪' } : (reports.push(input), { id: 'acr' })) })
  const r = await decideAcceptance(rt, core, { taskId: 'tsk_1', verdict: 'accepted', note: 'ok', requestId: 'q1', confirmNonVerified: true })
  assert.ok(isRejection(r) && r.code === 'report_failed')
  assert.equal(rt.store.list('acceptances').length, 1)
  down = false
  await reconcileAcceptanceReports(rt, core)
  assert.equal(reports.length, 1)
  assert.equal((reports[0] as { sourceAcceptanceId: string }).sourceAcceptanceId, rt.store.list('acceptances')[0]?.id)
})

test('F016-CODE-028：上报失败后用同一请求重试——不重建记录，但再报一次 Core', async () => {
  const { rt } = await threeClaims()
  let down = true
  const { core, reports } = fakeCore({ reportAcceptance: async input => (down ? { ok: false, code: 'not_ready', message: '未就绪' } : (reports.push(input), { id: 'acr' })) })
  const input = { taskId: 'tsk_1', verdict: 'accepted' as const, note: 'ok', requestId: 'q1', confirmNonVerified: true }
  const r = await decideAcceptance(rt, core, input)
  assert.ok(isRejection(r) && r.code === 'report_failed')
  down = false
  const retried = await decideAcceptance(rt, core, input)
  assert.ok(!isRejection(retried))
  assert.equal(rt.store.list('acceptances').length, 1)
  assert.deepEqual(reports.map(x => (x as { sourceAcceptanceId: string }).sourceAcceptanceId), [retried.id])
})
