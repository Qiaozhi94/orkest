/**
 * F016 T025（`FR-007`, `AC-007`；design §5「整批交回」「「开发」fail 边附 Finding」）。
 *
 * - 整批交回：同任务、未关闭；`findingBrief` 每条一行、以 Finding id 开头（`<id> [严重度] 路径:行范围 正文`，正文压成一行——
 *   补附按行首 id 合并）；指令缺省「按下列 Finding 返工」；目标缺省 = 对象派工的作者（不在了就不给，Core 按缺省目标取并提示核对）。
 *   经 Core `proposeForCapability`（行为「实现」）。「请按 id 逐条回应」的要求由 Core 交付时在独立段里写（T044），不在 brief 里重复。
 * - 收到 `orkest/dispatch-transition` 到 `submitted`：按该派工的 `findingIds` 各写一条 `sent`（幂等键 `sent:<dispatch_id>:<finding_id>`）；
 *   其它迁移不写（推荐被拒、过期、未交付都到不了 submitted）。
 * - 「开发」fail 边：处理完检视的 evidence 后，找 `parentDispatchId` 为该检视、仍 `proposed` 的推荐 → `amendProposed`；
 *   没有或已被处理 → `not_proposed`（Finding 保持 draft，验收视图提示未随返工发出）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { CapabilityDispatchView } from '@qiaozhi/orkest-contracts'

import { recordMemberFindings } from '../src/findings.ts'
import { amendAfterReview, markSent, renderFindingBrief, sendFindings, verifyFindingBrief } from '../src/findings-send.ts'
import type { FindingsSendCore } from '../src/findings-send.ts'
import { dismissFinding, findingsOf } from '../src/findings.ts'
import { isRejection } from '../src/runtime.ts'
import type { FindingRecord } from '../src/schema.ts'
import { memoryRuntime } from './support/runtime.ts'

const view = (id: string, over: Partial<CapabilityDispatchView> = {}): CapabilityDispatchView => ({
  dispatchId: id, taskId: 'tsk_1', roomId: 'rom_1', state: 'settled', origin: 'user', targetParticipantId: `p_${id}`, participantLabel: 'm',
  createdAt: '2026-10-09T08:00:00.000Z', outputRefs: [], ...over,
})
const review = view('dsp_rev', { mode: 'verify', coldStart: true, subjectDispatchId: 'dsp_impl' })
const ctx = { taskId: 'tsk_1', dispatch: review, executionId: 'exe_rev', suggestionId: 'hsg_rev' }

async function withFindings() {
  const rt = await memoryRuntime()
  const anchor = async () => ({ kind: 'lines' as const, artifact: 'artifact:art_a@1' as const, path: 'src/a.ts', lines: { side: 'new' as const, start: 3, end: 5 } })
  const { recorded } = await recordMemberFindings(rt, anchor, ctx, [
    { severity: 'blocking', body: '并发下\n计数丢失', artifact: 'artifact:art_a@1', path: 'src/a.ts', lines: { start: 3, end: 5 } },
    { severity: 'minor', body: '命名', artifact: 'artifact:art_a@1' },
  ])
  return { rt, findings: recorded as [FindingRecord, FindingRecord] }
}

function fakeCore(views: CapabilityDispatchView[] = [review, view('dsp_impl', { mode: 'implement' })]) {
  const proposed: unknown[] = []
  const amended: unknown[] = []
  const core: FindingsSendCore = {
    dispatchesOf: async () => views,
    dispatchView: async id => views.find(v => v.dispatchId === id),
    proposeForCapability: async input => { proposed.push(input); return { dispatch_id: 'dsp_rec' } },
    amendProposed: async input => { amended.push(input); return { dispatch_id: (input as { dispatchId: string }).dispatchId } },
  }
  return { core, proposed, amended }
}

test('渲染：每条一行、以 id 开头，正文压成一行；没有锚点写「未定位」', () => {
  const brief = renderFindingBrief([
    { id: 'fnd_1', severity: 'blocking', body: 'a\n  b', anchor: { kind: 'lines', artifact: 'artifact:art_a@1', path: 'src/a.ts', lines: { side: 'new', start: 3, end: 5 } } },
    { id: 'fnd_2', severity: 'info', body: 'c', anchor: { kind: 'none', reason: 'no_artifact' } },
  ] as never)
  assert.deepEqual(brief, { ids: ['fnd_1', 'fnd_2'], text: 'fnd_1 [阻断] src/a.ts:3-5 a b\nfnd_2 [提示] （未定位） c' })
})

test('整批交回：目标缺省为对象派工作者、指令缺省「按下列 Finding 返工」；已关闭 / 跨任务被拒', async () => {
  const { rt, findings } = await withFindings()
  const { core, proposed } = fakeCore()
  const r = await sendFindings(rt, core, { taskId: 'tsk_1', findingIds: findings.map(f => f.id), requestId: 'q1' })
  assert.ok(!isRejection(r))
  assert.equal(r.room_id, 'rom_1', 'F056-CODE-004：sendFindings 返回值必须带上实际写入推荐的目标 room_id')
  const input = proposed[0] as Record<string, unknown>
  assert.deepEqual([input.requestId, input.roomId, input.behavior, input.instruction, input.targetParticipantId, input.subjectDispatchId], ['q1', 'rom_1', 'implement', '按下列 Finding 返工', 'p_dsp_impl', 'dsp_impl'])
  assert.deepEqual((input.findingBrief as { ids: string[] }).ids, findings.map(f => f.id))
  await dismissFinding(rt, { findingId: findings[1].id, reason: '不改', requestId: 'u1' })
  const closed = await sendFindings(rt, core, { taskId: 'tsk_1', findingIds: [findings[1].id], requestId: 'q2' })
  assert.ok(isRejection(closed) && closed.code === 'finding_closed')
  const cross = await sendFindings(rt, core, { taskId: 'tsk_2', findingIds: [findings[0].id], requestId: 'q3' })
  assert.ok(isRejection(cross) && cross.code === 'finding_not_in_task')
})

test('对象派工的作者不在（没有视图）：不给目标，由 Core 取缺省目标', async () => {
  const { rt, findings } = await withFindings()
  const { core, proposed } = fakeCore([review])
  await sendFindings(rt, core, { taskId: 'tsk_1', findingIds: [findings[0].id], requestId: 'q1', instruction: '先修阻断项' })
  const input = proposed[0] as Record<string, unknown>
  assert.deepEqual([input.targetParticipantId, input.instruction], [undefined, '先修阻断项'])
})

test('派工进入 submitted：按其 findingIds 写 sent（幂等）；其它迁移不写', async () => {
  const { rt, findings } = await withFindings()
  const ids = [findings[0].id]
  const { core } = fakeCore([view('dsp_fix', { state: 'submitted', mode: 'implement', findingIds: ids })])
  await markSent(rt, core, { dispatch_id: 'dsp_fix', to: 'settled', at: 'x' })
  assert.equal(rt.store.list('finding_events').length, 0)
  await markSent(rt, core, { dispatch_id: 'dsp_fix', to: 'submitted', at: 'x' })
  await markSent(rt, core, { dispatch_id: 'dsp_fix', to: 'submitted', at: 'x' })
  const events = rt.store.list('finding_events')
  assert.deepEqual(events.map(e => [e.finding_id, e.type, e.by, e.idempotency_key]), [[ids[0], 'sent', 'dispatch:dsp_fix', `sent:dsp_fix:${ids[0]}`]])
  assert.equal(findingsOf(rt, 'tsk_1').find(f => f.id === ids[0])?.folded.state, 'sent')
})

test('F016-CODE-024（#35）：只有进入 submitted 才写 sent——failed / cancelled / pending_start / handing_off / settled / proposed 一律不写', async () => {
  const { rt, findings } = await withFindings()
  const ids = findings.map(f => f.id)
  // 视图带着 Finding 且有过交付（submittedAt），守卫只能靠迁移目标判：放宽到任何一个非 submitted 的迁移都会在这里红。
  const { core } = fakeCore([view('dsp_fix', { state: 'failed', mode: 'implement', findingIds: ids, submittedAt: '2026-10-09T08:00:01.000Z' })])
  for (const to of ['failed', 'cancelled', 'pending_start', 'handing_off', 'settled', 'proposed']) {
    await markSent(rt, core, { dispatch_id: 'dsp_fix', to, at: 'x' })
    assert.deepEqual(rt.store.list('finding_events').map(e => e.type), [], `迁移到 ${to} 不写 sent`)
  }
  assert.deepEqual(findingsOf(rt, 'tsk_1').map(f => f.folded.state), ['draft', 'draft'])
})

test('F016-CODE-031：sent 只由实现类派工（implement / 旧值 rework）进入 submitted 写；检视 / 执行派工带着 Finding 提交不写', async () => {
  const { rt, findings } = await withFindings()
  const ids = findings.map(f => f.id)
  for (const mode of ['verify', 'execute', undefined] as const) {
    const { core } = fakeCore([view('dsp_carry', { state: 'submitted', findingIds: ids, ...(mode === undefined ? {} : { mode }) })])
    await markSent(rt, core, { dispatch_id: 'dsp_carry', to: 'submitted', at: 'x' })
    assert.deepEqual(rt.store.list('finding_events'), [], `${String(mode)} 派工提交不写 sent`)
  }
  const { core } = fakeCore([view('dsp_rw', { state: 'submitted', mode: 'rework', findingIds: [ids[0]!] })])
  await markSent(rt, core, { dispatch_id: 'dsp_rw', to: 'submitted', at: 'x' })
  assert.deepEqual(rt.store.list('finding_events').map(e => [e.finding_id, e.type]), [[ids[0], 'sent']], '旧值 rework 同口径')
})

test('fail 边：检视的推荐仍 proposed → 补附；没有 / 已处理 → not_proposed', async () => {
  const { rt, findings } = await withFindings()
  const rec = view('dsp_rec', { state: 'proposed', parentDispatchId: 'dsp_rev', origin: 'member_recommended', mode: 'implement' })
  const ok = fakeCore([review, rec])
  assert.equal(await amendAfterReview(rt, ok.core, { taskId: 'tsk_1', reviewDispatchId: 'dsp_rev', findingIds: findings.map(f => f.id) }), 'amended')
  assert.equal((ok.amended[0] as { dispatchId: string }).dispatchId, 'dsp_rec')
  const gone = fakeCore([review, { ...rec, state: 'pending_start' }])
  assert.equal(await amendAfterReview(rt, gone.core, { taskId: 'tsk_1', reviewDispatchId: 'dsp_rev', findingIds: findings.map(f => f.id) }), 'not_proposed')
  assert.deepEqual(gone.amended, [])
})

test('F016-CODE-014：只补附实现类推荐——验证组合里检视通过、系统落的「执行」推荐不并入 Finding（not_proposed，留给「未随返工发出」提示）', async () => {
  const { rt, findings } = await withFindings()
  const ids = findings.map(f => f.id)
  for (const mode of ['execute', 'verify', 'discuss'] as const) {
    const rec = view('dsp_exec', { state: 'proposed', parentDispatchId: 'dsp_rev', origin: 'system_recommended', mode })
    const c = fakeCore([review, rec])
    assert.equal(await amendAfterReview(rt, c.core, { taskId: 'tsk_1', reviewDispatchId: 'dsp_rev', findingIds: ids }), 'not_proposed', mode)
    assert.deepEqual(c.amended, [], `${mode} 推荐不补附`)
  }
  // 同一检视下另有实现类推荐（旧值 rework 同口径）时补附它，而不是先找到的执行推荐。
  for (const mode of ['implement', 'rework'] as const) {
    const exec = view('dsp_exec', { state: 'proposed', parentDispatchId: 'dsp_rev', origin: 'system_recommended', mode: 'execute' })
    const impl = view('dsp_fix', { state: 'proposed', parentDispatchId: 'dsp_rev', origin: 'member_recommended', mode })
    const c = fakeCore([review, exec, impl])
    assert.equal(await amendAfterReview(rt, c.core, { taskId: 'tsk_1', reviewDispatchId: 'dsp_rev', findingIds: ids }), 'amended', mode)
    assert.deepEqual(c.amended.map(a => (a as { dispatchId: string }).dispatchId), ['dsp_fix'])
  }
})

test('F056-CODE-002 推荐补附、版本变化、部分关闭与跨任务必须拒绝', async () => {
  const { rt, findings } = await withFindings()
  const brief = renderFindingBrief(findings)
  const versions = Object.fromEntries(findingsOf(rt, 'tsk_1').map(f => [f.id, f.events.length]))
  assert.equal(verifyFindingBrief(rt, 'tsk_1', brief, versions), true)
  assert.equal(verifyFindingBrief(rt, 'tsk_1', brief, { [findings[0].id]: 0 }), false)
  assert.equal(verifyFindingBrief(rt, 'tsk_1', brief, { ...versions, [findings[0].id]: 99 }), false)
  assert.equal(verifyFindingBrief(rt, 'tsk_2', brief, versions), false)
  await dismissFinding(rt, { findingId: findings[1].id, reason: '关闭', requestId: 'u' })
  assert.equal(verifyFindingBrief(rt, 'tsk_1', brief), false)
})
