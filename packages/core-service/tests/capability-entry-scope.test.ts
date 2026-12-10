/**
 * F016-CODE-007 回归（design §4「能力推荐、补附推荐与结果记录」）：能力入口的入参引用一律按本 Room / 本任务校验。
 *
 * 浏览器经插件 Remote 传来的成员 id、对象派工、绑定实例与覆盖派工都可能属于别的 Room / 任务：不校验时，任务 A 的推荐目标填任务 B 的
 * 成员 → 确认后在 B 成员的会话里续派 A 的指令与上下文；跨任务的对象派工经 `assignComboViaEdge(parent)` 把派工挂进别的任务的组合实例；
 * 验收结论覆盖别的任务的派工 → 改写别的任务的采纳。这里用两个任务（两个 Room）复现，越界一律 `invalid_input`、不落任何记录。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { Dispatch } from '@qiaozhi/orkest-core-domain'

import { TaskService } from '../src/tasks.ts'
import { CLAUDE, CODEX, DEFAULT_FACTS, dispatchHarness } from './support/dispatch-harness.ts'

type H = Awaited<ReturnType<typeof dispatchHarness>>

/** 两个任务：A = harness 自带的任务；B = 再建一个，并在 B 的 Room 里让 Codex 实现一次（交付、结算）。 */
async function twoTasks() {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  const b = await new TaskService(h.f).createTask({ goal: '任务 B：改 CHANGELOG', idempotencyKey: 'k-b' })
  const sent = await h.dispatch.send({ roomId: b.room.room_id, clientMessageId: 'mb-1', body: '@codex 改 CHANGELOG', mentions: [{ comboRef: CODEX.comboRef }], mode: 'implement' })
  assert.ok(sent.ok, JSON.stringify(sent))
  await h.elapse()
  const bDispatch = h.f.store.get('dispatches', sent.dispatches[0]!.dispatch_id) as Dispatch
  const exec = h.f.store.list('executions').find(e => e.dispatch_id === bDispatch.dispatch_id)!
  h.executors.writeTurn(exec.executor_session_id, exec.execution_id, 'completed', 'B 的回答')
  await h.emit(exec.executor_session_id, { kind: 'turn_completed', at: 0, elapsedMs: 0 })
  await h.dispatch.idle()
  return { h, b, bDispatch: h.f.store.get('dispatches', bDispatch.dispatch_id) as Dispatch }
}

const capabilityRecs = (h: H) => h.f.store.list('dispatches').filter(d => d.origin === 'capability_recommended')
const isInvalid = (r: unknown): boolean => { const x = r as { ok?: unknown; code?: unknown } | null; return typeof x === 'object' && x !== null && x.ok === false && x.code === 'invalid_input' }

test('targetParticipantId 是别的 Room 的成员 → invalid_input，不建派工（不会在 B 成员的会话里续派 A）', async () => {
  const { h, bDispatch } = await twoTasks()
  try {
    const r = await h.dispatch.capability.proposeForCapability({
      capabilityId: 'evidence', requestId: 'x-1', roomId: h.room.room_id, behavior: 'implement', instruction: '按下列 Finding 返工', targetParticipantId: bDispatch.target_participant_id,
    })
    assert.ok(isInvalid(r), JSON.stringify(r))
    assert.equal(capabilityRecs(h).length, 0)
  } finally { await h.f.close() }
})

test('targetParticipantId 是本 Room 已离开的成员或用户 → invalid_input', async () => {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  try {
    const impl = await h.dispatched('m-1', '@claude 实现', [CLAUDE.comboRef])
    const member = h.f.store.get('participants', h.f.store.get('dispatches', impl.dispatchId)!.target_participant_id)!
    await h.f.store.put('participants', { ...member, state: 'left', left_at: h.f.now() })
    const left = await h.dispatch.capability.proposeForCapability({ capabilityId: 'evidence', requestId: 'x-2', roomId: h.room.room_id, behavior: 'implement', instruction: 'i', targetParticipantId: member.participant_id })
    assert.ok(isInvalid(left), JSON.stringify(left))
    const user = h.f.store.list('participants').find(p => p.room_id === h.room.room_id && p.kind === 'user')
    assert.ok(user !== undefined)
    const asUser = await h.dispatch.capability.proposeForCapability({ capabilityId: 'evidence', requestId: 'x-3', roomId: h.room.room_id, behavior: 'implement', instruction: 'i', targetParticipantId: user.participant_id })
    assert.ok(isInvalid(asUser), JSON.stringify(asUser))
    assert.equal(capabilityRecs(h).length, 0)
  } finally { await h.f.close() }
})

