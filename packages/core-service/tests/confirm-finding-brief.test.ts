/**
 * F016 T044（`FR-007`, `DR-003`, `AC-007`；design §4「能力推荐」「补附推荐」）——`finding_brief` 的确认与交付。
 *
 * - 交付时 `finding_brief` 渲染为独立段（装配引用 `{ kind: 'finding_brief', role: 'finding_brief' }`，不计入必需角色），不进指令正文；
 * - 补附晚于草稿填入：确认时以记录上的 brief 为准，照样随派工发出；
 * - 确认时整条移除（`dropFindingBrief`）：写 pending_start 的同一步清空（先入确认 intent），不带 Finding、能力读视图没有 `findingIds`（不会记 sent）；
 * - brief 不顶替必需来源：fail 边回实现时检视意见读不到，`finding_brief` 在场仍装配失败。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { executionIdOf } from '@qiaozhi/orkest-core-domain'

import { CoordinatorService, ProjectionService } from '../src/logic.ts'
import { CLAUDE, DEFAULT_FACTS, dispatchHarness } from './support/dispatch-harness.ts'
import { answered, promptOf } from './support/mode-harness.ts'

type H = Awaited<ReturnType<typeof dispatchHarness>>
const brief = { ids: ['fnd_1'], text: 'fnd_1 [阻断] src/a.ts:3-5 并发下计数丢失' }

async function proposeAndConfirm(h: H, opts: { amendLater?: boolean; drop?: boolean }) {
  // 带推荐关联的发送由协调服务确认（同 confirm-by-send.test.ts 的装配）。
  const coordinator = new CoordinatorService({ ...h.f, comboFacts: async () => DEFAULT_FACTS }, h.dispatch)
  h.dispatch.setRecommendationConfirmer(input => coordinator.confirmBySend(input))
  const impl = await answered(h, 'm-1', 'implement', '实现完成。', [CLAUDE.comboRef])
  const rec = await h.dispatch.capability.proposeForCapability({
    capabilityId: 'evidence', requestId: 'r1', roomId: h.room.room_id, comboRef: CLAUDE.comboRef, behavior: 'implement', instruction: '按下列 Finding 返工',
    subjectDispatchId: impl.dispatch_id, ...(opts.amendLater === true ? {} : { findingBrief: brief }),
  })
  assert.ok(!('ok' in rec), JSON.stringify(rec))
  if (opts.amendLater === true) await h.dispatch.capability.amendProposed({ taskId: h.task.task_id, dispatchId: rec.dispatch_id, findingBrief: brief })
  const r = await h.dispatch.send({
    roomId: h.room.room_id, clientMessageId: 'm-c', body: '按下列 Finding 返工（草稿里改了一句）', mentions: [{ comboRef: CLAUDE.comboRef }], mode: 'implement',
    recommendationId: rec.dispatch_id, ...(opts.drop === true ? { dropFindingBrief: true } : {}),
  })
  assert.ok(r.ok, JSON.stringify(r))
  await h.elapse()
  return h.f.store.get('dispatches', rec.dispatch_id)!
}

test('确认：brief 渲染为独立段、不进指令正文；装配引用不算必需', async () => {
  const h = await dispatchHarness({ verifyFindingBrief: (_, b) => b.text === brief.text, f005: { facts: () => DEFAULT_FACTS } })
  try {
    const d = await proposeAndConfirm(h, {})
    assert.equal(d.state, 'submitted', d.failure_code)
    const prompt = promptOf(h, d.dispatch_id)
    assert.match(prompt, /随派工下发的 Finding[^\n]*\nfnd_1 \[阻断\] src\/a\.ts:3-5 并发下计数丢失/u)
    assert.equal(d.instruction.includes('fnd_1'), false, '不进指令正文')
    assert.deepEqual(d.context_refs?.filter(r => r.role === 'finding_brief').map(r => [r.kind, r.id]), [['finding_brief', d.dispatch_id]])
  } finally { await h.f.close() }
})

test('补附晚于草稿填入：确认时以记录上的 brief 为准，照样发出', async () => {
  const h = await dispatchHarness({ verifyFindingBrief: (_, b) => b.text === brief.text, f005: { facts: () => DEFAULT_FACTS } })
  try {
    const d = await proposeAndConfirm(h, { amendLater: true })
    assert.match(promptOf(h, d.dispatch_id), /fnd_1 \[阻断\]/u)
  } finally { await h.f.close() }
})

test('确认时整条移除：清空 brief、不带 Finding、能力读视图没有 findingIds；移除先入确认 intent', async () => {
  const h = await dispatchHarness({ verifyFindingBrief: (_, b) => b.text === brief.text, f005: { facts: () => DEFAULT_FACTS } })
  try {
    const d = await proposeAndConfirm(h, { drop: true })
    assert.equal(d.finding_brief, undefined)
    assert.equal(promptOf(h, d.dispatch_id).includes('fnd_1'), false)
    assert.equal(new ProjectionService({ store: h.f.store, readSessionEvents: async () => [] }).capabilityDispatchView(d.dispatch_id)?.findingIds, undefined)
    const op = h.f.store.list('operations').find(o => o.dispatch_id === d.dispatch_id && o.kind === 'dispatch_start')
    assert.equal((op?.intent as { confirm?: { drop_finding_brief?: boolean } } | undefined)?.confirm?.drop_finding_brief, true)
    assert.equal([...h.executors.calls.start, ...h.executors.calls.continue].some(c => c.executionId === executionIdOf(d.dispatch_id)), true)
  } finally { await h.f.close() }
})
