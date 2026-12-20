/**
 * F016 T020（`FR-002`, `FR-003`, `AC-002`, `AC-003`；design §4 证据引用词表、§5 主张状态派生与验收含义表）。
 *
 * - 证据引用词表单表派生 build / parse；未知 / 浮动引用解析为 unknown、不抛错。
 * - 证据链接不可变、记所在 revision；实现行为派工的报告标 `self_report`；用户附注的引用指向链接自己。
 * - `deriveClaimStatus`：只看当前 revision 下的证据；检视的验收含义按 §5 五行（independent / correlated / 文件对象冷启动 → 可支撑 ✓；
 *   degraded → 「待独立验证」；无独立性记录 → 「无独立性记录」）；自述与附注不能单独产生 ✓；阻断级未关闭 Finding、最近检视
 *   不通过、执行核对不通过 → ⚠「验证失败」；基线变化后旧证据不支撑；结论行只写验收含义，不出现独立性档位字样；三卡之和。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { CONCLUSION_TEXT, cardsOf, deriveClaimStatus } from '../src/claim-status.ts'
import type { ClaimStatusInput, DispatchFacts } from '../src/claim-status.ts'
import { addArgument, addUserNote, attachEvidence } from '../src/links.ts'
import { buildEvidenceRef, parseEvidenceRef } from '../src/refs.ts'
import { createClaim } from '../src/claims.ts'
import { isRejection } from '../src/runtime.ts'
import type { CommandCheckRecord, EvidenceLinkRecord } from '../src/schema.ts'
import { deriveTask, factsOfView } from '../src/task-derive.ts'
import { acceptanceViewOf } from '../src/view.ts'
import { memoryRuntime } from './support/runtime.ts'

test('证据引用词表：build / parse 往返；未知与浮动引用解析为 unknown、不抛错', () => {
  const cases = [
    { kind: 'artifact', artifactId: 'art_0123456789abcdef0123', rev: 2 },
    { kind: 'dispatch', dispatchId: 'dsp_abc' },
    { kind: 'check', executionId: 'exe_abc' },
    { kind: 'finding', findingId: 'fnd_abc' },
    { kind: 'note', linkId: 'evl_abc' },
  ] as const
  for (const c of cases) assert.deepEqual(parseEvidenceRef(buildEvidenceRef(c)), c)
  assert.equal(buildEvidenceRef(cases[0]), 'artifact:art_0123456789abcdef0123@2')
  assert.deepEqual(parseEvidenceRef('artifact:art_x'), { kind: 'unknown', raw: 'artifact:art_x', reason: 'floating_ref' })
  assert.deepEqual(parseEvidenceRef('artifact:art_x@0'), { kind: 'unknown', raw: 'artifact:art_x@0', reason: 'malformed' })
  assert.deepEqual(parseEvidenceRef('commit:abc'), { kind: 'unknown', raw: 'commit:abc', reason: 'unknown_prefix' })
  assert.deepEqual(parseEvidenceRef(''), { kind: 'unknown', raw: '', reason: 'unknown_prefix' })
})

test('证据链接：记 revision、立场与来源；同一键幂等；不可解析引用与超前 revision 被拒；附注与论证', async () => {
  const rt = await memoryRuntime()
  const claim = await createClaim(rt, { taskId: 'tsk_1', text: 'A', requestId: 'r1' })
  assert.ok(!isRejection(claim))
  const link = await attachEvidence(rt, { claimId: claim.id, rev: 1, stance: 'supports', ref: 'dispatch:dsp_impl', origin: 'claim_result', fromDispatchId: 'dsp_impl', selfReport: true, key: ['hsg_1', '0'] })
  assert.ok(!isRejection(link))
  assert.deepEqual([link.claim_rev, link.stance, link.self_report, link.origin], [1, 'supports', true, 'claim_result'])
  const again = await attachEvidence(rt, { claimId: claim.id, rev: 1, stance: 'refutes', ref: 'dispatch:dsp_impl', origin: 'claim_result', selfReport: true, key: ['hsg_1', '0'] })
  assert.ok(!isRejection(again) && again.id === link.id && again.stance === 'supports', '同一键返回已有链接，不改写')
  const bad = await attachEvidence(rt, { claimId: claim.id, rev: 1, stance: 'supports', ref: 'artifact:art_x', origin: 'user', selfReport: false, key: ['r2'] })
  assert.ok(isRejection(bad) && bad.code === 'unresolvable_ref')
  const ahead = await attachEvidence(rt, { claimId: claim.id, rev: 2, stance: 'supports', ref: 'dispatch:dsp_x', origin: 'user', selfReport: false, key: ['r3'] })
  assert.ok(isRejection(ahead) && ahead.code === 'invalid_rev')
  const note = await addUserNote(rt, { claimId: claim.id, text: '线下已手测', requestId: 'r4' })
  assert.ok(!isRejection(note))
  assert.deepEqual(parseEvidenceRef(note.ref), { kind: 'note', linkId: note.id })
  assert.deepEqual([note.note, note.claim_rev, note.origin], ['线下已手测', 1, 'user'])
  const arg = await addArgument(rt, { claimId: claim.id, text: '因为锁定逻辑在 auth.ts', author: 'dispatch:dsp_impl', key: ['hsg_1', '0'] })
  assert.ok(!isRejection(arg) && arg.claim_rev === 1)
})

// ---------------------------------------------------------------- deriveClaimStatus

const AT = (n: number) => `2026-10-09T08:00:${String(n).padStart(2, '0')}.000Z`
let seq = 0
/** 生产形状：成员回报的 `dispatch:<id>` 链接 from_dispatch_id 即该派工（别的派工在 refs 里的引用另给 from_dispatch_id）。 */
const link = (over: Partial<EvidenceLinkRecord>): EvidenceLinkRecord => {
  const ref = over.ref ?? 'dispatch:dsp_v'
  return {
    id: `evl_${(seq++).toString(16).padStart(24, '0')}`, claim_id: 'clm_000000000000000000000001', claim_rev: 1, stance: 'supports', ref,
    origin: 'claim_result', self_report: false, created_at: AT(1), ...(ref.startsWith('dispatch:') ? { from_dispatch_id: ref.slice('dispatch:'.length) } : {}), ...over,
  }
}
const review = (over: Partial<DispatchFacts> = {}): DispatchFacts => ({ mode: 'verify', coldStart: true, independence: 'independent', settledAt: AT(5), ...over })
const check = (verdict: CommandCheckRecord['verdict'], at = AT(6)): Pick<CommandCheckRecord, 'verdict' | 'checked_at'> => ({ verdict, checked_at: at })

