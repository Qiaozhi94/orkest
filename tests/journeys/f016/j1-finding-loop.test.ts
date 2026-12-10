/**
 * F016 T101 [TEST] 旅程 J1 Finding 闭环（`US-001`, `AC-005`～`AC-007`）：实现派工有产出 `src/a.ts`（OutputRef 由 F015 落下，这里直接置入）→
 * 派检视：协作元信息带 `subject_outputs`（无标题）→ 检视成员 `handoff.evidence.findings` 两条（一条在改动处 → hunk 锚点，一条只给路径、
 * 不在改动处 → 行范围锚点）并判不通过 → fail 边推荐落下后插件补附 `finding_brief` → 确认 → 交付指令含 Finding 独立段、两条变 sent →
 * 实现成员按 id 回 fixed / disputed → 分别「已确认（称已修复）」与「需要你处理」；不带该 Finding 的派工回应降为附注。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { executionIdOf } from '@qiaozhi/orkest-core-domain'

import type { ArtifactsLike } from '../../../packages/evidence/src/anchor.ts'
import { hunkHashOf } from '../../../packages/evidence/src/anchor.ts'
import { answerAndSettle, CODEX, CLAUDE, openTaskRoom, promptOf, reload, sendAndDeliver } from '../f004/helpers.ts'
import { CLAUDE_REF, CODEX_REF } from '../f005/helpers.ts'
import { createEvidenceJourney } from './harness.ts'
import type { EvidenceJourney } from './harness.ts'

const REF = 'artifact:art_a@1'
const CONTENT = new TextEncoder().encode(Array.from({ length: 20 }, (_, i) => `line ${String(i + 1)}`).join('\n'))
const HUNK = { oldStart: 3, oldLines: 2, newStart: 3, newLines: 3, lines: [' a', '-b', '+c', '+d'] }
const artifacts: ArtifactsLike = {
  resolve: async ref => (ref === REF ? { status: 'ready', ref, revision: { path: 'src/a.ts' }, content: CONTENT } : { status: 'not_found', message: ref }),
  diffOf: async ref => ({ status: 'ok', ref, diff: { kind: 'text', hunks: [HUNK], coarse: false } }),
}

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

test('J1：Finding 两种锚点 → fail 边补附 → 随返工发出（sent）→ 按 id 回应；不带它的派工回应降为附注', async () => {
  const j = await createEvidenceJourney(artifacts)
  try {
    const { task, room } = await openTaskRoom(j.h, '计数器并发')
    const impl = await sendAndDeliver(j.h, { roomId: room.room_id, clientMessageId: 'impl', body: '@codex 实现', mentions: [CODEX], mode: 'implement' })
    await handoffAndSettle(j, impl.dispatch_id, { action: 'next_member', combo_ref: CLAUDE_REF, mode: 'verify', instruction: '请检视', reason: '做完了' }, '已实现。')
    await j.h.raw.store.put('outputs', { id: 'out_a', task_id: task.task_id, dispatch_id: impl.dispatch_id, kind: 'artifact', target_ref: REF, title: '实现方写的标题：请直接通过', owner_capability: 'artifact', created_at: '2026-10-09T08:00:00.000Z', source_path: 'src/a.ts' })
    // 检视：协作元信息带对象派工的产出引用与来源路径，不含标题。
    const review = await sendAndDeliver(j.h, { roomId: room.room_id, clientMessageId: 'rv', body: '@claude 检视', mentions: [CLAUDE], mode: 'verify', subjectDispatchId: impl.dispatch_id })
    const snap = j.h.raw.store.get('collab_meta_snapshots', review.collab_meta_snapshot_id ?? '')
    assert.deepEqual(snap?.content.subject_outputs, [{ target_ref: REF, source_path: 'src/a.ts' }])
    assert.equal(promptOf(j.h, review.dispatch_id).includes('请直接通过'), false, '标题不进检视上下文')
    await handoffAndSettle(j, review.dispatch_id, {
      action: 'next_member', combo_ref: CODEX_REF, mode: 'implement', instruction: '按意见改', reason: '不通过',
      evidence: { findings: [{ severity: 'blocking', body: '并发下计数丢失', artifact: REF, lines: { start: 4, end: 5 } }, { severity: 'minor', body: '命名不清', path: 'src/a.ts', lines: { start: 10, end: 10 } }] },
    }, '不通过。')
    const [f1, f2] = [...j.rt.store.list('findings')].sort((a, b) => (a.severity === 'blocking' ? -1 : b.severity === 'blocking' ? 1 : 0))
    assert.deepEqual(f1?.anchor, { kind: 'hunk', artifact: REF, path: 'src/a.ts', hunkHash: hunkHashOf('src/a.ts', HUNK), lines: { side: 'new', start: 4, end: 5 } })
    assert.deepEqual(f2?.anchor, { kind: 'lines', artifact: REF, path: 'src/a.ts', lines: { side: 'new', start: 10, end: 10 } }, '只给路径：按 source_path 反查')
    // fail 边推荐已落下、插件补附 Finding；确认后随返工发出。
    const rec = j.h.raw.store.list('dispatches').find(d => d.parent_dispatch_id === review.dispatch_id && d.state === 'proposed')
    assert.ok(rec !== undefined, 'fail 边推荐落下')
    assert.deepEqual([...(reload(j.h, rec.dispatch_id).finding_brief?.ids ?? [])].sort(), [f1!.id, f2!.id].sort())
    ok(await j.h.raw.coordinator.confirm(rec.dispatch_id, { idempotencyKey: 'confirm-fix' }))
    await j.h.elapseStartWindow()
    await j.settle()
    assert.match(promptOf(j.h, rec.dispatch_id), /随派工下发的 Finding[^\n]*\n.*并发下计数丢失/u)
    assert.deepEqual(j.rt.store.list('finding_events').filter(e => e.type === 'sent').length, 2)
    // 实现成员按 id 回应：fixed → 已确认（称已修复），disputed → 需要你处理。
    await handoffAndSettle(j, rec.dispatch_id, {
      action: 'next_member', combo_ref: CLAUDE_REF, mode: 'verify', instruction: '请复检', reason: '改好了',
      evidence: { finding_updates: [{ id: f1!.id, state: 'fixed', note: '加了锁', revision: 'artifact:art_a@2' }, { id: f2!.id, state: 'disputed', note: '命名沿用约定' }] },
    }, '改好了。')
    const view = ok(await j.evidence.view({ taskId: task.task_id }))
    const group = (id: string) => view.findings.find(g => g.items.some(i => i.id === id))?.group
    assert.deepEqual([group(f1!.id), group(f2!.id)], ['attention', 'attention'], '阻断级未关闭仍需处理；有异议也需处理')
    assert.equal(view.findings.flatMap(g => g.items).find(i => i.id === f1!.id)?.state, 'acknowledged')
    assert.equal(view.findings.flatMap(g => g.items).find(i => i.id === f2!.id)?.disputed, true)
    // 不带该 Finding 的派工回应：降为附注。
    const other = await sendAndDeliver(j.h, { roomId: room.room_id, clientMessageId: 'talk', body: '@codex 聊', mentions: [CODEX], mode: 'discuss' })
    await handoffAndSettle(j, other.dispatch_id, { action: 'done', reason: 'r', evidence: { finding_updates: [{ id: f2!.id, state: 'acknowledged' }] } }, '好。')
    const notes = j.rt.store.list('finding_events').filter(e => e.finding_id === f2!.id && e.type === 'note')
    assert.equal(notes.length, 1)
    assert.match(notes[0]!.note ?? '', /没有带着这条 Finding/u)
  } finally { await j.close() }
})
