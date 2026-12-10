/**
 * F016 T029（`UX-001`～`UX-005`, `UX-007`, `AC-002`, `AC-003`, `AC-009`, `AC-016`；design §6）——验收视图的服务端投影。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { CapabilityDispatchView } from '@qiaozhi/orkest-contracts'

import { createClaim, markNotApplicable, modifyClaim, recordProposal } from '../src/claims.ts'
import { recordMemberFindings } from '../src/findings.ts'
import { addArgument, attachEvidence } from '../src/links.ts'
import { isRejection } from '../src/runtime.ts'
import type { ClaimRecord } from '../src/schema.ts'
import { REVIEW_ISOLATION_NOTE, acceptanceViewOf } from '../src/view.ts'
import { memoryRuntime } from './support/runtime.ts'

const independent = { verdict: 'independent' as const, newSession: true, newParticipant: true, sameCombo: false, expanded: false, subjectDispatchId: 'dsp_impl' }
const view = (id: string, over: Partial<CapabilityDispatchView>): CapabilityDispatchView => ({
  dispatchId: id, taskId: 'tsk_1', roomId: 'rom', state: 'settled', origin: 'user', targetParticipantId: `p_${id}`, participantLabel: `成员-${id}`,
  createdAt: '2026-10-09T08:00:00.000Z', settledAt: '2026-10-09T08:00:05.000Z', outputRefs: [], ...over,
})
const VIEWS = [view('dsp_rev', { mode: 'verify', coldStart: true, independence: independent }), view('dsp_impl', { mode: 'implement' })]

async function fixture() {
  const rt = await memoryRuntime()
  const mk = async (text: string, id: string) => { const c = await createClaim(rt, { taskId: 'tsk_1', text, requestId: id }); assert.ok(!isRejection(c)); rt.tick(); return c as ClaimRecord }
  const verified = await mk('V', 'v')
  const pending = await mk('P', 'p')
  const none = await mk('N', 'n')
  const changed = await mk('C', 'c')
  const na = await mk('X', 'x')
  // 生产形状：成员回报的 `dispatch:<id>` 链接 from_dispatch_id 即该派工。
  const link = (claimId: string, ref: string, key: string, over: Record<string, unknown> = {}) => attachEvidence(rt, {
    claimId, stance: 'supports', ref, origin: 'claim_result', selfReport: false, key: [key], ...(ref.startsWith('dispatch:') ? { fromDispatchId: ref.slice('dispatch:'.length) } : {}), ...over,
  })
  await link(verified.id, 'dispatch:dsp_rev', 'v1')
  await link(verified.id, 'artifact:art_a@1', 'v2')
  await addArgument(rt, { claimId: verified.id, text: '锁定逻辑在 auth.ts 第 40 行', author: 'user', key: ['a1'] })
  await link(pending.id, 'dispatch:dsp_impl', 'p1', { selfReport: true })
  await addArgument(rt, { claimId: pending.id, text: '只有一条证据时不显示', author: 'user', key: ['a2'] })
  await link(changed.id, 'dispatch:dsp_rev', 'c1')
  rt.tick()
  await modifyClaim(rt, { claimId: changed.id, text: 'C2', requestId: 'c-mod' })
  await markNotApplicable(rt, { claimId: na.id, reason: '本期不做', requestId: 'x-na' })
  return { rt, verified, pending, none, changed, na }
}

test('三卡与另有不适用；排序：需要你处理 → 基线已变 → 待验证 → 已独立验证；✓ 收起；符号只三种', async () => {
  const { rt, verified, pending, none, changed, na } = await fixture()
  const v = acceptanceViewOf(rt, 'tsk_1', VIEWS)
  assert.deepEqual(v.cards, { verified: 1, pending: 2, attention: 1, notApplicable: 1 })
  assert.deepEqual(v.claims.map(c => c.id), [none.id, changed.id, pending.id, verified.id, na.id])
  assert.deepEqual(v.claims.map(c => c.symbol), ['⚠', '◐', '◐', '✓', undefined])
  assert.deepEqual(v.claims.map(c => c.collapsed), [false, false, false, true, false])
  assert.deepEqual(v.claims[0]?.actions, ['start_review', 'attach', 'propose_na'])
  assert.equal(v.claims[1]?.conclusion, '基线已变：下面的证据验的是 r1，r2 的证据尚未产生')
  assert.equal(v.claims[1]?.evidence.length, 1, '基线已变：展开看到的是旧 revision 的证据')
})

test('证据行：检视不复述独立性档位、带「这次给了它什么」所需的派工 id 与隔离注记；自述单列；论证只在多条证据时显示', async () => {
  const { rt, verified, pending } = await fixture()
  const v = acceptanceViewOf(rt, 'tsk_1', VIEWS)
  const ver = v.claims.find(c => c.id === verified.id)!
  assert.deepEqual(ver.evidence[0], { kind: 'review', dispatchId: 'dsp_rev', member: '成员-dsp_rev', result: '通过', note: REVIEW_ISOLATION_NOTE })
  assert.deepEqual(ver.arguments, ['锁定逻辑在 auth.ts 第 40 行'])
  const pen = v.claims.find(c => c.id === pending.id)!
  assert.equal(pen.evidence[0]?.kind, 'self_report')
  assert.deepEqual(pen.arguments, [], '单一直接证据时省略论证（UX-003）')
  assert.doesNotMatch(JSON.stringify(v), /independent|correlated|degraded|成立|降级/u, '视图里没有档位字样')
})

test('F016-CODE-002：别的派工在 refs 里引用 dispatch:<检视> 只是上下文，不渲染成该检视的结论行', async () => {
  const { rt, none } = await fixture()
  // 返工成员回报 none 通过，并在 refs 里引用了检视 dsp_rev。
  await attachEvidence(rt, { claimId: none.id, stance: 'supports', ref: 'dispatch:dsp_rw', origin: 'claim_result', fromDispatchId: 'dsp_rw', selfReport: true, key: ['rw', '0'] })
  await attachEvidence(rt, { claimId: none.id, stance: 'supports', ref: 'dispatch:dsp_rev', origin: 'claim_result', fromDispatchId: 'dsp_rw', selfReport: true, key: ['rw', '0', 'dispatch:dsp_rev'] })
  const v = acceptanceViewOf(rt, 'tsk_1', [...VIEWS, view('dsp_rw', { mode: 'rework' })])
  const row = v.claims.find(c => c.id === none.id)!
  assert.deepEqual(row.evidence.map(e => e.kind), ['self_report'], '只有返工方自己的自述行')
  assert.deepEqual([row.symbol, row.conclusion], ['◐', '待独立验证'])
})

test('基线变更卡（可能改弱）、Finding 分组与「未随返工发出」、上次查看后的变化', async () => {
  const { rt, pending } = await fixture()
  await recordProposal(rt, { taskId: 'tsk_1', kind: 'modify', claimId: pending.id, text: 'P（放宽）', reason: '做不到', index: 0, fromDispatchId: 'dsp_impl', fromSuggestionId: 'hsg_1' })
  const ctx = { taskId: 'tsk_1', dispatch: VIEWS[0]!, executionId: 'exe_rev', suggestionId: 'hsg_r' }
  await recordMemberFindings(rt, async () => ({ kind: 'none', reason: 'no_artifact' }), ctx, [{ severity: 'blocking', body: '并发' }, { severity: 'minor', body: '命名' }])
  const reworkConfirmed = view('dsp_rw', { parentDispatchId: 'dsp_rev', state: 'submitted', mode: 'implement' })
  const v = acceptanceViewOf(rt, 'tsk_1', [...VIEWS, reworkConfirmed])
  const card = v.claims.find(c => c.id === pending.id)?.proposal
  assert.deepEqual([card?.before, card?.after, card?.mayWeaken], ['P', 'P（放宽）', true])
  assert.deepEqual(v.findings.map(g => [g.label, g.items.map(i => i.body)]), [['需要你处理', ['并发']], ['草稿', ['命名']]])
  assert.equal(v.unsentFindings, 2, '推荐已被确认而 Finding 仍是草稿')
  await rt.store.put('seen_marks', { task_id: 'tsk_1', viewer: 'user', seen_at: '2026-10-09T08:00:00.500Z' })
  const seen = acceptanceViewOf(rt, 'tsk_1', VIEWS).sinceSeen
  assert.deepEqual([seen.baseline > 0, seen.findings], [true, 2])
})

test('待确认的基线变更：主张排进「基线已变」一组且不收起（✓ 的也一样，否则变更卡藏在收起的行里）；符号与结论照旧', async () => {
  const { rt, verified, pending, none, changed, na } = await fixture()
  await recordProposal(rt, { taskId: 'tsk_1', kind: 'modify', claimId: verified.id, text: 'V（放宽）', reason: '做不到', index: 0, fromDispatchId: 'dsp_impl', fromSuggestionId: 'hsg_v' })
  const v = acceptanceViewOf(rt, 'tsk_1', VIEWS)
  assert.deepEqual(v.claims.map(c => c.id), [none.id, verified.id, changed.id, pending.id, na.id], '同组内按主张顺序')
  const row = v.claims.find(c => c.id === verified.id)
  assert.deepEqual([row?.symbol, row?.collapsed, row?.proposal?.after], ['✓', false, 'V（放宽）'])
})

test('证据行回跳所需（F016-CODE-027，AC-010 / UX-007）：产出行带路径、登记派工与 OutputRef；命令证据带派工与逐条 call_id；Finding 锚点带 OutputRef', async () => {
  const { rt, verified } = await fixture()
  const out = { id: 'out_1', targetRef: 'artifact:art_a@1', title: 'auth.ts', sourcePath: 'src/auth.ts' }
  const views = [VIEWS[0]!, view('dsp_impl', { mode: 'implement', outputRefs: [out] }), view('dsp_exe', { mode: 'execute' })]
  await rt.store.put('command_checks', {
    execution_id: 'exe_1', dispatch_id: 'dsp_exe', executor_id: 'claude-code', plan: [{ command: 'npm test' }, { command: 'npm run e2e' }],
    items: [{ command: 'npm test', result: 'passed', exit_code: 0, call_id: 'call_a' }, { command: 'npm run e2e', result: 'missing' }],
    extra_calls: [], verdict: 'incomplete', divergent: false, checked_at: rt.now(),
  })
  await attachEvidence(rt, { claimId: verified.id, stance: 'supports', ref: 'check:exe_1', origin: 'execute_check', selfReport: false, key: ['k1'] })
  const anchor = { kind: 'hunk' as const, artifact: 'artifact:art_a@1', path: 'src/auth.ts', hunkHash: '0123456789abcdef', lines: { start: 3, end: 4, side: 'new' as const } }
  await recordMemberFindings(rt, async () => anchor, { taskId: 'tsk_1', dispatch: VIEWS[0]!, executionId: 'exe_rev', suggestionId: 'hsg_x' }, [{ severity: 'minor', body: '命名', artifact: 'artifact:art_a@1', path: 'src/auth.ts', lines: { start: 3, end: 4 } }])
  const v = acceptanceViewOf(rt, 'tsk_1', views)
  const rows = v.claims.find(c => c.id === verified.id)?.evidence ?? []
  assert.deepEqual(rows.find(r => r.kind === 'artifact'), { kind: 'artifact', ref: 'artifact:art_a@1', outputRefId: 'out_1', path: 'src/auth.ts', producer: '成员-dsp_impl' })
  const cmd = rows.find(r => r.kind === 'command')
  assert.equal(cmd?.kind === 'command' ? cmd.dispatchId : undefined, 'dsp_exe')
  assert.deepEqual(cmd?.kind === 'command' ? cmd.items.map(i => i.callId) : [], ['call_a', undefined], '没跑的那条没有调用可回跳')
  const finding = v.findings.flatMap(g => g.items).find(f => f.body === '命名')
  assert.equal(finding?.outputRefId, 'out_1')
  // 产出不在本任务的派工产出里（旧记录 / 别处登记）：只给引用，不给打开。
  const bare = acceptanceViewOf(rt, 'tsk_1', VIEWS).claims.find(c => c.id === verified.id)?.evidence.find(r => r.kind === 'artifact')
  assert.deepEqual(bare, { kind: 'artifact', ref: 'artifact:art_a@1' })
})