function input(over: Partial<ClaimStatusInput> = {}): ClaimStatusInput {
  return {
    currentRev: 1, currentKind: 'create', state: 'active', links: [], findings: [],
    dispatch: id => (id === 'dsp_v' ? review() : id === 'dsp_impl' ? { mode: 'implement', coldStart: false, settledAt: AT(3) } : undefined),
    check: () => undefined, ...over,
  }
}

test('验收含义五行：independent / correlated / 文件对象冷启动 → ✓；degraded → 待独立验证；无独立性记录 → ◐', () => {
  const pass = [link({})]
  assert.deepEqual(pick(deriveClaimStatus(input({ links: pass }))), ['verified', 'independent_pass'])
  assert.deepEqual(pick(deriveClaimStatus(input({ links: pass, dispatch: () => review({ independence: 'correlated' }) }))), ['verified', 'independent_pass'])
  assert.deepEqual(pick(deriveClaimStatus(input({ links: pass, dispatch: () => review({ independence: undefined }) }))), ['verified', 'independent_pass_files'])
  assert.deepEqual(pick(deriveClaimStatus(input({ links: pass, dispatch: () => review({ independence: 'degraded' }) }))), ['pending', 'awaiting_independent'])
  assert.deepEqual(pick(deriveClaimStatus(input({ links: pass, dispatch: () => ({ settledAt: AT(5) }) }))), ['pending', 'no_independence_record'], '无 mode 的历史派工')
  assert.deepEqual(pick(deriveClaimStatus(input({ links: pass, dispatch: () => review({ coldStart: false, independence: undefined }) }))), ['pending', 'no_independence_record'], '非冷启动')
})

