/**
 * T101 [TEST] · 旅程 J1：成员建议 → 确认派出（spec US-001 / US-002；AC-002 / AC-003 / AC-005）。
 *
 * 指令里不提 `handoff`：成员靠协作元信息块里的提示知道要给建议；推荐在派工结束时落 `proposed`、用户下一条消息之前可见；
 * 原样确认 / 修改后确认 / 拒绝 / 过期 / 目标在飞被拒；确认后同一成员再派一次仍续用会话（DOC-050）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  answerAndSettle, attentionOf, CLAUDE, CLAUDE_REF, CODEX, CODEX_REF, coordinatorOf, createJourneyHarness, executionOf, handoff, isRejected,
  onlyRecommendation, openTaskRoom, promptOf, reload, send, sendAndDeliver, sendDeliverAndAnswer, settleWhileIntakeHeld,
} from './helpers.ts'

const GOAL = '补全 README 的安装段'

test('J1.1 指令不提 handoff：成员给出建议，派工结束时推荐已落 proposed、提醒可见、目标是以推荐为来源的新成员', async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h, GOAL)
    const impl = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'm-1', body: '@codex 实现安装段', mentions: [CODEX], mode: 'implement' })
    assert.equal(impl.instruction.includes('handoff'), false)
    assert.match(promptOf(h, impl.dispatch_id), /handoff/u, '协作元信息块里的提示原文实际下发')
    const verdict = await handoff(h, impl.dispatch_id, { action: 'next_member', instruction: '给下一位成员的信息', combo_ref: CLAUDE_REF, mode: 'verify', reason: '需要独立验证' })
    assert.equal(verdict.ok, true)
    assert.equal(h.raw.store.list('dispatches').length, 1, '调用时只记建议、不落派工')
    await answerAndSettle(h, impl.dispatch_id, '写好了三步。')

    const rec = onlyRecommendation(h, impl.dispatch_id)
    assert.deepEqual([rec.state, (rec as { origin?: string }).origin, rec.mode], ['proposed', 'member_recommended', 'verify'])
    assert.notEqual(rec.target_participant_id, reload(h, impl.dispatch_id).target_participant_id, '验证推荐的目标是新成员')
    assert.equal(h.rooms.listParticipants(room.room_id).some(p => p.participant_id === rec.target_participant_id), false, '确认前不建成员')
    assert.ok(attentionOf(h, room.room_id).some(a => a.code === 'recommendation_pending' && a.ref.id === rec.dispatch_id))
    assert.ok(coordinatorOf(h).listPending(room.room_id).some(d => d.dispatch_id === rec.dispatch_id))
  } finally { await h.close() }
})

test('J1.2 原样确认：进入启动窗口并交付；被验证对象是父派工；mode_source = user、outcome = accepted_as_is', async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h, GOAL)
    const impl = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'm-1', body: '@codex 实现', mentions: [CODEX], mode: 'implement' })
    await handoff(h, impl.dispatch_id, { action: 'next_member', instruction: '给下一位成员的信息', combo_ref: CLAUDE_REF, mode: 'verify', reason: '验证' })
    await answerAndSettle(h, impl.dispatch_id, '安装段已写好。')
    const rec = onlyRecommendation(h, impl.dispatch_id)
    const confirmed = await coordinatorOf(h).confirm(rec.dispatch_id, { idempotencyKey: 'c-1' })
    assert.ok(!isRejected(confirmed))
    await h.elapseStartWindow()
    const delivered = reload(h, rec.dispatch_id) as typeof rec & { mode_source?: string; independence?: { subjectDispatchId?: string } }
    assert.deepEqual([delivered.state, delivered.recommendation_outcome, delivered.mode_source], ['submitted', 'accepted_as_is', 'user'])
    assert.equal(delivered.independence?.subjectDispatchId, impl.dispatch_id)
    assert.ok(promptOf(h, rec.dispatch_id).includes('安装段已写好。'))
    assert.ok(h.rooms.listParticipants(room.room_id).some(p => p.participant_id === rec.target_participant_id), '确认时建成员')
  } finally { await h.close() }
})

test('J1.3 修改后确认 / 拒绝 / 过期：outcome 各自落盘，modified_from 记原推荐', async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h, GOAL)
    const recFor = async (id: string) => {
      const d = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: id, body: `@codex 实现 ${id}`, mentions: [CODEX], mode: 'implement' })
      await handoff(h, d.dispatch_id, { action: 'next_member', instruction: '给下一位成员的信息', combo_ref: CLAUDE_REF, mode: 'verify', reason: 'r' })
      await answerAndSettle(h, d.dispatch_id, `完成 ${id}`)
      return onlyRecommendation(h, d.dispatch_id)
    }
    const modified = await recFor('m-1')
    const out = await coordinatorOf(h).confirmModified(modified.dispatch_id, { mode: 'discuss', instruction: '先聊聊', idempotencyKey: 'cm' })
    assert.ok(!isRejected(out))
    const after = reload(h, modified.dispatch_id) as typeof modified & { recommendation?: { modified_from?: { mode?: string } } }
    assert.equal(after.recommendation_outcome, 'accepted_modified')
    assert.equal(after.recommendation?.modified_from?.mode, 'verify')

    const rejected = await recFor('m-2')
    await coordinatorOf(h).reject(rejected.dispatch_id)
    assert.deepEqual([reload(h, rejected.dispatch_id).state, (reload(h, rejected.dispatch_id) as typeof rejected).recommendation_outcome], ['cancelled', 'rejected'])

    const expiring = await recFor('m-3')
    await send(h, { roomId: room.room_id, clientMessageId: 'm-4', body: '@codex 换个思路', mentions: [CODEX], mode: 'implement' })
    await h.elapseStartWindow()
    assert.equal((reload(h, expiring.dispatch_id) as typeof expiring).recommendation_outcome, 'expired', '同一 Task 有别的派工提交即过期')
  } finally { await h.close() }
})

test('J1.4 目标成员在飞：确认被拒（member_in_flight），推荐保持 proposed', async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h, GOAL)
    // 目标成员（Claude 的默认成员）在推荐落下之前就已在执行——之后的新提交会让推荐过期，所以在飞必须先于推荐
    const busy = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'm-0', body: '@claude 查个问题', mentions: [CLAUDE], mode: 'discuss' })
    // F033：讨论之后交给实现在出边上（规划已并入实现，实现节点只允许交给检视）。
    const plan = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'm-1', body: '@codex 讨论方案', mentions: [CODEX], mode: 'discuss' })
    await handoff(h, plan.dispatch_id, { action: 'next_member', instruction: '给下一位成员的信息', combo_ref: CLAUDE_REF, mode: 'implement', reason: '接着实现' })
    await answerAndSettle(h, plan.dispatch_id, '计划如下。')
    const rec = onlyRecommendation(h, plan.dispatch_id)
    assert.equal(rec.target_participant_id, reload(h, busy.dispatch_id).target_participant_id)
    const refused = await coordinatorOf(h).confirm(rec.dispatch_id, { idempotencyKey: 'c' })
    assert.ok(isRejected(refused) && refused.code === 'member_in_flight', JSON.stringify(refused))
    assert.equal(reload(h, rec.dispatch_id).state, 'proposed')
  } finally { await h.close() }
})

test('J1.5 确认一条「实现」推荐并结算后，同一成员的下一次派工续用会话、不换新会话（DOC-050）', async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h, GOAL)
    // F033：讨论之后交给实现在出边上（规划已并入实现，实现节点只允许交给检视）。
    const plan = await sendDeliverAndAnswer(h, { roomId: room.room_id, clientMessageId: 'm-1', body: '@codex 讨论方案', mentions: [CODEX], mode: 'discuss' }, '计划。')
    const planExec = executionOf(h, plan.dispatch_id)
    // 派工结算后才给建议不合法（建议只在执行期间收），这里改为在一条新派工里给建议。
    const again = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'm-2', body: '@codex 细化方案', mentions: [CODEX], mode: 'discuss' })
    await handoff(h, again.dispatch_id, { action: 'next_member', instruction: '给下一位成员的信息', combo_ref: CODEX_REF, mode: 'implement', reason: '可以动手了' })
    await answerAndSettle(h, again.dispatch_id, '细化好了。')
    const rec = onlyRecommendation(h, again.dispatch_id)
    await coordinatorOf(h).confirm(rec.dispatch_id, { idempotencyKey: 'c' })
    await h.elapseStartWindow()
    await answerAndSettle(h, rec.dispatch_id, '实现完成。')
    const next = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'm-3', body: '@codex 补一个 Windows 说明', mentions: [CODEX], mode: 'implement' })
    assert.equal(executionOf(h, next.dispatch_id).executor_session_id, planExec.executor_session_id, '续用同一会话')
    assert.equal(h.executor.calls.continue.some(c => c.executionId === executionOf(h, next.dispatch_id).execution_id), true)
  } finally { await h.close() }
})

test('J1.6 旁路（observed）handoff 还在探测额度时派工就结算了 → 落推荐等这次受理处理完，推荐照常落下（生产装配，F005-CODE-008 / 027）', async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h, GOAL)
    const impl = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'm-1', body: '@codex 实现安装段', mentions: [CODEX], mode: 'implement' })
    const release = h.raw.holdNextFacts()
    const intake = handoff(h, impl.dispatch_id, { action: 'next_member', instruction: '给下一位成员的信息', combo_ref: CLAUDE_REF, mode: 'verify', reason: '需要独立验证' }, 'observed')
    await settleWhileIntakeHeld(h, impl.dispatch_id, '写好了三步。')
    release()
    await intake
    await h.raw.dispatch.idle()
    assert.equal(onlyRecommendation(h, impl.dispatch_id).state, 'proposed', '不用等重启补发')
  } finally { await h.close() }
})
