/**
 * T103 [TEST] · 旅程 J3：续派提醒（US-002；AC-010）。承接 T008（前提依赖 T006 的 delivery_unknown 结算）。
 *
 * 支架：F003 的旅程测试台（Core 公开服务 + 临时目录里的真实 storage-domain + 假执行器）。「Core 下发了什么」一律以
 * 假执行器记录的实际 prompt 断言（F004 helpers 的 promptOf）。
 *
 * 制造结果不明的派工：派工停在交付窗口（handing_off 已写、ExecutionRef 未写）时让该会话日志读失败（`failLogRead`，
 * 非「不存在」的错误），再重启——对账落 failed(delivery_unknown)。两条路径各一例：
 * - J3a 新会话：成员 M 此前没有已交付的派工；结果不明那次停在 start 内（实例属性挂起，重启后删除恢复原方法）。
 *   M 再派仍开新会话；同 Room 的另一成员 N 续派自己的会话，看到同一条消息但不带提醒。
 * - J3b 续用会话：M 先完成一轮（会话 S），结果不明那次是对 S 的续派、停在锚点写入之前（`onContinue` 挂起）。
 *   M 再派续用 S：增量起点仍是第一轮，结果不明那次的来源消息进入本次上下文、带提醒。
 *
 * 提醒与正文之间的分隔 design 未规定：断言只要求提醒紧贴在该消息正文之前（中间只允许空白）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { CLAUDE, CODEX, createJourneyHarness, executionOf, openTaskRoom, promptOf, reload, send, sendAndDeliver, sendDeliverAndAnswer } from '../f004/helpers.ts'
import type { JourneyHarness } from '../f004/helpers.ts'

/** spec FR-004 的提醒原文（design §4 的 DELIVERY_UNKNOWN_NOTICE）。 */
const NOTICE_TEXT = '（这条指令上次交付结果不明，可能已经执行过——先核对工作区现状再决定是否照做）'

/** 放在行为断言之后：先看 prompt 实际下发了什么，再核对常量的导出与原文。 */
async function assertNoticeExported(): Promise<void> {
  const mod = await import('../../../packages/core-service/src/delivery-context.ts') as Record<string, unknown>
  assert.equal(mod.DELIVERY_UNKNOWN_NOTICE, NOTICE_TEXT, 'core-service 导出 DELIVERY_UNKNOWN_NOTICE，取 spec FR-004 原文')
}

async function assertDeliveryUnknown(h: JourneyHarness, dispatchId: string): Promise<void> {
  const d = reload(h, dispatchId)
  assert.deepEqual([d.state, d.failure_code], ['failed', 'delivery_unknown'], '前提（T006）：读不出日志的窗口内崩溃落 delivery_unknown')
  const { isDeliveryUnknown } = await import('@qiaozhi/orkest-core-domain') as { isDeliveryUnknown?: (x: typeof d) => boolean }
  assert.equal(isDeliveryUnknown?.(d), true, 'core-domain 的 isDeliveryUnknown 判定为真')
  assert.equal(h.projection.executionsOf(dispatchId).length, 0, '没有 ExecutionRef')
}

/** body 在 prompt 中出现，且其前面紧贴（只隔空白）提醒。 */
function assertNoticed(prompt: string, body: string, notice: string, label: string): void {
  const at = prompt.indexOf(body)
  assert.ok(at >= 0, `${label}：消息进入了本次上下文`)
  assert.match(prompt.slice(0, at), new RegExp(`${escape(notice)}\\s*$`), `${label}：消息正文前带提醒`)
}

function assertPlain(prompt: string, body: string, notice: string, label: string): void {
  const at = prompt.indexOf(body)
  assert.ok(at >= 0, `${label}：消息进入了本次上下文`)
  assert.doesNotMatch(prompt.slice(0, at), new RegExp(`${escape(notice)}\\s*$`), `${label}：正文前不带提醒`)
}

