/**
 * T105 [TEST] · 旅程 J5：实现 → 验证 → 返工（spec SC-002；FR-009；AC-005 / AC-013）。
 * 含多派工批量场景：同一 Task 里两条实现并行、各自被验证与返工，判定互不串扰。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  answerAndSettle, CLAUDE, CODEX, createJourneyHarness, openTaskRoom, promptOf, refsOf, reload, send, sendAndDeliver, sendDeliverAndAnswer,
} from './helpers.ts'
import type { Mention } from '../f003/harness.ts'
import type { F004Dispatch, F004SendInput } from './helpers.ts'
import { CODEX_REF, handoff } from '../f005/helpers.ts'
import type { JourneyHarness } from '../f005/helpers.ts'

/**
 * F033：返工不再新派——「返工」= 开发里检视不通过（检视成员 handoff 交回实现）后再派实现给原作者；通过 = handoff done。
 */
async function reviewed(h: JourneyHarness, input: F004SendInput, verdict: 'fail' | 'pass', answer: string): Promise<F004Dispatch> {
  const v = await sendAndDeliver(h, input)
  const args = verdict === 'fail'
    ? { action: 'next_member' as const, combo_ref: CODEX_REF, mode: 'implement' as const, instruction: '按检视意见改', reason: '不通过' }
    : { action: 'done' as const, reason: '通过' }
  assert.equal((await handoff(h, v.dispatch_id, args)).ok, true)
  await answerAndSettle(h, v.dispatch_id, answer)
  return reload(h, v.dispatch_id)
}

const ZCODE: Mention = { comboRef: 'zcode/cli-login/glm-4.6/default' }
const IMPL_TALK = '实现要点：先改 package.json 的 engines，再补 README。'

test('J5.1 三段式（F033：检视不通过 → 回到实现）：检视段不含实现过程；回到实现拿到的结果与意见指向同一条实现；实现 reworked、检视 adopted', async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h)
    const impl = await sendDeliverAndAnswer(h, { roomId: room.room_id, clientMessageId: 'impl', body: `@codex 实现。${IMPL_TALK}`, mentions: [CODEX], mode: 'implement' }, '已改 engines 并补 README。')
    const verify = await reviewed(h, { roomId: room.room_id, clientMessageId: 'v', body: '@claude 验证', mentions: [CLAUDE], mode: 'verify', subjectDispatchId: impl.dispatch_id }, 'fail', '不通过：README 漏了 corepack enable。')
    assert.equal(promptOf(h, verify.dispatch_id).includes(IMPL_TALK), false, 'Core 下发给验证者的输入不含实现过程')

    const rework = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'rw', body: '@codex 按意见返工', mentions: [CODEX], mode: 'implement' })
    assert.ok(promptOf(h, rework.dispatch_id).includes('不通过：README 漏了 corepack enable。'), '验证意见下发给返工')
    assert.deepEqual(refsOf(rework, 'result').map(r => r.id), [impl.dispatch_id])
    assert.deepEqual(refsOf(rework, 'verdict').map(r => r.id), [verify.dispatch_id])
    assert.equal(reload(h, verify.dispatch_id).independence?.subjectDispatchId, impl.dispatch_id)

    assert.equal(reload(h, impl.dispatch_id).adoption, 'reworked')
    assert.equal(reload(h, verify.dispatch_id).adoption, 'adopted')
  } finally { await h.close() }
})

test('J5.2 用讨论模式追问不改变判定；验证对实现不算事件', async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h)
    const impl = await sendDeliverAndAnswer(h, { roomId: room.room_id, clientMessageId: 'impl', body: '@codex 实现', mentions: [CODEX], mode: 'implement' }, '写好了。')
    await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'q', body: '@codex 为什么这么写？', mentions: [CODEX], mode: 'discuss' })
    assert.equal(reload(h, impl.dispatch_id).adoption, 'pending', '讨论只是在问')
    await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'v', body: '@claude 验证', mentions: [CLAUDE], mode: 'verify', subjectDispatchId: impl.dispatch_id })
    assert.equal(reload(h, impl.dispatch_id).adoption, 'pending', '验证只是在检查')
  } finally { await h.close() }
})

