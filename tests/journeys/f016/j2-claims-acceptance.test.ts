/**
 * F016 T102 [TEST] 旅程 J2 主张与验收（`US-002`, `US-003`, `AC-001`～`AC-004`）：写三条主张 → 实现成员对 B 报「通过」（实现方自述）→
 * 「发起检视」，检视成员按 `<id>@<rev>` 回报 A 通过 → 三张卡 1 / 1 / 1、符号与结论行 → 成员提议改弱 A：批准前按 r1、批准后 A 降为
 * ◐「基线已变」→ 再检视 A@r2 → 「验收通过」须二次确认 → 记录冻结、支撑当前基线的检视派工 `adopted` → 之后「验收不通过」不回落。
 * 另一条（F016-CODE-001）：主张带 `artifact:` revision 回执证据，经真实 Core 入口 `artifactDispatchOf` 查回执所指的实现派工并覆盖。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { executionIdOf } from '@qiaozhi/orkest-core-domain'

import { answerAndSettle, CODEX, openTaskRoom, reload, sendAndDeliver } from '../f004/helpers.ts'
import { CLAUDE_REF } from '../f005/helpers.ts'
import { createEvidenceJourney } from './harness.ts'
import type { EvidenceJourney } from './harness.ts'

const ok = <T>(v: T): Exclude<T, { ok: false }> => {
  assert.ok(!(typeof v === 'object' && v !== null && (v as { ok?: unknown }).ok === false), JSON.stringify(v))
  return v as Exclude<T, { ok: false }>
}

async function handoffAndSettle(j: EvidenceJourney, dispatchId: string, args: Record<string, unknown>, answer: string): Promise<void> {
  const v = await j.h.executor.callHostTool({ executionId: executionIdOf(dispatchId), toolName: 'handoff', callSeq: 1, args, via: 'callback' })
  assert.equal(v.ok, true, v.text)
  await answerAndSettle(j.h, dispatchId, answer)
  await j.settle()
}

test('J2：三条主张 → 1 / 1 / 1 → 基线改弱降级 → 验收通过二次确认、冻结、检视派工 adopted、不回落', async () => {
  const j = await createEvidenceJourney()
  try {
    const { task, room } = await openTaskRoom(j.h, '登录锁定')
    const mk = async (text: string, id: string) => ok(await j.evidence.createClaim({ taskId: task.task_id, text, requestId: id }))
    const A = await mk('登录失败三次锁定账号', 'a')
    const B = await mk('锁定十五分钟后自动解锁', 'b')
    const C = await mk('锁定时通知用户', 'c')
    // 实现成员：对 B 报「通过」——实现行为派工的报告记为自述。
    const impl = await sendAndDeliver(j.h, { roomId: room.room_id, clientMessageId: 'impl', body: '@codex 实现锁定', mentions: [CODEX], mode: 'implement' })
    await handoffAndSettle(j, impl.dispatch_id, { action: 'next_member', combo_ref: CLAUDE_REF, mode: 'verify', instruction: '请检视', reason: '做完了', evidence: { claim_results: [{ claim_id: B.id, rev: 1, result: 'pass' }] } }, '已实现。')
    // 「发起检视」A：推荐卡 → 确认 → 检视成员按 <id>@<rev> 回报通过。
    const rec = ok(await j.evidence.startReview({ taskId: task.task_id, claimIds: [A.id], subjectDispatchId: impl.dispatch_id, comboRef: CLAUDE_REF, requestId: 'rv' }))
    const proposed = reload(j.h, rec.dispatch_id)
    assert.match(proposed.instruction, new RegExp(`${A.id}@1 登录失败三次锁定账号`, 'u'))
    ok(await j.h.raw.coordinator.confirm(rec.dispatch_id, { idempotencyKey: 'confirm-rv' }))
    await j.h.elapseStartWindow()
    await handoffAndSettle(j, rec.dispatch_id, { action: 'done', reason: '通过', evidence: { claim_results: [{ claim_id: A.id, rev: 1, result: 'pass', argument: '三次失败后状态位写入' }] } }, '通过。')
    let view = ok(await j.evidence.view({ taskId: task.task_id }))
    assert.deepEqual(view.cards, { verified: 1, pending: 1, attention: 1, notApplicable: 0 })
    const byId = (id: string) => view.claims.find(c => c.id === id)!
    assert.deepEqual([byId(A.id).symbol, byId(B.id).symbol, byId(C.id).symbol], ['✓', '◐', '⚠'])
    assert.deepEqual([byId(A.id).conclusion, byId(B.id).conclusion, byId(C.id).conclusion], ['独立检视通过', '待独立验证', '没有证据——这条主张目前只是一句话'])
    // 成员提议改弱 A：批准前仍 ✓，批准后 A 降为 ◐「基线已变」。
    const talk = await sendAndDeliver(j.h, { roomId: room.room_id, clientMessageId: 'talk', body: '@codex 聊聊', mentions: [CODEX], mode: 'discuss' })
    await handoffAndSettle(j, talk.dispatch_id, { action: 'done', reason: '聊完', evidence: { claim_proposals: [{ kind: 'modify', claim_id: A.id, text: '登录失败十次锁定账号', reason: '三次太严' }] } }, '建议放宽。')
    view = ok(await j.evidence.view({ taskId: task.task_id }))
    const card = byId(A.id).proposal
    assert.deepEqual([byId(A.id).symbol, card?.mayWeaken, card?.after], ['✓', true, '登录失败十次锁定账号'])
    ok(await j.evidence.approveProposal({ proposalId: card!.id, requestId: 'approve' }))
    view = ok(await j.evidence.view({ taskId: task.task_id }))
    assert.deepEqual([byId(A.id).symbol, byId(A.id).rev, byId(A.id).conclusion], ['◐', 2, '基线已变：下面的证据验的是 r1，r2 的证据尚未产生'])
    // 基线 r2 的证据要重新产生：再「发起检视」A@r2（覆盖只认支撑当前基线的检视，Q-002）。
    const rec2 = ok(await j.evidence.startReview({ taskId: task.task_id, claimIds: [A.id], subjectDispatchId: impl.dispatch_id, comboRef: CLAUDE_REF, requestId: 'rv2' }))
    assert.match(reload(j.h, rec2.dispatch_id).instruction, new RegExp(`${A.id}@2 登录失败十次锁定账号`, 'u'))
    ok(await j.h.raw.coordinator.confirm(rec2.dispatch_id, { idempotencyKey: 'confirm-rv2' }))
    await j.h.elapseStartWindow()
    await handoffAndSettle(j, rec2.dispatch_id, { action: 'done', reason: '通过', evidence: { claim_results: [{ claim_id: A.id, rev: 2, result: 'pass' }] } }, '通过。')
    view = ok(await j.evidence.view({ taskId: task.task_id }))
    assert.equal(byId(A.id).symbol, '✓')
    // 「验收通过」：有未达 ✓ 的主张 → 须二次确认；确认后冻结、上报、支撑当前基线的检视派工 adopted。
    const first = await j.evidence.decideAcceptance({ taskId: task.task_id, verdict: 'accepted', note: '', requestId: 'acc', confirmNonVerified: false })
    assert.ok('code' in first && first.code === 'needs_confirmation')
    const acc = ok(await j.evidence.decideAcceptance({ taskId: task.task_id, verdict: 'accepted', note: '先按此验收', requestId: 'acc', confirmNonVerified: true }))
    assert.deepEqual(acc.claims.map(c => [c.claim_id, c.rev, c.status]), [[A.id, 2, 'verified'], [B.id, 1, 'pending'], [C.id, 1, 'unsupported']])
    assert.deepEqual(acc.covered_dispatch_ids, [rec2.dispatch_id], '只覆盖支撑当前基线的检视；r1 的检视与实现方自述不覆盖')
    await j.settle()
    assert.equal(reload(j.h, rec2.dispatch_id).adoption, 'adopted', '验收覆盖的检视派工判 adopted')
    // Room 时间线的验收结论事件行由 Core 从验收结论上报派生（RoomView.acceptanceReports）。
    assert.deepEqual(j.h.raw.dispatch.capability.acceptanceReportsOf(room.room_id).map(r => r.verdict), ['accepted'])
    // 之后「验收不通过」：覆盖粘滞，不回落。
    j.rt.tick() // 插件运行时的时钟不自走：两次决定不同刻
    ok(await j.evidence.decideAcceptance({ taskId: task.task_id, verdict: 'rejected', note: '性能不达标', requestId: 'rej', confirmNonVerified: false }))
    await j.settle()
    assert.equal(reload(j.h, rec2.dispatch_id).adoption, 'adopted')
    assert.equal(ok(await j.evidence.view({ taskId: task.task_id })).acceptance?.verdict, 'rejected', '最新一条为当前结论')
  } finally { await j.close() }
})

test('J2（F016-CODE-001）：主张带 artifact: 回执证据 → 经真实 Core 入口查回执所指派工，验收通过冻结并覆盖实现派工', async () => {
  const j = await createEvidenceJourney()
  try {
    const { task, room } = await openTaskRoom(j.h, '登录锁定')
    const A = ok(await j.evidence.createClaim({ taskId: task.task_id, text: '登录失败三次锁定账号', requestId: 'a' }))
    const impl = await sendAndDeliver(j.h, { roomId: room.room_id, clientMessageId: 'impl', body: '@codex 实现锁定', mentions: [CODEX], mode: 'implement' })
    await answerAndSettle(j.h, impl.dispatch_id, '已实现。')
    // 实现派工的产出回执（F015 OutputRef；Artifact 插件受理 handoff.outputs 的链路由 F015 旅程锁住）。
    const REF = 'artifact:art_lock@1'
    await j.h.raw.store.put('outputs', { id: 'out_lock', task_id: task.task_id, dispatch_id: impl.dispatch_id, kind: 'artifact', target_ref: REF, title: 'lock.ts', owner_capability: 'artifact', created_at: '2026-10-09T08:00:00.000Z', source_path: 'src/lock.ts' })
    const rec = ok(await j.evidence.startReview({ taskId: task.task_id, claimIds: [A.id], subjectDispatchId: impl.dispatch_id, comboRef: CLAUDE_REF, requestId: 'rv' }))
    ok(await j.h.raw.coordinator.confirm(rec.dispatch_id, { idempotencyKey: 'confirm-rv' }))
    await j.h.elapseStartWindow()
    await handoffAndSettle(j, rec.dispatch_id, { action: 'done', reason: '通过', evidence: { claim_results: [{ claim_id: A.id, rev: 1, result: 'pass', refs: [REF] }] } }, '通过。')
    assert.ok(j.rt.store.list('evidence_links').some(l => l.claim_id === A.id && l.ref === REF && l.stance === 'supports'), '回执引用挂为 supports 证据')
    const acc = ok(await j.evidence.decideAcceptance({ taskId: task.task_id, verdict: 'accepted', note: '', requestId: 'acc', confirmNonVerified: false }))
    assert.deepEqual(acc.covered_dispatch_ids, [impl.dispatch_id, rec.dispatch_id].sort(), '回执所指的实现派工与可支撑检视都覆盖')
    await j.settle()
    assert.equal(reload(j.h, impl.dispatch_id).adoption, 'adopted', '回执所指的实现派工判 adopted')
  } finally { await j.close() }
})