function escape(s: string): string { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') }

const M_BODY = '@codex 把安装段补上 Windows 说明'

test('J3a 结果不明的那次是 M 的首派（新会话）：M 再派带提醒；其它消息与本次指令不带；N 的派工不受影响', async () => {
  let h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h)
    const N_FIRST = '@claude 先列出安装步骤'
    const n0 = await sendDeliverAndAnswer(h, { roomId: room.room_id, clientMessageId: 'n-0', body: N_FIRST, mentions: [CLAUDE], mode: 'discuss' }, '步骤如下')

    const fake = h.raw.executors as unknown as { start?: () => Promise<never>; calls: { start: unknown[] } }
    let entered = false
    fake.start = () => { entered = true; return new Promise<never>(() => {}) }
    const m1 = await send(h, { roomId: room.room_id, clientMessageId: 'm-1', body: M_BODY, mentions: [CODEX], mode: 'discuss' })
    void h.elapseStartWindow() // 交付挂在 start 里，不等它
    for (let i = 0; i < 500 && !entered; i++) await new Promise(r => setTimeout(r, 2))
    assert.ok(entered, '派工停在 start 内')
    const op = h.raw.store.list('operations').find(o => o.dispatch_id === m1.dispatch_id && o.phase === 'handing_off')
    assert.ok(op, 'handing_off 已写')
    h.executor.failLogRead((op.intent as { session_id: string }).session_id)
    h = await h.restart()
    delete fake.start
    await assertDeliveryUnknown(h, m1.dispatch_id)

    const NOTICE = NOTICE_TEXT
    const m2 = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'm-2', body: '@codex 继续', mentions: [{ participantId: m1.target_participant_id }], mode: 'discuss' })
    const mPrompt = promptOf(h, m2.dispatch_id)
    assertNoticed(mPrompt, M_BODY, NOTICE, 'M 再派·结果不明那次的来源消息')
    assertPlain(mPrompt, N_FIRST, NOTICE, 'M 再派·N 的消息')
    assert.equal(mPrompt.split(NOTICE).length - 1, 1, 'M 再派：提醒只出现一次')
    assert.ok(mPrompt.includes('@codex 继续'), 'M 再派：本次指令在')
    assert.doesNotMatch(mPrompt, new RegExp(`${escape(NOTICE)}\\s*@codex 继续`), 'M 再派：本次指令不带提醒')

    const n1 = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'n-1', body: '@claude 你也看看', mentions: [{ participantId: n0.target_participant_id }], mode: 'discuss' })
    assert.equal(executionOf(h, n1.dispatch_id).executor_session_id, executionOf(h, n0.dispatch_id).executor_session_id, 'N 续用自己的会话')
    const nPrompt = promptOf(h, n1.dispatch_id)
    assertPlain(nPrompt, M_BODY, NOTICE, 'N 续派·M 的结果不明派工的来源消息')
    assert.ok(!nPrompt.includes(NOTICE), 'N 的派工完全不带提醒')
    await assertNoticeExported()
  } finally { await h.close() }
})

test('J3b 结果不明的那次是对 M 原会话的续派：M 再派续用原会话，增量里的那条消息带提醒，本次指令不带', async () => {
  let h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h)
    const M_FIRST = '@codex 先看一下安装段'
    const m0 = await sendDeliverAndAnswer(h, { roomId: room.room_id, clientMessageId: 'm-0', body: M_FIRST, mentions: [CODEX], mode: 'discuss' }, '看过了')
    const session = executionOf(h, m0.dispatch_id).executor_session_id

    let entered = false
    h.raw.executors.onContinue = () => { entered = true; return new Promise<never>(() => {}) }
    const m1 = await send(h, { roomId: room.room_id, clientMessageId: 'm-1', body: M_BODY, mentions: [{ participantId: m0.target_participant_id }], mode: 'discuss' })
    void h.elapseStartWindow() // 交付挂在 continue 里，不等它
    for (let i = 0; i < 500 && !entered; i++) await new Promise(r => setTimeout(r, 2))
    assert.ok(entered, '派工停在 continue 内（锚点写入之前）')
    h.executor.failLogRead(session)
    h = await h.restart()
    h.raw.executors.onContinue = undefined
    await assertDeliveryUnknown(h, m1.dispatch_id)

    const NOTICE = NOTICE_TEXT
    const m2 = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'm-2', body: '@codex 继续', mentions: [{ participantId: m0.target_participant_id }], mode: 'discuss' })
    assert.equal(executionOf(h, m2.dispatch_id).executor_session_id, session, '续用第一轮的会话（结果不明那次不算已交付）')
    const prompt = promptOf(h, m2.dispatch_id)
    assertNoticed(prompt, M_BODY, NOTICE, '增量里结果不明那次的来源消息')
    assert.ok(!prompt.includes(M_FIRST), '第一轮的消息已在会话里，不重复下发')
    assert.equal(prompt.split(NOTICE).length - 1, 1, '提醒只出现一次')
    assert.doesNotMatch(prompt, new RegExp(`${escape(NOTICE)}\\s*@codex 继续`), '本次指令不带提醒')
    await assertNoticeExported()
  } finally { await h.close() }
})
