/**
 * F016 T021（`FR-002`, `FR-011`, `AC-013`；design §5「`evidence` 的处理（插件）」）。
 *
 * 按 `call_seq` 依次处理一次执行收下的 evidence：findings（锚点解析后落 Finding）→ finding_updates → claim_results（按 `<id>@<rev>`
 * 写证据链接，`ref = dispatch:<本派工>`，`stance` 由结果定，实现行为派工标 `self_report`；`argument` 落论证；`refs` 里可解析的另写链接）
 * → claim_proposals（变更请求）。主张不属于本任务 / rev 超前的条目跳过。检视派工处理完后把未关闭的新 Finding 补附到以它为来源、仍
 * proposed 的推荐（fail 边）。全部幂等：事件重复、启动对账（`listEvidenceDeclared`）重放都不重复写。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { CapabilityDispatchView, DeclaredEvidenceCall, EvidenceDeclaredEvent } from '@qiaozhi/orkest-contracts'

import { createClaim } from '../src/claims.ts'
import { processEvidenceDeclared, reconcileEvidence } from '../src/intake.ts'
import type { IntakeCore } from '../src/intake.ts'
import { isRejection } from '../src/runtime.ts'
import type { ClaimRecord } from '../src/schema.ts'
import { memoryRuntime } from './support/runtime.ts'

const view = (id: string, over: Partial<CapabilityDispatchView>): CapabilityDispatchView => ({
  dispatchId: id, taskId: 'tsk_1', roomId: 'rom', state: 'settled', origin: 'user', targetParticipantId: `p_${id}`, participantLabel: 'm', createdAt: 'x', outputRefs: [], ...over,
})

function fakeCore(calls: Record<string, DeclaredEvidenceCall[]>, views: CapabilityDispatchView[], events: EvidenceDeclaredEvent[] = []) {
  const amended: unknown[] = []
  const core: IntakeCore = {
    dispatchView: async id => views.find(v => v.dispatchId === id),
    dispatchesOf: async () => views,
    declaredEvidenceOf: async exe => calls[exe] ?? [],
    listEvidenceDeclared: async () => events,
    amendProposed: async input => { amended.push(input); return {} },
  }
  return { core, amended }
}

const anchor = async () => ({ kind: 'none' as const, reason: 'no_artifact' as const })

async function claims() {
  const rt = await memoryRuntime()
  const a = await createClaim(rt, { taskId: 'tsk_1', text: 'A', requestId: 'a' })
  const other = await createClaim(rt, { taskId: 'tsk_2', text: 'X', requestId: 'x' })
  assert.ok(!isRejection(a) && !isRejection(other))
  return { rt, a: a as ClaimRecord, other: other as ClaimRecord }
}

test('检视派工：claim_results → 链接（检视不是自述）、论证与 refs；findings 落 Finding；跨任务 / 超前 rev 跳过；重复处理不重复写', async () => {
  const { rt, a, other } = await claims()
  const call: DeclaredEvidenceCall = {
    suggestion_id: 'hsg_1', call_seq: 1, action: 'done', verdict: 'accepted',
    evidence: {
      findings: [{ severity: 'minor', body: '命名' }],
      claim_results: [
        { claim_id: a.id, rev: 1, result: 'pass', argument: '锁定逻辑在 auth.ts', refs: ['check:exe_x', 'commit:zzz'] },
        { claim_id: other.id, rev: 1, result: 'pass' },
        { claim_id: a.id, rev: 9, result: 'fail' },
      ],
    },
  }
  const { core } = fakeCore({ exe_rev: [call] }, [view('dsp_rev', { mode: 'verify', coldStart: true, subjectDispatchId: 'dsp_impl' })])
  const event = { execution_id: 'exe_rev', dispatch_id: 'dsp_rev', task_id: 'tsk_1', suggestion_ids: ['hsg_1'] }
  await processEvidenceDeclared(rt, core, anchor, event)
  await processEvidenceDeclared(rt, core, anchor, event)
  const links = rt.store.list('evidence_links')
  assert.deepEqual(links.map(l => [l.claim_id, l.claim_rev, l.ref, l.stance, l.self_report, l.origin]).sort(), [
    [a.id, 1, 'check:exe_x', 'supports', false, 'claim_result'],
    [a.id, 1, 'dispatch:dsp_rev', 'supports', false, 'claim_result'],
  ])
  assert.deepEqual(rt.store.list('arguments').map(x => [x.claim_id, x.text, x.author]), [[a.id, '锁定逻辑在 auth.ts', 'dispatch:dsp_rev']])
  assert.equal(rt.store.list('findings').length, 1)
})

test('实现派工：主张结果标 self_report、不通过写 refutes；claim_proposals → 变更请求；finding_updates 按规则受理', async () => {
  const { rt, a } = await claims()
  const calls: DeclaredEvidenceCall[] = [
    { suggestion_id: 'hsg_1', call_seq: 1, action: 'next_member', verdict: 'superseded', evidence: { claim_results: [{ claim_id: a.id, rev: 1, result: 'fail' }] } },
    { suggestion_id: 'hsg_2', call_seq: 2, action: 'next_member', verdict: 'accepted', evidence: { claim_proposals: [{ kind: 'modify', claim_id: a.id, text: 'A（放宽）', reason: '做不到' }] } },
  ]
  const { core } = fakeCore({ exe_impl: calls }, [view('dsp_impl', { mode: 'implement' })])
  await processEvidenceDeclared(rt, core, anchor, { execution_id: 'exe_impl', dispatch_id: 'dsp_impl', task_id: 'tsk_1', suggestion_ids: ['hsg_1', 'hsg_2'] })
  assert.deepEqual(rt.store.list('evidence_links').map(l => [l.stance, l.self_report]), [['refutes', true]])
  const [p] = rt.store.list('claim_proposals')
  assert.deepEqual([p?.kind, p?.claim_id, p?.state, p?.from_dispatch_id, p?.from_suggestion_id], ['modify', a.id, 'pending', 'dsp_impl', 'hsg_2'])
})

test('F016-CODE-022：非检视行为（返工 / 研究 / 讨论 / 执行）的主张结果都记自述（含 refs 链接）；检视与无行为记录的历史派工不记', async () => {
  for (const mode of ['rework', 'research', 'discuss', 'execute', 'plan', 'verify', undefined] as const) {
    const { rt, a } = await claims()
    const call: DeclaredEvidenceCall = {
      suggestion_id: 'hsg_1', call_seq: 1, action: 'done', verdict: 'accepted',
      evidence: { claim_results: [{ claim_id: a.id, rev: 1, result: 'pass', refs: ['dispatch:dsp_rev'] }] },
    }
    const { core } = fakeCore({ exe_x: [call] }, [view('dsp_x', mode === undefined ? {} : { mode })])
    await processEvidenceDeclared(rt, core, anchor, { execution_id: 'exe_x', dispatch_id: 'dsp_x', task_id: 'tsk_1', suggestion_ids: ['hsg_1'] })
    const self = mode !== undefined && mode !== 'verify'
    assert.deepEqual(rt.store.list('evidence_links').map(l => [l.ref, l.self_report, l.from_dispatch_id]).sort(), [
      ['dispatch:dsp_rev', self, 'dsp_x'], ['dispatch:dsp_x', self, 'dsp_x'],
    ], String(mode))
  }
})

test('F016-CODE-033 / 063：启动对账里单个执行抛错只记 warn 跳过；被拒（Core 暂时读不到）继续处理后面的执行，最后返回首个拒绝让调用方重试', async () => {
  const { rt, a } = await claims()
  const ok: DeclaredEvidenceCall = { suggestion_id: 'hsg_ok', call_seq: 1, action: 'done', verdict: 'accepted', evidence: { claim_results: [{ claim_id: a.id, rev: 1, result: 'pass' }] } }
  const events: EvidenceDeclaredEvent[] = [
    { execution_id: 'exe_throw', dispatch_id: 'dsp_throw', task_id: 'tsk_1', suggestion_ids: ['h1'] },
    { execution_id: 'exe_rej', dispatch_id: 'dsp_rev', task_id: 'tsk_1', suggestion_ids: ['h2'] },
    { execution_id: 'exe_ok', dispatch_id: 'dsp_rev', task_id: 'tsk_1', suggestion_ids: ['hsg_ok'] },
  ]
  const { core } = fakeCore({ exe_ok: [ok] }, [view('dsp_rev', { mode: 'verify', coldStart: true })], events)
  const base = core.dispatchView
  core.dispatchView = async id => { if (id === 'dsp_throw') throw new Error('坏数据'); return base(id) }
  core.declaredEvidenceOf = async exe => (exe === 'exe_rej' ? { ok: false, code: 'boom', message: '读不到' } : exe === 'exe_ok' ? [ok] : [])
  const r = await reconcileEvidence(rt, core, anchor)
  assert.ok(isRejection(r) && r.code === 'boom', '被拒不吞：返回首个拒绝，wiring 稍后整轮重试（幂等）')
  assert.deepEqual(rt.store.list('evidence_links').map(l => l.ref), ['dispatch:dsp_rev'], '第三个执行照常处理')
  assert.equal(rt.warnings.filter(w => w.includes('exe_throw')).length, 1, '抛错记 warn 跳过')
  // 再试一次时 Core 读得到了：整轮成功。
  core.declaredEvidenceOf = async exe => (exe === 'exe_ok' ? [ok] : [])
  assert.equal(await reconcileEvidence(rt, core, anchor), undefined)
  assert.equal(rt.store.list('evidence_links').length, 1, '重放幂等')
})

test('fail 边：检视处理完后未关闭的新 Finding 补附到以它为来源、仍 proposed 的推荐；启动对账按 listEvidenceDeclared 重放不重复', async () => {
  const { rt } = await claims()
  const call: DeclaredEvidenceCall = { suggestion_id: 'hsg_1', call_seq: 1, action: 'next_member', verdict: 'accepted', evidence: { findings: [{ severity: 'blocking', body: '并发问题' }] } }
  const event = { execution_id: 'exe_rev', dispatch_id: 'dsp_rev', task_id: 'tsk_1', suggestion_ids: ['hsg_1'] }
  const { core, amended } = fakeCore({ exe_rev: [call] }, [
    view('dsp_rev', { mode: 'verify', coldStart: true, subjectDispatchId: 'dsp_impl' }),
    view('dsp_rec', { state: 'proposed', parentDispatchId: 'dsp_rev', origin: 'member_recommended', mode: 'implement' }),
  ], [event])
  await reconcileEvidence(rt, core, anchor)
  await reconcileEvidence(rt, core, anchor)
  assert.equal(rt.store.list('findings').length, 1)
  assert.equal((amended[0] as { dispatchId: string }).dispatchId, 'dsp_rec')
  assert.match((amended[0] as { findingBrief: { text: string } }).findingBrief.text, /并发问题/u)
})
