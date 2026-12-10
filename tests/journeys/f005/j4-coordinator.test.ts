/**
 * T104 [TEST] · 旅程 J4：按需协调者（spec US-004；AC-006 / AC-007；FR-006 / FR-008）。
 *
 * 四种情形各 1 次、其余 0 次：并行组两成员分歧 → 调一次；一人建议其余 done → 合并、不调；用户询问 → 调；
 * 额度原因（被拒建议每条都带额度不可用码）→ 自动调一次；载体失败退化为提醒、不重试。CLI 封闭载体的真实行为由 T026 承担，
 * 这里只断言走的是 `runSealed`。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  answerAndSettle, attentionOf, CLAUDE, CLAUDE_REF, CODEX, CODEX_REF, coordinatorOf, createJourneyHarness, handoff, isRejected, llmOf, openTaskRoom, recommendationsOf, reload,
  executionOf, settleWhileIntakeHeld,
} from './helpers.ts'
import type { JourneyHarness } from './helpers.ts'

/**
 * 一条消息同时 @ 两个组合：并行组（group_id = 该消息）。F033：并行调研不再新派（显式 research 映射为检视、要求检视对象）；
 * 用讨论派——讨论节点的出边允许结束与交给任一行为，仲裁用例不受出边限制。
 */
async function parallel(h: JourneyHarness, roomId: string) {
  const r = await h.dispatch.send({ roomId, clientMessageId: 'group', body: '@codex @claude 各自讨论方案', mentions: [CODEX, CLAUDE], mode: 'discuss' } as never)
  if (!r.ok) throw new Error(r.message)
  await h.elapseStartWindow()
  return r.dispatches.map(d => reload(h, d.dispatch_id))
}

test('J4.1 并行组两种不同的非 done 建议 → 调一次协调者，推荐来自协调者、父派工为组内最早派工', async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h)
    llmOf(h).script({ action: 'next_member', instruction: '给下一位成员的信息', combo_ref: CODEX_REF, mode: 'implement', reason: '先实现方案 A', candidates: [CODEX_REF, CLAUDE_REF] })
    const [a, b] = await parallel(h, room.room_id)
    assert.ok(a && b)
    await handoff(h, a.dispatch_id, { action: 'next_member', instruction: '给下一位成员的信息', combo_ref: CODEX_REF, mode: 'implement', reason: 'A' })
    await handoff(h, b.dispatch_id, { action: 'next_member', instruction: '给下一位成员的信息', combo_ref: CLAUDE_REF, mode: 'plan', reason: 'B' })
    await answerAndSettle(h, a.dispatch_id, '方案 A')
    assert.equal(llmOf(h).calls.length, 0, '组内全部终态之前不仲裁')
    await answerAndSettle(h, b.dispatch_id, '方案 B')
    assert.equal(llmOf(h).calls.length, 1)
    const recs = [...recommendationsOf(h, a.dispatch_id), ...recommendationsOf(h, b.dispatch_id)]
    assert.equal(recs.length, 1)
    assert.equal((recs[0] as { origin?: string }).origin, 'coordinator_recommended')
    assert.equal((recs[0] as { parent_dispatch_id?: string }).parent_dispatch_id, a.dispatch_id, '父派工为组内最早的（settled）派工')
  } finally { await h.close() }
})

test('J4.2 一人建议、其余 done → 合并为一条推荐，不调协调者', async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h)
    const [a, b] = await parallel(h, room.room_id)
    assert.ok(a && b)
    await handoff(h, a.dispatch_id, { action: 'next_member', instruction: '给下一位成员的信息', combo_ref: CODEX_REF, mode: 'implement', reason: '可以实现' })
    await handoff(h, b.dispatch_id, { action: 'done', reason: '没有补充' })
    await answerAndSettle(h, a.dispatch_id, 'A')
    await answerAndSettle(h, b.dispatch_id, 'B')
    assert.equal(llmOf(h).calls.length, 0)
    assert.equal(recommendationsOf(h, a.dispatch_id).length, 1, '父派工为组内最早派工')
  } finally { await h.close() }
})