test('subjectDispatchId 属于别的任务或不存在 → invalid_input（不会经父派工挂进别的任务的组合实例）', async () => {
  const { h, bDispatch } = await twoTasks()
  try {
    const cross = await h.dispatch.capability.proposeForCapability({ capabilityId: 'evidence', requestId: 'x-4', roomId: h.room.room_id, behavior: 'verify', instruction: '检视', subjectDispatchId: bDispatch.dispatch_id })
    assert.ok(isInvalid(cross), JSON.stringify(cross))
    const missing = await h.dispatch.capability.proposeForCapability({ capabilityId: 'evidence', requestId: 'x-5', roomId: h.room.room_id, behavior: 'verify', instruction: '检视', subjectDispatchId: 'dsp_nope' })
    assert.ok(isInvalid(missing), JSON.stringify(missing))
    assert.equal(capabilityRecs(h).length, 0)
  } finally { await h.f.close() }
})

test('startCombo.boundInstanceId 是别的任务的开发实例 → invalid_input', async () => {
  const { h, bDispatch } = await twoTasks()
  try {
    const bound = bDispatch.behavior_combo_instance_id
    assert.ok(bound !== undefined)
    const r = await h.dispatch.capability.proposeForCapability({
      capabilityId: 'evidence', requestId: 'x-6', roomId: h.room.room_id, comboRef: CLAUDE.comboRef, behavior: 'implement', instruction: '为主张设计验证', startCombo: { comboId: 'verify', boundInstanceId: bound },
    })
    assert.ok(isInvalid(r), JSON.stringify(r))
    assert.equal(capabilityRecs(h).length, 0)
  } finally { await h.f.close() }
})

test('amendProposed：推荐不属于调用方给的任务 → invalid_input，finding_brief 不变', async () => {
  const { h, b } = await twoTasks()
  try {
    const rec = await h.dispatch.capability.proposeForCapability({ capabilityId: 'evidence', requestId: 'x-7', roomId: h.room.room_id, comboRef: CLAUDE.comboRef, behavior: 'implement', instruction: 'i' })
    assert.ok(!('ok' in rec), JSON.stringify(rec))
    const r = await h.dispatch.capability.amendProposed({ taskId: b.task.task_id, dispatchId: rec.dispatch_id, findingBrief: { ids: ['fnd_9'], text: 'fnd_9 [major] a.ts 问题' } })
    assert.ok(isInvalid(r), JSON.stringify(r))
    assert.equal(h.f.store.get('dispatches', rec.dispatch_id)?.finding_brief, undefined)
    const ok = await h.dispatch.capability.amendProposed({ taskId: h.task.task_id, dispatchId: rec.dispatch_id, findingBrief: { ids: ['fnd_9'], text: 'fnd_9 [major] a.ts 问题' } })
    assert.ok(!('ok' in ok), JSON.stringify(ok))
    assert.deepEqual(ok.finding_brief?.ids, ['fnd_9'])
  } finally { await h.f.close() }
})

test('reportAcceptance：coveredDispatchIds 含别的任务的派工 → invalid_input，不写上报、不改那边的采纳', async () => {
  const { h, bDispatch } = await twoTasks()
  try {
    const before = h.f.store.get('dispatches', bDispatch.dispatch_id)?.adoption
    const r = await h.dispatch.capability.reportAcceptance({ capabilityId: 'evidence', taskId: h.task.task_id, verdict: 'accepted', coveredDispatchIds: [bDispatch.dispatch_id], sourceAcceptanceId: 'acc-1' })
    assert.ok(isInvalid(r), JSON.stringify(r))
    assert.equal(h.f.store.list('acceptance_reports').length, 0)
    assert.equal(h.f.store.get('dispatches', bDispatch.dispatch_id)?.adoption, before)
    const missing = await h.dispatch.capability.reportAcceptance({ capabilityId: 'evidence', taskId: h.task.task_id, verdict: 'accepted', coveredDispatchIds: ['dsp_nope'], sourceAcceptanceId: 'acc-2' })
    assert.ok(isInvalid(missing), JSON.stringify(missing))
  } finally { await h.f.close() }
})