test('J5.3 弹窗显式带的被验证对象，不被启动窗口内新结算的实现顶替', async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h)
    const first = await sendDeliverAndAnswer(h, { roomId: room.room_id, clientMessageId: 'impl-a', body: '@codex 实现 A', mentions: [CODEX], mode: 'implement' }, '方案 A 写好了。')
    const second = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'impl-b', body: '@claude 实现 B', mentions: [CLAUDE], mode: 'implement' })
    const verify = await send(h, { roomId: room.room_id, clientMessageId: 'v', body: '@zcode 验证 A', mentions: [ZCODE], mode: 'verify', subjectDispatchId: first.dispatch_id })
    assert.equal(verify.subject_dispatch_id, first.dispatch_id, '被验证对象在提交时落盘')
    await answerAndSettle(h, second.dispatch_id, '方案 B 写好了。')
    await h.elapseStartWindow()
    const delivered = reload(h, verify.dispatch_id)
    assert.deepEqual(refsOf(delivered, 'result').map(r => r.id), [first.dispatch_id])
    assert.ok(promptOf(h, verify.dispatch_id).includes('方案 A 写好了。'))
    assert.equal(promptOf(h, verify.dispatch_id).includes('方案 B 写好了。'), false)
  } finally { await h.close() }
})

test('J5.4 批量：两条并行实现各自被验证与返工，判定互不串扰；重启后重算与写入值一致', async () => {
  const h0 = await createJourneyHarness()
  let h = h0
  try {
    const { room } = await openTaskRoom(h)
    // 同一条消息 @ 两个成员 = 并行实现（同源派工互不算事件，FR-009）。
    const parallel = await h.dispatch.send({ roomId: room.room_id, clientMessageId: 'impl', body: '@codex @claude 各实现一版', mentions: [CODEX, CLAUDE], mode: 'implement' } as F004SendInput)
    assert.ok(parallel.ok && parallel.dispatches.length === 2)
    await h.elapseStartWindow()
    const [implA, implB] = parallel.dispatches.map(d => reload(h, d.dispatch_id)) as [F004Dispatch, F004Dispatch]
    await answerAndSettle(h, implA.dispatch_id, 'A 完成。')
    await answerAndSettle(h, implB.dispatch_id, 'B 完成。')
    // F016 T042：两个开发实例都在等检视——各自归入被检视实现所在的实例（输入框「归入」的选择）。
    const into = (d: F004Dispatch) => ({ comboInstanceId: (d as { behavior_combo_instance_id?: string }).behavior_combo_instance_id as string })
    const verifyA = await reviewed(h, { roomId: room.room_id, clientMessageId: 'v-a', body: '@zcode 验证 A', mentions: [ZCODE], mode: 'verify', subjectDispatchId: implA.dispatch_id, ...into(implA) } as F004SendInput, 'fail', 'A 不通过。')
    const verifyB = await reviewed(h, { roomId: room.room_id, clientMessageId: 'v-b', body: '@zcode 验证 B', mentions: [ZCODE], mode: 'verify', subjectDispatchId: implB.dispatch_id, ...into(implB) } as F004SendInput, 'pass', 'B 通过。')
    const reworkA = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'rw-a', body: '@codex 返工 A', mentions: [CODEX], mode: 'implement' })
    assert.deepEqual(refsOf(reworkA, 'result').map(r => r.id), [implA.dispatch_id])
    assert.deepEqual(refsOf(reworkA, 'verdict').map(r => r.id), [verifyA.dispatch_id], '只取验证 A 的意见，不串到 B')

    const judged = () => [implA, implB, verifyA, verifyB].map(d => reload(h, d.dispatch_id).adoption)
    // FR-009 逐条：implA 的首个决定性事件是针对它的返工 → reworked；implB 此后是两次验证（第 7 行跳过）与针对 A 的返工（第 8 行）→ adopted；
    // verifyA / verifyB 之间验证的不是同一条（第 4 行跳过），其后的返工 → adopted。
    const before = judged()
    assert.deepEqual(before, ['reworked', 'adopted', 'adopted', 'adopted'])

    h = await h.restart()
    assert.deepEqual(judged(), before, '重启后补跑的重算结果与写入值一致')
  } finally { await h.close() }
})
