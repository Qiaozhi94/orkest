/**
 * F011 T102 [TEST] 旅程 J2（`US-004`、`AC-008`）：改目标 → 续派同一成员收到新目标；装配到渲染之间改目标不串版本。
 *
 * 第 1 版目标下派过同一成员 → 改成第 2 版 → 续派同一成员：这次目标重新渲染（第 2 版），「这次给了它什么」按版本取到第 2 版正文 →
 * 再派另一位成员时，交付已开始（协作元信息还在取事实）之际改成第 3 版：这次交付仍是开始时冻结的第 2 版，不串版本。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { CLAUDE, CODEX, openTaskRoom, promptOf, reload, send, sendDeliverAndAnswer } from '../f004/helpers.ts'
import { createF011Journey, ok } from './harness.ts'

test('J2：改目标后续派同一成员收到新版本；交付途中再改不串版本', async () => {
  const j = await createF011Journey()
  try {
    const { h, tasks, projection } = j
    const { task, room } = await openTaskRoom(h, '第一版目标：补全安装段')
    const d1 = await sendDeliverAndAnswer(h, { roomId: room.room_id, clientMessageId: 'm-1', body: '@codex 写安装段', mentions: [CODEX], mode: 'implement' }, '写好了。')
    assert.deepEqual(d1.context_refs?.find(r => r.kind === 'task')?.revision, 1)

    ok(await tasks.setGoal(task.task_id, '第二版目标：安装段加上 Windows', 1))
    const d2 = await sendDeliverAndAnswer(h, { roomId: room.room_id, clientMessageId: 'm-2', body: '@codex 按新目标补一下', mentions: [CODEX], mode: 'implement' }, '补好了。')
    assert.equal(d2.target_participant_id, d1.target_participant_id, '续派同一成员')
    const goalRef = d2.context_refs?.find(r => r.kind === 'task')
    assert.deepEqual([goalRef?.delivery, goalRef?.revision], ['rendered', 2], '只下发过旧版本 → 本次重新渲染新版本')
    assert.match(promptOf(h, d2.dispatch_id), /第二版目标/u)
    assert.equal(ok(projection.goalText(task.task_id, goalRef!.revision!)).goal, '第二版目标：安装段加上 Windows', '「这次给了它什么」按版本显示')

    // 交付途中改目标：协作元信息取事实挂起（已过首个临界段、目标已定版），此时改成第 3 版，再放行。
    const d3 = await send(h, { roomId: room.room_id, clientMessageId: 'm-3', body: '@claude 检查一遍', mentions: [CLAUDE], mode: 'implement' })
    const release = h.raw.holdNextFacts()
    const delivering = h.elapseStartWindow()
    await new Promise(r => setTimeout(r, 20))
    ok(await tasks.setGoal(task.task_id, '第三版目标：整个 README 重写', 2))
    release()
    await delivering
    const delivered = reload(h, d3.dispatch_id)
    assert.equal(delivered.context_refs?.find(r => r.kind === 'task')?.revision, 2)
    const prompt = promptOf(h, d3.dispatch_id)
    assert.match(prompt, /第二版目标/u)
    assert.doesNotMatch(prompt, /第三版目标/u)
  } finally { await j.close() }
})