test('自述 / 附注 / 无证据 / 基线已变', () => {
  assert.deepEqual(pick(deriveClaimStatus(input({ links: [link({ ref: 'dispatch:dsp_impl', self_report: true })] }))), ['pending', 'awaiting_independent'], '只有实现方自述')
  assert.deepEqual(pick(deriveClaimStatus(input({ links: [link({ ref: 'note:evl_x', origin: 'user', note: 'n' })] }))), ['pending', 'awaiting_independent'], '只有附注')
  assert.deepEqual(pick(deriveClaimStatus(input())), ['unsupported', 'no_evidence'])
  const moved = deriveClaimStatus(input({ currentRev: 2, currentKind: 'modify', links: [link({ claim_rev: 1 })] }))
  assert.deepEqual(pick(moved), ['pending', 'baseline_changed'], 'r1 的独立检视通过不支撑 r2')
  assert.equal(moved.evidenceRev, 1, '展开看到的是 r1 的证据')
  assert.match(CONCLUSION_TEXT.baseline_changed(1, 2), /验的是 r1，r2 的证据尚未产生/u)
})

test('⚠ 验证失败：最近检视不通过、阻断级未关闭 Finding、执行核对不通过；非阻断未关闭 Finding 让 ✓ 降为 ◐', () => {
  assert.deepEqual(pick(deriveClaimStatus(input({ links: [link({ stance: 'refutes' })] }))), ['failed', 'verification_failed'])
  // 最近一次检视结论为准：先不通过、后通过 → ✓。
  const later = input({ links: [link({ stance: 'refutes', ref: 'dispatch:dsp_old' }), link({})], dispatch: id => (id === 'dsp_old' ? review({ settledAt: AT(2) }) : review()) })
  assert.deepEqual(pick(deriveClaimStatus(later)), ['verified', 'independent_pass'])
  assert.deepEqual(pick(deriveClaimStatus(input({ links: [link({})], findings: [{ severity: 'blocking', open: true }] }))), ['failed', 'verification_failed'])
  assert.deepEqual(pick(deriveClaimStatus(input({ links: [link({})], findings: [{ severity: 'minor', open: true }] }))), ['pending', 'awaiting_independent'])
  assert.deepEqual(pick(deriveClaimStatus(input({ links: [link({})], findings: [{ severity: 'blocking', open: false }] }))), ['verified', 'independent_pass'])
  const exec = (verdict: CommandCheckRecord['verdict']) => input({ links: [link({}), link({ ref: 'check:exe_1', origin: 'execute_check' })], check: () => check(verdict) })
  assert.deepEqual(pick(deriveClaimStatus(exec('fail'))), ['failed', 'verification_failed'])
  assert.deepEqual(pick(deriveClaimStatus(exec('incomplete'))), ['pending', 'evidence_incomplete'])
  assert.deepEqual(pick(deriveClaimStatus(exec('unknown'))), ['pending', 'evidence_incomplete'])
  assert.deepEqual(pick(deriveClaimStatus(exec('pass'))), ['verified', 'independent_pass'])
})