test('J4.3 用户询问 → 调一次（initiated_by = user）；额度原因 → 自动调一次；载体失败 → coordinator_failed，不重试', async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h)
    const d = await h.dispatch.send({ roomId: room.room_id, clientMessageId: 'm', body: '@codex 实现', mentions: [CODEX], mode: 'implement' } as never)
    if (!d.ok) throw new Error(d.message)
    await h.elapseStartWindow()
    const id = (d.dispatches[0] as { dispatch_id: string }).dispatch_id
    h.executor.setCapabilities('claude-code', { rate_limits: true } as never)
    h.executor.setRateLimits('claude-code', [{ label: '5h', usedPercent: 100, resetsAt: 1_790_000_600_000 }])
    const rejected = await handoff(h, id, { action: 'next_member', instruction: '给下一位成员的信息', combo_ref: CLAUDE_REF, mode: 'verify', reason: '验证' })
    assert.equal(rejected.ok, false, '额度不足：同轮被拒（quota_exhausted）')
    llmOf(h).script(undefined)
    await answerAndSettle(h, id, '完成。')
    assert.equal(llmOf(h).calls.length, 1, '情形 ④ 自动触发一次')
    assert.ok(attentionOf(h, room.room_id).some(a => a.code === 'coordinator_failed'), '没有工具调用 → 失败退化为提醒')

    llmOf(h).script({ action: 'done', reason: '无需下一步' })
    const asked = await coordinatorOf(h).askCoordinator(room.room_id, { reason: 'user_asked', about: id, idempotencyKey: 'ask-1' })
    assert.ok(!isRejected(asked))
    assert.deepEqual([asked.initiated_by, asked.outcome], ['user', 'no_next_step'])
    assert.equal(llmOf(h).calls.length, 2, '失败不自动重试；用户再请求才是新的一次')
  } finally { await h.close() }
})

test('J4.4 Room 指定 CLI 载体 → 经 runSealed 调用；dsh 原生不能作推荐目标', async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h)
    const set = await coordinatorOf(h).setRoomCarrier(room.room_id, CLAUDE_REF)
    assert.ok(!isRejected(set))
    const native = 'dsh-native/deepseek/deepseek-v4/'
    h.raw.executors.sealedScript = async request => {
      await request.onHostToolCall({ toolName: 'recommend', callSeq: 1, args: { action: 'next_member', instruction: '给下一位成员的信息', combo_ref: native, mode: 'implement', reason: '让原生模型来做' }, via: 'callback' })
      return { ended: 'completed' }
    }
    const call = await coordinatorOf(h).askCoordinator(room.room_id, { reason: 'user_asked', idempotencyKey: 'ask-cli' })
    assert.equal(h.raw.executors.sealedRuns.length, 1)
    assert.equal(llmOf(h).calls.length, 0)
    assert.ok(!isRejected(call))
    assert.equal(call.outcome, 'failed')
    assert.match(call.failure_reason ?? '', /combo_unknown/u, 'dsh 原生不在派工目标清单里，推荐它被拒')
    assert.equal(h.raw.store.list('dispatches').some(d => (d as { origin?: string }).origin === 'coordinator_recommended'), false)
  } finally { await h.close() }
})


test('J4.5 并行组：A 的旁路 handoff 还在探测额度、B 结算触发仲裁 → 仲裁等 A 的受理处理完，按完整建议集判冲突、不错合并 B 的建议（F005-CODE-023）', async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h)
    const [a, b] = await parallel(h, room.room_id)
    assert.ok(a && b)
    const release = h.raw.holdNextFacts()
    const intake = handoff(h, a.dispatch_id, { action: 'next_member', instruction: '给下一位成员的信息', combo_ref: CODEX_REF, mode: 'implement', reason: 'A' }, 'observed')
    await settleWhileIntakeHeld(h, a.dispatch_id, 'A')
    await h.raw.executors.hostToolRegistration!.onCall({ executionId: executionOf(h, b.dispatch_id).execution_id, toolName: 'handoff', callSeq: 1, args: { action: 'next_member', instruction: '给下一位成员的信息', combo_ref: CLAUDE_REF, mode: 'plan', reason: 'B' }, via: 'callback' })
    await settleWhileIntakeHeld(h, b.dispatch_id, 'B')
    // B 的终态钩子不等 A 的钩子：给它时间跑完（修复前它在这里按缺 A 的建议集落下合并推荐）。
    for (let i = 0; i < 50 && recommendationsOf(h, a.dispatch_id).length === 0; i++) await new Promise(resolve => { setTimeout(resolve, 4) })
    release()
    await intake
    await h.raw.dispatch.idle()
    assert.equal(recommendationsOf(h, a.dispatch_id).some(d => (d as { origin?: string }).origin === 'member_recommended'), false, '缺 A 的建议时误判为 K = 1 合并')
    assert.equal(llmOf(h).calls.length, 1, '两条不同的非 done 建议 → 冲突，调一次协调者')
  } finally { await h.close() }
})
