/**
 * F016 T030（`FR-012`, `AC-014`；design §6「Core 界面」）——贡献：任务级 facet「验收 N/M 已独立验证」（有待确认的基线变更时附
 * 「K 项待确认」，经 F015 `orkestFacets`）与任务头动作「验收」（经 `orkestActions`，打开验收视图）。facet 在任务有变化后重算
 * （按任务合并，避免一次处理里的多次写各算一遍）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { CapabilityDispatchView, FacetUpsert } from '@qiaozhi/orkest-contracts'

import { ACCEPTANCE_ACTION, ACCEPTANCE_FACET } from '../src/capability.ts'
import { createClaim, recordProposal } from '../src/claims.ts'
import { attachEvidence } from '../src/links.ts'
import { createProgressReporter, progressSummaryOf } from '../src/progress.ts'
import { isRejection } from '../src/runtime.ts'
import type { ClaimRecord } from '../src/schema.ts'
import { acceptanceViewOf } from '../src/view.ts'
import { memoryRuntime } from './support/runtime.ts'

const independent = { verdict: 'independent' as const, newSession: true, newParticipant: true, sameCombo: false, expanded: false, subjectDispatchId: 'x' }
const VIEWS: CapabilityDispatchView[] = [{ dispatchId: 'dsp_rev', taskId: 'tsk_1', roomId: 'rom', state: 'settled', origin: 'user', targetParticipantId: 'p', participantLabel: 'm', createdAt: 'x', settledAt: 'y', mode: 'verify', coldStart: true, independence: independent, outputRefs: [] }]

async function fixture() {
  const rt = await memoryRuntime()
  const a = await createClaim(rt, { taskId: 'tsk_1', text: 'A', requestId: 'a' })
  const b = await createClaim(rt, { taskId: 'tsk_1', text: 'B', requestId: 'b' })
  assert.ok(!isRejection(a) && !isRejection(b))
  await attachEvidence(rt, { claimId: (a as ClaimRecord).id, stance: 'supports', ref: 'dispatch:dsp_rev', origin: 'claim_result', fromDispatchId: 'dsp_rev', selfReport: false, key: ['1'] })
  return { rt, a: a as ClaimRecord, b: b as ClaimRecord }
}

test('facet 文案：验收 N/M 已独立验证（M = 非不适用主张数）；有待确认的基线变更附「K 项待确认」', async () => {
  const { rt, b } = await fixture()
  assert.equal(progressSummaryOf(acceptanceViewOf(rt, 'tsk_1', VIEWS)), '验收 1/2 已独立验证')
  await recordProposal(rt, { taskId: 'tsk_1', kind: 'modify', claimId: b.id, text: 'B2', reason: 'r', index: 0, fromDispatchId: 'd', fromSuggestionId: 'h' })
  assert.equal(progressSummaryOf(acceptanceViewOf(rt, 'tsk_1', VIEWS)), '验收 1/2 已独立验证 · 1 项待确认')
})

test('重算：按任务合并、经 orkestFacets 写任务级 facet（facet_kind = 贡献名）', async () => {
  const { rt } = await fixture()
  const upserts: FacetUpsert[] = []
  const reporter = createProgressReporter(rt, { dispatchesOf: async () => VIEWS }, () => ({ upsert: async (f: FacetUpsert) => { upserts.push(f); return {} as never } }), 5)
  reporter.touch('tsk_1'); reporter.touch('tsk_1')
  await new Promise(r => setTimeout(r, 30))
  assert.equal(upserts.length, 1, '同一任务的多次变化合并为一次')
  assert.deepEqual([upserts[0]?.subject_kind, upserts[0]?.subject_id, upserts[0]?.facet_kind, upserts[0]?.summary], ['task', 'tsk_1', ACCEPTANCE_FACET, '验收 1/2 已独立验证'])
  reporter.dispose()
})

test('任务头动作：「验收」打开验收视图', async () => {
  const { ACCEPTANCE_ACTIONS } = await import('../src/progress.ts')
  assert.deepEqual(ACCEPTANCE_ACTIONS, [{ id: ACCEPTANCE_ACTION, title: '验收', iconKey: 'check', viewKey: 'acceptance' }])
})