test('F016-CODE-002：别的派工在 refs 里引用 dispatch:<检视> 不算该检视的结论（立场是引用方的）', () => {
  const facts = (id: string): DispatchFacts | undefined => (id === 'dsp_v' ? review() : id === 'dsp_rw' ? { mode: 'rework', coldStart: false, settledAt: AT(7) } : undefined)
  // ① 检视 dsp_v 没验这条主张；返工成员回报通过并引用 dsp_v → 不得 ✓。
  const cited = link({ ref: 'dispatch:dsp_v', from_dispatch_id: 'dsp_rw', created_at: AT(8) })
  assert.deepEqual(pick(deriveClaimStatus(input({ links: [cited], dispatch: facts }))), ['pending', 'awaiting_independent'])
  // ② dsp_v 驳回了这条主张；之后返工成员引用 dsp_v 报通过 → 仍是 dsp_v 的驳回为准。
  const refuted = link({ ref: 'dispatch:dsp_v', stance: 'refutes', created_at: AT(6) })
  assert.deepEqual(pick(deriveClaimStatus(input({ links: [refuted, cited], dispatch: facts }))), ['failed', 'verification_failed'])
  // ③ 另一个检视 dsp_w 在 refs 里引用 dsp_v：也只是上下文，结论只取 dsp_w 自己那条。
  const other = link({ ref: 'dispatch:dsp_v', from_dispatch_id: 'dsp_w', created_at: AT(8) })
  assert.deepEqual(pick(deriveClaimStatus(input({ links: [other], dispatch: facts }))), ['pending', 'awaiting_independent'])
})

test('F016-CODE-003：没有结算时刻的检视不以链接时刻兜底、不算最近一次检视结论', () => {
  const { settledAt: _settled, ...unsettled } = review()
  const running = (id: string): DispatchFacts | undefined => (id === 'dsp_v' ? unsettled : undefined)
  assert.deepEqual(pick(deriveClaimStatus(input({ links: [link({ created_at: AT(9) })], dispatch: running }))), ['pending', 'awaiting_independent'])
  // 已结算的检视驳回在先、未结算的检视「通过」链接在后：仍以已结算的驳回为准。
  const facts = (id: string): DispatchFacts | undefined => (id === 'dsp_v' ? unsettled : id === 'dsp_old' ? review({ settledAt: AT(2) }) : undefined)
  const links = [link({ ref: 'dispatch:dsp_old', stance: 'refutes', created_at: AT(2) }), link({ created_at: AT(9) })]
  assert.deepEqual(pick(deriveClaimStatus(input({ links, dispatch: facts }))), ['failed', 'verification_failed'])
})

test('F016-CODE-011：查不到命令证据记录的 check 链接按「证据不完整」，不被静默忽略', () => {
  const missing = link({ ref: 'check:exe_gone', origin: 'execute_check' })
  // 独立检视通过 + 记录缺失（核对写到一半 / 成员引用了不存在的 check:）→ 不得 ✓。
  assert.deepEqual(pick(deriveClaimStatus(input({ links: [link({}), missing], check: () => undefined }))), ['pending', 'evidence_incomplete'])
  assert.deepEqual(pick(deriveClaimStatus(input({ links: [missing], check: () => undefined }))), ['pending', 'evidence_incomplete'])
})

test('F016-CODE-012：同一检视的多条结论同刻并列（结算时刻与链接时刻都相同）时驳回优先，与存储顺序无关', () => {
  const pass = link({ created_at: AT(4) })
  const fail = link({ stance: 'refutes', created_at: AT(4) })
  assert.deepEqual(pick(deriveClaimStatus(input({ links: [pass, fail] }))), ['failed', 'verification_failed'])
  assert.deepEqual(pick(deriveClaimStatus(input({ links: [fail, pass] }))), ['failed', 'verification_failed'])
  // 时刻能分先后时仍取最近一次。
  assert.deepEqual(pick(deriveClaimStatus(input({ links: [link({ stance: 'refutes', created_at: AT(3) }), link({ created_at: AT(4) })] }))), ['verified', 'independent_pass'])
})

test('F016-CODE-056（#33）：同一检视对该主张既有自己的 claim_result、又有用户附加时，以 claim_result 为准（与链接先后、存储顺序无关）', () => {
  const own = link({ stance: 'refutes', created_at: AT(4) })
  const attached = link({ origin: 'user', stance: 'supports', created_at: AT(6) })
  assert.deepEqual(pick(deriveClaimStatus(input({ links: [own, attached] }))), ['failed', 'verification_failed'])
  assert.deepEqual(pick(deriveClaimStatus(input({ links: [attached, own] }))), ['failed', 'verification_failed'])
  // 没有自己的 claim_result 时，用户附上的该检视结论照常算。
  assert.deepEqual(pick(deriveClaimStatus(input({ links: [attached] }))), ['verified', 'independent_pass'])
})

