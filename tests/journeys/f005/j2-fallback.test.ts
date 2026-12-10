/**
 * T102 [TEST] · 旅程 J2：未给建议的退化（spec US-001；AC-003；NFR-001）。
 *
 * 没有建议 → 「<成员> 已完成，等你决定下一步」，且不调用任何模型；执行 `handoff` 不可用时注明原因（会话早于 handoff /
 * CLI 未接受）；有建议记录时不因可用性检查被丢弃。`handing_off` 之后崩溃的字段完整性由 T017 的服务层回归承担
 * （`handoff-intent-recovery.test.ts`），旅程不重复构造崩溃窗口。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { answerAndSettle, attentionOf, CLAUDE_REF, CODEX, createJourneyHarness, executionOf, handoff, llmOf, openTaskRoom, recommendationsOf, sendAndDeliver } from './helpers.ts'

test('J2.1 没有建议 → member_done_no_suggestion，零模型调用', async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h)
    const d = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'm', body: '@codex 实现', mentions: [CODEX], mode: 'implement' })
    await answerAndSettle(h, d.dispatch_id, '做完了。')
    assert.equal(recommendationsOf(h, d.dispatch_id).length, 0)
    assert.ok(attentionOf(h, room.room_id).some(a => a.code === 'member_done_no_suggestion' && a.ref.id === d.dispatch_id))
    assert.equal(llmOf(h).calls.length, 0, 'NFR-001：额度原因以外不调用模型')
  } finally { await h.close() }
})

test('J2.2 会话创建于 handoff 之前（Codex 续接、可用性继承为空）→ 提示行不下发，提醒注明原因', async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h)
    const first = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'm-1', body: '@codex 先看看', mentions: [CODEX], mode: 'discuss' })
    await answerAndSettle(h, first.dispatch_id, '看过了。')
    const session = executionOf(h, first.dispatch_id).executor_session_id
    // 构造「F005 之前的会话」：创建执行没有 host_tools_available，续派时进程声明不了工具（thread/resume）。
    const exec = executionOf(h, first.dispatch_id)
    await h.raw.store.put('executions', { ...exec, host_tools_available: undefined } as never)
    h.executor.setHostTools(session, undefined)
    const next = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'm-2', body: '@codex 动手', mentions: [CODEX], mode: 'implement' })
    assert.equal(executionOf(h, next.dispatch_id).executor_session_id, session, '仍续用旧会话（不自动换会话）')
    await answerAndSettle(h, next.dispatch_id, '做完了。')
    const item = attentionOf(h, room.room_id).find(a => a.code === 'member_done_no_suggestion' && a.ref.id === next.dispatch_id)
    assert.ok(item)
    assert.match(item.summary ?? '', /handoff 可用之前/u)
  } finally { await h.close() }
})

test('J2.3 先取建议后看可用性：有合法建议记录时，即使可用性缺省也照常落推荐', async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h)
    const first = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'm-1', body: '@codex 先看看', mentions: [CODEX], mode: 'discuss' })
    await answerAndSettle(h, first.dispatch_id, '看过了。')
    // 会话创建于 handoff 之前：创建执行没有可用性记录，续派时进程声明不了工具（thread/resume）→ 继承为空（session_predates）
    const exec = executionOf(h, first.dispatch_id)
    await h.raw.store.put('executions', { ...exec, host_tools_available: undefined } as never)
    h.executor.setHostTools(exec.executor_session_id, undefined)
    const next = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'm-2', body: '@codex 动手', mentions: [CODEX], mode: 'implement' })
    assert.equal(executionOf(h, next.dispatch_id).host_tools_unavailable_reason, 'session_predates')
    // 模型仍调到了工具（例如早先的提示留在会话里）：这条合法建议照常落推荐，不因可用性缺省被丢弃
    assert.equal((await handoff(h, next.dispatch_id, { action: 'next_member', instruction: '给下一位成员的信息', combo_ref: CLAUDE_REF, mode: 'verify', reason: '换个组合验证' })).ok, true)
    await answerAndSettle(h, next.dispatch_id, '做完了。')
    const recs = recommendationsOf(h, next.dispatch_id)
    assert.equal(recs.length, 1)
    assert.equal(recs[0]!.state, 'proposed')
    assert.equal(h.raw.executors.sealedRuns.length, 0, '没有调协调者（模型调用计数由 J2.1 承担）')
  } finally { await h.close() }
})
