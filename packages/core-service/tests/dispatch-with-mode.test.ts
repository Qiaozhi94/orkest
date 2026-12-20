/**
 * F004 T012：`send` 接受工作模式与派工入参（spec IR-002 / FR-001 / DR-001 / DR-005、AC-001；design §5 S0–S4）。
 *
 * - 缺省模式按 Q-004：该 Task（无 Task 时该 Room）的第一次派工「规划」，其余「实现」，记 mode_source = default；
 * - mode / mode_source / context_policy（含覆盖）/ subject_dispatch_id / paste_marks 在 S4 随 pending_start 写入（DOC-024）；
 * - 验证 / 并行调研在 S0 把目标映射为编号成员，排在在飞分流之前：@ 一个在飞且可引导的成员也不会变成引导（DOC-017）；
 * - 编号成员在撤销、重启对账判 start_interrupted 时置 left（DOC-032）；对账按 intent 重放建出同一个编号成员。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { defaultMemberIdOf, dispatchIdOf, executionIdOf, messageIdOf, numberedMemberIdOf, reviewerMemberIdOf, sendOperationIdOf } from '@qiaozhi/orkest-core-domain'
import type { Dispatch } from '@qiaozhi/orkest-core-domain'

import type { SendInput, SendResult } from '../src/logic.ts'
import { at, CLAUDE, CODEX, dispatchHarness } from './support/dispatch-harness.ts'
import { answered } from './support/mode-harness.ts'

type H = Awaited<ReturnType<typeof dispatchHarness>>

async function sendWith(h: H, clientMessageId: string, extra: Partial<SendInput>, refs: readonly string[] = [CODEX.comboRef]): Promise<SendResult> {
  return h.dispatch.send({ roomId: h.room.room_id, clientMessageId, body: `@成员 ${clientMessageId}`, mentions: refs.map(comboRef => ({ comboRef })), ...extra })
}

function only(r: SendResult): Dispatch {
  assert.ok(r.ok, r.ok ? '' : `${r.code}: ${r.message}`)
  assert.equal(r.dispatches.length, 1)
  return r.dispatches[0]!
}

test('缺省行为（F033 取代 Q-004）：没有进行中的行为组合实例 → 实现，mode_source = default；显式模式记 user；改模式不产生 overridden', async () => {
  const h = await dispatchHarness()
  try {
    const first = only(await sendWith(h, 'm-1', {}))
    assert.deepEqual([first.mode, first.mode_source, first.context_policy], ['implement', 'default', { mode: 'implement', mode_source: 'default', overridden: false }])
    await h.dispatch.cancelPendingStart(first.dispatch_id)
    const second = only(await sendWith(h, 'm-2', {}))
    assert.deepEqual([second.mode, second.mode_source], ['implement', 'default'], '撤销的派工不算实例成员：仍是实现')
    await h.dispatch.cancelPendingStart(second.dispatch_id)
    const chosen = only(await sendWith(h, 'm-3', { mode: 'discuss' }))
    assert.deepEqual([chosen.mode, chosen.mode_source, chosen.context_policy?.overridden], ['discuss', 'user', false])
  } finally { await h.f.close() }
})

test('入参在提交时随 pending_start 落盘：覆盖明细、被验证对象、粘贴标记；没有粘贴不写空数组', async () => {
  const h = await dispatchHarness()
  try {
    const d = only(await sendWith(h, 'm-1', {
      mode: 'verify', subjectDispatchId: 'dsp_impl', pasteMarks: [{ start: 1, end: 3 }],
      override: { removed: [{ kind: 'task', id: h.task.task_id }] },
    }))
    const stored = h.f.store.get('dispatches', d.dispatch_id)
    assert.equal(stored?.state, 'pending_start')
    assert.deepEqual(stored?.context_policy, {
      mode: 'verify', mode_source: 'user', overridden: true, override: { removed: [{ kind: 'task', id: h.task.task_id }], expanded: false }, direction: 'narrowed',
    })
    assert.equal(stored?.subject_dispatch_id, 'dsp_impl')
    assert.deepEqual(stored?.paste_marks, [{ start: 1, end: 3 }])
    const plain = only(await sendWith(h, 'm-2', { mode: 'plan', pasteMarks: [] }, [CLAUDE.comboRef]))
    assert.equal('paste_marks' in (h.f.store.get('dispatches', plain.dispatch_id) ?? {}), false)
    assert.equal('subject_dispatch_id' in (h.f.store.get('dispatches', plain.dispatch_id) ?? {}), false, '非验证模式不记被验证对象')
  } finally { await h.f.close() }
})

test('F062 验证 / 并行调研（映射为检视）：目标在提交时映射为专职检视成员，成员记录同一次提交建立，消息 mentions 存专职检视成员', async () => {
  const h = await dispatchHarness()
  try {
    for (const [id, mode, combo] of [['m-v', 'verify', CODEX.comboRef], ['m-r', 'research', CLAUDE.comboRef]] as const) {
      const d = only(await sendWith(h, id, { mode }, [combo]))
      const reviewer = reviewerMemberIdOf(h.room.room_id, combo)
      assert.equal(d.target_participant_id, reviewer, mode)
      assert.equal(d.dispatch_id, dispatchIdOf(h.room.room_id, id, reviewer), mode)
      assert.deepEqual([h.f.store.get('participants', reviewer)?.combo_ref, h.f.store.get('participants', reviewer)?.role, h.f.store.get('participants', reviewer)?.state], [combo, 'reviewer', 'active'], mode)
      assert.deepEqual(h.f.store.get('messages', messageIdOf(h.room.room_id, id))?.mentions, [reviewer], mode)
    }
    assert.equal(h.f.store.get('participants', defaultMemberIdOf(h.room.room_id, CODEX.comboRef)), undefined, '没 @ 过默认成员就不建默认成员')
  } finally { await h.f.close() }
})

test('按成员 id @ 默认成员并选验证：同样映射为该组合的专职检视成员（F062）', async () => {
  const h = await dispatchHarness()
  try {
    await h.dispatched('m-1', '@codex 实现')
    const member = defaultMemberIdOf(h.room.room_id, CODEX.comboRef)
    const r = await h.dispatch.send({ roomId: h.room.room_id, clientMessageId: 'm-2', body: '@codex 验证', mentions: [{ participantId: member }], mode: 'verify' })
    assert.equal(only(r).target_participant_id, reviewerMemberIdOf(h.room.room_id, CODEX.comboRef))
  } finally { await h.f.close() }
})

test('回归（DOC-017）：@ 一个 running 且支持引导的成员并选验证 → 新派工而不是 steer；不选验证时照旧引导', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { steer_followup: true })
    const { sessionId } = await h.dispatched('m-1', '@codex 实现')
    await h.emit(sessionId, { kind: 'text', delta: '正在写…', ...at() })
    const verify = await sendWith(h, 'm-2', { mode: 'verify' })
    assert.ok(verify.ok)
    assert.deepEqual([verify.dispatches.length, verify.steers.length, h.executors.calls.steer.length], [1, 0, 0])
    const steer = await sendWith(h, 'm-3', { mode: 'implement' })
    assert.ok(steer.ok)
    assert.deepEqual([steer.dispatches.length, steer.steers.length], [0, 1], '实现模式 @ 在飞成员仍是引导')
  } finally { await h.f.close() }
})

test('幂等重放：同一客户端消息 id 重发返回同一派工与同一编号成员；模式不同则按冲突拒绝', async () => {
  const h = await dispatchHarness()
  try {
    const a = only(await sendWith(h, 'm-1', { mode: 'verify' }))
    const b = only(await sendWith(h, 'm-1', { mode: 'verify' }))
    assert.equal(b.dispatch_id, a.dispatch_id)
    assert.equal(h.f.store.list('participants').filter(p => p.kind === 'agent').length, 1)
    const conflict = await sendWith(h, 'm-1', { mode: 'research' })
    assert.deepEqual(conflict.ok ? 'ok' : conflict.code, 'idempotency_conflict')
  } finally { await h.f.close() }
})

test('启动窗口内撤销：一次性编号成员置 left；默认成员与 F062 专职检视成员保持 active', async () => {
  const h = await dispatchHarness()
  try {
    const impl = only(await sendWith(h, 'm-1', { mode: 'implement' }))
    await h.dispatch.cancelPendingStart(impl.dispatch_id)
    assert.equal(h.f.store.get('participants', impl.target_participant_id)?.state, 'active', '默认成员不因撤销离开')
    const verify = only(await sendWith(h, 'm-2', { mode: 'verify' }))
    await h.dispatch.cancelPendingStart(verify.dispatch_id)
    assert.equal(h.f.store.get('participants', verify.target_participant_id)?.state, 'active', '专职检视成员不因撤销离开')
    const exec = only(await sendWith(h, 'm-3', { mode: 'execute' }))
    await h.dispatch.cancelPendingStart(exec.dispatch_id)
    const member = h.f.store.get('participants', exec.target_participant_id)
    assert.deepEqual([member?.state, typeof member?.left_at], ['left', 'string'])
  } finally { await h.f.close() }
})

test('重启对账：窗口内崩溃的一次性编号成员派工置 left，专职检视成员保持 active；已交付成员不受影响', async () => {
  const h = await dispatchHarness()
  const impl = await answered(h, 'm-0', 'implement', '写好了。')
  const delivered = only(await sendWith(h, 'm-1', { mode: 'verify', subjectDispatchId: impl.dispatch_id }, [CLAUDE.comboRef]))
  await h.elapse()
  assert.ok(h.f.store.get('executions', executionIdOf(delivered.dispatch_id)))
  const pendingVerify = only(await sendWith(h, 'm-2', { mode: 'verify' }))
  const pendingExec = only(await sendWith(h, 'm-3', { mode: 'execute' }))
  const r = await h.restart()
  try {
    assert.deepEqual([r.f.store.get('dispatches', pendingVerify.dispatch_id)?.state, r.f.store.get('dispatches', pendingVerify.dispatch_id)?.failure_code], ['failed', 'start_interrupted'])
    assert.equal(r.f.store.get('participants', pendingVerify.target_participant_id)?.state, 'active', '专职检视成员保持 active')
    assert.equal(r.f.store.get('participants', pendingExec.target_participant_id)?.state, 'left', '一次性编号成员置 left')
    assert.equal(r.f.store.get('participants', delivered.target_participant_id)?.state, 'active')
  } finally { await r.f.close() }
})

test('重启对账：S1 之后崩溃的验证派工按 intent 重放——建出同一个编号成员（不是默认成员）、派工带模式并 start_interrupted、成员置 left', async () => {
  const h = await dispatchHarness()
  const msgId = messageIdOf(h.room.room_id, 'm-1')
  const numbered = numberedMemberIdOf(h.room.room_id, CODEX.comboRef, msgId)
  const dsp = dispatchIdOf(h.room.room_id, 'm-1', numbered)
  const policy = { mode: 'verify', mode_source: 'user', overridden: false } as const
  await h.f.operations.begin({
    operation_id: sendOperationIdOf(h.room.room_id, 'm-1'), kind: 'send', room_id: h.room.room_id, message_id: msgId,
    intent: {
      fingerprint: 'fp', body: '@codex 验证',
      dispatchFields: { mode: 'verify', mode_source: 'user', context_policy: policy, subject_dispatch_id: 'dsp_impl' },
      targets: [{ participantId: numbered, action: 'dispatch', dispatchId: dsp, comboRef: CODEX.comboRef, member: 'numbered', comboSnapshot: { executor_id: 'codex', model: 'gpt-5-codex', combo_ref: CODEX.comboRef, combo_label: CODEX.comboLabel } }],
    },
  }, h.f.now())
  const r = await h.restart()
  try {
    assert.equal(r.f.store.get('participants', defaultMemberIdOf(h.room.room_id, CODEX.comboRef)), undefined, '不建默认成员')
    assert.deepEqual([r.f.store.get('participants', numbered)?.combo_ref, r.f.store.get('participants', numbered)?.state], [CODEX.comboRef, 'left'])
    const d = r.f.store.get('dispatches', dsp)
    assert.deepEqual([d?.state, d?.failure_code, d?.mode, d?.subject_dispatch_id, d?.context_policy], ['failed', 'start_interrupted', 'verify', 'dsp_impl', policy])
  } finally { await r.f.close() }
})

test('F004-CODE-003：F004 入参在 S0 按词表校验——不合法整条拒绝（invalid_input），不写任何记录；之后重启对账照常', async () => {
  const h = await dispatchHarness()
  const bad: Partial<SendInput>[] = [
    { mode: 'bogus' as never },
    { mode: 'plan', modeSource: 'coordinator' as never },
    // F033 追加了 file 类来源（检视对象为文件路径），词表外的值换一个
    { mode: 'discuss', override: { removed: [{ kind: 'blob' as never, id: 'x' }] } },
    { mode: 'verify', subjectPaths: [''] },
    { mode: 'discuss', override: { removed: [{ kind: 'answer', id: '' }] } },
    { mode: 'discuss', override: { expanded: 'yes' as never } },
    { mode: 'verify', subjectDispatchId: '' },
    { mode: 'plan', pasteMarks: [{ start: 3, end: 2 }] },
    { mode: 'plan', pasteMarks: [{ start: 0, end: 999 }] },
    { mode: 'plan', pasteMarks: [{ start: 0.5, end: 2 }] },
  ]
  for (const [i, extra] of bad.entries()) {
    const r = await sendWith(h, `m-${i}`, extra)
    assert.equal(r.ok ? 'ok' : r.code, 'invalid_input', JSON.stringify(extra))
  }
  assert.deepEqual(['operations', 'messages', 'dispatches'].map(t => h.f.store.list(t as 'dispatches').length), [0, 0, 0], '什么都不写')
  const r = await h.restart()
  try {
    assert.deepEqual(r.summary.conclusions, [], '没有留下会让对账失败的 intent')
    const ok = await r.dispatch.send({ roomId: h.room.room_id, clientMessageId: 'm-ok', body: '@成员 ok', mentions: [{ comboRef: CODEX.comboRef }], mode: 'plan' })
    assert.ok(ok.ok)
  } finally { await r.f.close() }
})

test('F004-CODE-007：幂等指纹含覆盖与粘贴标记——同一客户端消息 id 改了覆盖或粘贴标记按冲突拒绝，不静默拿回旧派工', async () => {
  const h = await dispatchHarness()
  try {
    const base = { mode: 'discuss' as const, override: { removed: [{ kind: 'task' as const, id: h.task.task_id }] }, pasteMarks: [{ start: 0, end: 3 }] }
    const a = only(await sendWith(h, 'm-1', base))
    assert.equal(only(await sendWith(h, 'm-1', base)).dispatch_id, a.dispatch_id, '完全相同的重试拿回同一派工')
    for (const changed of [{ ...base, override: { expanded: true } }, { ...base, pasteMarks: [{ start: 1, end: 3 }] }, { mode: 'discuss' as const }]) {
      const r = await sendWith(h, 'm-1', changed)
      assert.equal(r.ok ? 'ok' : r.code, 'idempotency_conflict', JSON.stringify(changed))
    }
  } finally { await h.f.close() }
})

test('F056-CODE-009：幂等指纹含 comboInstanceId / recommendationId / dropFindingBrief——同键改新开实例或改材料必须返回 idempotency_conflict', async () => {
  const h = await dispatchHarness()
  try {
    const base = { mode: 'implement' as const }
    const first = only(await sendWith(h, 'm-inst-1', base))
    assert.equal(only(await sendWith(h, 'm-inst-1', base)).dispatch_id, first.dispatch_id, '原样重试返回原派工')

    const toNew = await sendWith(h, 'm-inst-1', { ...base, comboInstanceId: 'new' })
    assert.equal(toNew.ok ? 'ok' : toNew.code, 'idempotency_conflict', '同键由默认改为 comboInstanceId:new 必须按冲突拒绝')

    const toOtherRec = await sendWith(h, 'm-inst-1', { ...base, recommendationId: 'dsp_other' })
    assert.equal(toOtherRec.ok ? 'ok' : toOtherRec.code, 'idempotency_conflict', '同键改换 recommendationId 必须按冲突拒绝')

    const toDrop = await sendWith(h, 'm-inst-1', { ...base, dropFindingBrief: true })
    assert.equal(toDrop.ok ? 'ok' : toDrop.code, 'idempotency_conflict', '同键改换 dropFindingBrief 必须按冲突拒绝')
  } finally { await h.f.close() }
})
