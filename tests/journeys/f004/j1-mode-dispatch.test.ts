/**
 * T101 [TEST] · 旅程 J1：按工作类型选择这次派工能看到什么（spec US-001.1–.3；FR-002 续派增量；AC-001 / AC-002 / AC-004）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  CLAUDE, CODEX, createJourneyHarness, messageIdOfBody, openTaskRoom, promptOf, refsOf, reload, send, sendAndDeliver, sendDeliverAndAnswer, taskMaterialOf,
} from './helpers.ts'

const GOAL = '补全 README 的安装段'
const PLAN = '计划：先写前置依赖，再写 pnpm 安装步骤，最后写验证命令。'
const IMPLEMENTATION_TALK = '实现时注意：Windows 路径要用反斜杠，别忘了 corepack enable。'

test('J1.1 实现模式：下发目标 + 计划 + 历史，每项带 typed ref（F033：「计划」只来自历史规划派工）', async () => {
  const h = await createJourneyHarness()
  try {
    const { task, room } = await openTaskRoom(h, GOAL)
    // F033：规划不再新派（显式 plan 映射为实现）；这里构造一条升级前的历史规划派工（mode = plan 原样留在记录里，不回填、不改写）。
    const planned = await sendDeliverAndAnswer(h, { roomId: room.room_id, clientMessageId: 'm-1', body: '@codex 先出个计划', mentions: [CODEX], mode: 'plan' }, PLAN)
    assert.equal(planned.mode, 'implement', '新派工只写新行为')
    const plan = { ...planned, mode: 'plan' as const }
    await h.raw.store.put('dispatches', plan)
    const impl = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'm-2', body: '@claude 按计划实现', mentions: [CLAUDE], mode: 'implement' })

    const prompt = promptOf(h, impl.dispatch_id)
    assert.ok(prompt.includes(GOAL), '目标')
    assert.ok(prompt.includes(PLAN), '计划 = 最近一次已结算规划派工的回答')
    assert.ok(prompt.includes('@codex 先出个计划'), '历史 = 触发消息之前的用户消息')
    assert.ok(prompt.includes('@claude 按计划实现'), '指令')

    assert.deepEqual(refsOf(impl, 'goal').map(r => [r.kind, r.id]), [['task', task.task_id]])
    assert.deepEqual(refsOf(impl, 'plan').map(r => [r.kind, r.id]), [['answer', plan.dispatch_id]])
    assert.deepEqual(refsOf(impl, 'history').map(r => [r.kind, r.id]), [['message', messageIdOfBody(h, room, '@codex 先出个计划')]])
    assert.deepEqual(refsOf(impl, 'instruction').map(r => r.kind), ['instruction'])
    for (const r of refsOf(impl)) assert.ok(r.id.length > 0 && r.delivery === 'rendered', `新会话全部 rendered：${JSON.stringify(r)}`)
  } finally { await h.close() }
})

test('J1.2 验证模式：只下发完成要求与被验证派工的回答，不含实现过程的用户消息', async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h, GOAL)
    const impl = await sendDeliverAndAnswer(h, { roomId: room.room_id, clientMessageId: 'm-1', body: `@codex 实现。${IMPLEMENTATION_TALK}`, mentions: [CODEX], mode: 'implement' }, '已写好安装段，共三步。')
    const verify = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'm-2', body: '@claude 验证安装段', mentions: [CLAUDE], mode: 'verify', subjectDispatchId: impl.dispatch_id })

    const prompt = promptOf(h, verify.dispatch_id)
    assert.ok(prompt.includes(GOAL), '完成要求 = 任务目标')
    assert.ok(prompt.includes('已写好安装段，共三步。'), '结果 = 被验证派工的回答')
    assert.equal(prompt.includes(IMPLEMENTATION_TALK), false, '实现过程的用户消息不下发给验证者')
    assert.deepEqual(refsOf(verify, 'history'), [])
    assert.deepEqual(refsOf(verify, 'result').map(r => [r.kind, r.id]), [['answer', impl.dispatch_id]])
  } finally { await h.close() }
})

test('J1.3 默认行为（F033 取代 Q-004）：没有进行中的实例 → 实现；开发实例里实现结算后 → 检视；记 mode_source = default；改行为记 user 且不产生 overridden', async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h, GOAL)
    const first = await sendDeliverAndAnswer(h, { roomId: room.room_id, clientMessageId: 'm-1', body: '@codex 看看怎么做', mentions: [CODEX] }, '先实现。')
    assert.deepEqual([first.mode, first.mode_source, first.context_policy?.overridden], ['implement', 'default', false])
    const second = await send(h, { roomId: room.room_id, clientMessageId: 'm-2', body: '@codex 检视一下', mentions: [CODEX] })
    assert.deepEqual([second.mode, second.mode_source], ['verify', 'default'])
    const chosen = await send(h, { roomId: room.room_id, clientMessageId: 'm-3', body: '@claude 聊聊方案', mentions: [CLAUDE], mode: 'discuss' })
    assert.deepEqual([chosen.mode, chosen.mode_source, chosen.context_policy?.overridden], ['discuss', 'user', false])
  } finally { await h.close() }
})

test('J1.4 续派只下发增量：会话里已有的来源记 in_session，context_sources 等于 rendered 项', async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h, GOAL)
    const first = await sendDeliverAndAnswer(h, { roomId: room.room_id, clientMessageId: 'm-1', body: '@codex 写安装段', mentions: [CODEX], mode: 'implement' }, '写好了。')
    await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'm-2', body: '@claude 补充：要支持 Node 22。', mentions: [CLAUDE], mode: 'discuss' })
    const second = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'm-3', body: '@codex 再加卸载段', mentions: [CODEX], mode: 'implement' })

    assert.equal(h.executor.calls.continue.length, 1, '续用同一会话')
    const prompt = taskMaterialOf(promptOf(h, second.dispatch_id))
    assert.ok(prompt.includes('补充：要支持 Node 22。'), '上次交付之后的新消息')
    assert.equal(prompt.includes(GOAL), false, '目标已在会话中')
    assert.equal(prompt.includes('@codex 写安装段'), false, '上次的触发消息已在会话中')
    assert.equal(prompt.includes('写好了。'), false, '该会话自己的回答不重复下发')

    const firstTrigger = messageIdOfBody(h, room, '@codex 写安装段')
    assert.equal(refsOf(second).find(r => r.id === firstTrigger)?.delivery, 'in_session')
    assert.equal(refsOf(second, 'result').find(r => r.id === first.dispatch_id)?.delivery, 'in_session')
    const rendered = refsOf(second).filter(r => r.delivery === 'rendered').map(r => r.id)
    assert.deepEqual([...reload(h, second.dispatch_id).context_sources], rendered)
  } finally { await h.close() }
})