test('F016-CODE-023（#33）：冷启动的非检视派工（研究 / 讨论 / 执行 / 实现）即便独立性成立、结论链接非自述，「通过」也不产生 ✓', () => {
  for (const mode of ['research', 'discuss', 'execute', 'implement', 'rework', 'plan']) {
    const facts = (id: string): DispatchFacts | undefined => (id === 'dsp_x' ? { mode, coldStart: true, independence: 'independent', settledAt: AT(5) } : undefined)
    assert.deepEqual(pick(deriveClaimStatus(input({ links: [link({ ref: 'dispatch:dsp_x' })], dispatch: facts }))), ['pending', 'awaiting_independent'], mode)
  }
})

test('不适用 / 撤回不参与三段；三卡之和 = 非不适用主张数；结论行不出现独立性档位字样', () => {
  assert.equal(deriveClaimStatus(input({ currentKind: 'not_applicable', links: [link({})] })).status, 'not_applicable')
  assert.equal(deriveClaimStatus(input({ state: 'withdrawn', currentKind: 'withdraw' })).status, 'withdrawn')
  const statuses = [
    deriveClaimStatus(input({ links: [link({})] })),
    deriveClaimStatus(input({ links: [link({ ref: 'dispatch:dsp_impl', self_report: true })] })),
    deriveClaimStatus(input()),
    deriveClaimStatus(input({ currentKind: 'not_applicable' })),
  ]
  assert.deepEqual(cardsOf(statuses), { verified: 1, pending: 1, attention: 1, notApplicable: 1 })
  for (const text of Object.values(CONCLUSION_TEXT).map(t => (typeof t === 'function' ? t(1, 2) : t))) {
    // 档位字样 = 三档的英文值与 Core「这次给了它什么」里的中文档位标签（INDEPENDENCE_COPY）；「无独立性记录」是 spec 规定的验收含义文案。
    assert.doesNotMatch(text, /independent|correlated|degraded|成立|降级/u, text)
  }
})

test('F016-CODE-070：只有执行核对写下的 check 链接（origin execute_check）参与派生；成员在 refs 里写的 check: 只作上下文', () => {
  const memberRef = (executionId: string) => link({ ref: `check:${executionId}`, from_dispatch_id: 'dsp_impl', self_report: true })
  const records: Record<string, Pick<CommandCheckRecord, 'verdict' | 'checked_at'>> = { exe_fail: check('fail') }
  const facts = { check: (id: string) => records[id] }
  // 成员引用别的任务的失败核对：不让主张 ⚠；引用不存在的执行：不让主张永久 ◐。
  assert.deepEqual(pick(deriveClaimStatus(input({ links: [link({}), memberRef('exe_fail')], ...facts }))), ['verified', 'independent_pass'])
  assert.deepEqual(pick(deriveClaimStatus(input({ links: [link({}), memberRef('exe_gone')], ...facts }))), ['verified', 'independent_pass'])
  // 执行核对自己写的照常：不通过 → ⚠，查不到记录 → ◐。
  assert.deepEqual(pick(deriveClaimStatus(input({ links: [link({}), link({ ref: 'check:exe_fail', origin: 'execute_check' })], ...facts }))), ['failed', 'verification_failed'])
  assert.deepEqual(pick(deriveClaimStatus(input({ links: [link({}), link({ ref: 'check:exe_gone', origin: 'execute_check' })], ...facts }))), ['pending', 'evidence_incomplete'])
})

