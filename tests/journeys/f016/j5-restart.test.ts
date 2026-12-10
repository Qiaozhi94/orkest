/**
 * F016 T105 [TEST] 旅程 J5 崩溃与重启（`NFR-002`, `AC-007`, `AC-012`, `AC-013`）：事件只作通知，漏掉的都由启动对账补、且不重复——
 * 带 `finding_brief` 的派工 `submitted` 后、插件写 `sent` 前宿主退出 → 重启补写；执行派工结算后、命令核对前宿主退出 → 重启补核对；
 * `node_outcome` 已写而推荐未落时重启补落；`handoff.evidence` 在插件停用期间产生 → 重装后补处理。
 * 「宿主在插件处理前退出」用「插件停用（不收事件）→ 重启」模拟：效果相同（插件没处理、Core 记录已落）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { executionIdOf } from '@qiaozhi/orkest-core-domain'

import { answerAndSettle, CODEX, CLAUDE, openTaskRoom, reload, sendAndDeliver } from '../f004/helpers.ts'
import { CODEX_REF } from '../f005/helpers.ts'
import { CMD_E2E, CMD_UNIT, callHandoff, checkOf, childOf, ok, run, runExecute, toExecute } from './flow.ts'
import { createEvidenceJourney } from './harness.ts'

test('J5：带 Finding 的派工提交后插件没写 sent → 重启补写，再重启不重复', async () => {
  let j = await createEvidenceJourney()
  try {
    const { room } = await openTaskRoom(j.h, '计数器')
    const impl = await sendAndDeliver(j.h, { roomId: room.room_id, clientMessageId: 'impl', body: '@codex 实现', mentions: [CODEX], mode: 'implement' })
    await answerAndSettle(j.h, impl.dispatch_id, '已实现。')
    const review = await sendAndDeliver(j.h, { roomId: room.room_id, clientMessageId: 'rv', body: '@claude 检视', mentions: [CLAUDE], mode: 'verify', subjectDispatchId: impl.dispatch_id })
    await callHandoff(j, review.dispatch_id, { action: 'next_member', combo_ref: CODEX_REF, mode: 'implement', instruction: '改', reason: '不通过', evidence: { findings: [{ severity: 'major', body: '计数丢失' }] } })
    await answerAndSettle(j.h, review.dispatch_id, '不通过。')
    await j.settle()
    const rec = childOf(j, review.dispatch_id)
    assert.equal(rec?.finding_brief?.ids.length, 1, 'fail 边推荐已补附 Finding')
    await j.disable()
    ok(await j.h.raw.coordinator.confirm(rec!.dispatch_id, { idempotencyKey: 'confirm' }))
    await j.h.elapseStartWindow()
    assert.equal(reload(j.h, rec!.dispatch_id).state, 'submitted')
    const sent = () => j.rt.store.list('finding_events').filter(e => e.type === 'sent').length
    assert.equal(sent(), 0, '插件没处理')
    j = await j.restart()
    assert.equal(sent(), 1, '重启补写')
    j = await j.restart()
    assert.equal(sent(), 1, '不重复')
  } finally { await j.close() }
})

test('J5：执行派工结算后插件没核对 → 重启补核对并推进；再重启不重复', async () => {
  let j = await createEvidenceJourney()
  try {
    const { execute } = await toExecute(j)
    await j.disable()
    await runExecute(j, execute, [run(CMD_UNIT, 0), run(CMD_E2E, 0)], { action: 'done', reason: '全过' })
    assert.equal(checkOf(j, execute), undefined, '插件没核对')
    assert.equal(reload(j.h, execute.dispatch_id).node_outcome, undefined)
    j = await j.restart()
    assert.equal(checkOf(j, execute)?.verdict, 'pass', '重启补核对')
    assert.equal(reload(j.h, execute.dispatch_id).node_outcome?.outcome, 'pass')
    const checkedAt = checkOf(j, execute)?.checked_at
    j = await j.restart()
    assert.equal(checkOf(j, execute)?.checked_at, checkedAt, '不重复核对')
  } finally { await j.close() }
})

test('J5：node_outcome 已写而推荐未落 → 重启补落（指向绑定开发实例的实现），再重启不重复', async () => {
  let j = await createEvidenceJourney()
  try {
    const { execute, devInstance } = await toExecute(j)
    await j.disable()
    await runExecute(j, execute, [run(CMD_UNIT, 0), run(CMD_E2E, 3)], { action: 'done', reason: '有失败', evidence: { failure_class: { class: 'impl_error', reason: '计时没生效' } } })
    // 模拟「先写结果、再落推荐」之间崩溃：结果已在派工上，推荐还没有。
    const settled = reload(j.h, execute.dispatch_id)
    await j.h.raw.store.put('dispatches', { ...settled, node_outcome: { outcome: 'impl_error', source: 'evidence_check', check_ref: `check:${executionIdOf(execute.dispatch_id)}`, recorded_at: settled.settled_at ?? settled.created_at } })
    assert.equal(childOf(j, execute.dispatch_id), undefined)
    j = await j.restart()
    const rec = childOf(j, execute.dispatch_id)
    assert.deepEqual([rec?.mode, rec?.behavior_combo_instance_id], ['implement', devInstance], '重启补落')
    j = await j.restart()
    assert.equal(j.h.raw.store.list('dispatches').filter(d => d.parent_dispatch_id === execute.dispatch_id).length, 1, '不重复')
  } finally { await j.close() }
})

test('J5：handoff.evidence 在插件停用期间产生 → 重新启用后补处理，再启用不重复', async () => {
  const j = await createEvidenceJourney()
  try {
    const { task, room } = await openTaskRoom(j.h, '锁定')
    const A = ok(await j.evidence.createClaim({ taskId: task.task_id, text: '三次锁定', requestId: 'a' }))
    const impl = await sendAndDeliver(j.h, { roomId: room.room_id, clientMessageId: 'impl', body: '@codex 实现', mentions: [CODEX], mode: 'implement' })
    await answerAndSettle(j.h, impl.dispatch_id, '已实现。')
    await j.disable()
    const review = await sendAndDeliver(j.h, { roomId: room.room_id, clientMessageId: 'rv', body: '@claude 检视', mentions: [CLAUDE], mode: 'verify', subjectDispatchId: impl.dispatch_id })
    await callHandoff(j, review.dispatch_id, { action: 'done', reason: '通过', evidence: { claim_results: [{ claim_id: A.id, rev: 1, result: 'pass' }] } })
    await answerAndSettle(j.h, review.dispatch_id, '通过。')
    await j.settle()
    const links = () => j.rt.store.list('evidence_links').filter(l => l.claim_id === A.id).length
    assert.equal(links(), 0, '停用期间不处理')
    await j.enable()
    assert.equal(links(), 1, '补处理')
    await j.enable()
    assert.equal(links(), 1, '不重复')
  } finally { await j.close() }
})