test('F016-CODE-070：任务派生只读本任务派工的命令证据；视图不把成员引用的 check: 渲染成命令证据行', async () => {
  const rt = await memoryRuntime()
  const claim = await createClaim(rt, { taskId: 'tsk_1', text: 'A', requestId: 'r1' })
  assert.ok(!isRejection(claim))
  const views = [{ dispatchId: 'dsp_rev', taskId: 'tsk_1', roomId: 'rom', state: 'settled', origin: 'user', targetParticipantId: 'p', participantLabel: 'm', createdAt: AT(0), settledAt: AT(5), outputRefs: [], mode: 'verify', coldStart: true } as const]
  await attachEvidence(rt, { claimId: claim.id, stance: 'supports', ref: 'dispatch:dsp_rev', origin: 'claim_result', fromDispatchId: 'dsp_rev', selfReport: false, key: ['h', '0'] })
  await attachEvidence(rt, { claimId: claim.id, stance: 'supports', ref: 'check:exe_other', origin: 'claim_result', fromDispatchId: 'dsp_rev', selfReport: false, key: ['h', '0', 'check:exe_other'] })
  // 别的任务（派工不在本任务视图里）的失败核对。
  await rt.store.put('command_checks', { execution_id: 'exe_other', dispatch_id: 'dsp_other_task', executor_id: 'claude-code', plan: [], items: [], extra_calls: [], verdict: 'fail', divergent: false, checked_at: AT(6) })
  const task = deriveTask(rt, 'tsk_1', views)
  assert.deepEqual([...task.read.checks.keys()], [], '别的任务的命令证据不进本任务派生')
  assert.deepEqual(pick(task.claims[0]!.derived), ['verified', 'independent_pass_files'])
  const rows = acceptanceViewOf(rt, 'tsk_1', views).claims[0]!.evidence
  assert.deepEqual(rows.map(r => r.kind), ['review'], '成员引用的 check: 只作上下文，不出命令证据行')
})

test('F062 AC-003：专职检视成员第 2+ 轮文件检视（coldStart=false、reviewerIsolated=true）仍支撑 ✓ independent_pass_files', async () => {
  const pass = [link({})]
  assert.deepEqual(
    pick(deriveClaimStatus(input({ links: pass, dispatch: () => ({ mode: 'verify', coldStart: false, reviewerIsolated: true, settledAt: AT(5) }) }))),
    ['verified', 'independent_pass_files'],
  )
  // 经 deriveTask 完整链路透传 CapabilityDispatchView.reviewerIsolated
  const rt = await memoryRuntime()
  const claim = await createClaim(rt, { taskId: 'tsk_1', text: 'F062 文件主张', requestId: 'r-f062' })
  assert.ok(!isRejection(claim))
  const views = [{ dispatchId: 'dsp_rev2', taskId: 'tsk_1', roomId: 'rom', state: 'settled', origin: 'user', targetParticipantId: 'p', participantLabel: 'm', createdAt: AT(0), settledAt: AT(5), outputRefs: [], mode: 'verify', coldStart: false, reviewerIsolated: true } as const]
  await attachEvidence(rt, { claimId: claim.id, stance: 'supports', ref: 'dispatch:dsp_rev2', origin: 'claim_result', fromDispatchId: 'dsp_rev2', selfReport: false, key: ['f062', '0'] })
  const task = deriveTask(rt, 'tsk_1', views)
  assert.deepEqual(pick(task.claims[0]!.derived), ['verified', 'independent_pass_files'])
})

test('F062-CODE-001：扩大上下文的检视通过结论仍待独立验证', () => {
  const base = {
    dispatchId: 'dsp_rev', roomId: 'rom', state: 'settled', origin: 'user', targetParticipantId: 'p',
    participantLabel: 'm', createdAt: AT(0), settledAt: AT(5), outputRefs: [], mode: 'verify',
    reviewContextExpanded: true,
  } as const
  const coldFiles = factsOfView({ ...base, coldStart: true })
  const continuedFiles = factsOfView({ ...base, coldStart: false })
  for (const facts of [coldFiles, continuedFiles, { ...continuedFiles, independence: 'correlated' as const }]) {
    assert.deepEqual(
      pick(deriveClaimStatus(input({ links: [link({})], dispatch: () => facts }))),
      ['pending', 'awaiting_independent'],
    )
  }
})

function pick(s: ReturnType<typeof deriveClaimStatus>): [string, string | undefined] {
  return [s.status, s.reason]
}
