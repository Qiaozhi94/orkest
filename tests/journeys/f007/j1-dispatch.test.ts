/**
 * F007 T101 [TEST] 旅程 J1（US-001、AC-001 / AC-002 / AC-005）：派工 → 续派 → 引导 → 停止。
 *
 * 真实链路：Core（createCoreFacade）→ ExecutorRegistry → AcpAdapter + OpenCode 档案 → 假 ACP agent（真实报文形状）。
 * 步骤断言：时间线（会话日志）有文本 / 思考 / 工具；轮次用量取 `session/prompt` 回执而不是 `usage_update`；
 * 引导进入同一轮（日志与事件都不出现第二轮）；停止后工具 `cancelled`、该轮用量缺省；排队入口置灰（套 UX-001 模板）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createF007Harness, dispatchTo, executionOf, openRoom, turnsOf, waitFor } from './harness.ts'

const D_APPEND_RESULT = { stopReason: 'end_turn', usage: { inputTokens: 135, outputTokens: 11, totalTokens: 46226, cachedReadTokens: 46080 }, _meta: {} }
const USAGE_UPDATE = { sessionUpdate: 'usage_update', used: 46215, size: 1000000, cost: { amount: 0.00713454, currency: 'USD' } }

test('J1 派工 → 续派 → 引导 → 停止（OpenCode 成员）', async () => {
  const h = await createF007Harness()
  try {
    const { roomId } = await openRoom(h)

    // ① 派工：进程以 acp --pure 拉起；首轮在 ready 之后发出；时间线有思考 / 文本 / 工具；用量取回执。
    const d1 = await dispatchTo(h, roomId, 'm-1')
    const exec1 = executionOf(h, d1)
    const sessionId = exec1.executor_session_id
    const events = h.eventsOf(sessionId)
    const proc = h.proc(0)
    assert.deepEqual(h.runner.spawns.find(sp => sp.argv[1] === 'acp')?.argv.slice(1), ['acp', '--pure', '--hostname', '127.0.0.1'], '拉起命令含 --pure')
    await waitFor(() => proc.requests('session/prompt').length === 1)
    proc.update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '先看看目录' } })
    proc.update({ sessionUpdate: 'tool_call', toolCallId: 'call_00_ls', title: 'bash', kind: 'execute', status: 'pending', rawInput: {} })
    proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 'call_00_ls', status: 'in_progress', kind: 'execute', title: 'ls', rawInput: { command: 'ls' } })
    proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 'call_00_ls', status: 'completed', title: 'ls', rawOutput: { output: 'README.md\n' } })
    proc.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'TURN1_DONE' } })
    proc.update(USAGE_UPDATE)
    proc.respond('session/prompt', D_APPEND_RESULT)
    await waitFor(() => events.some(e => e.kind === 'turn_completed'))
    await h.settle()
    const log1 = (h.logs.get(sessionId) ?? []).map(e => e.type)
    assert.ok(log1.includes('assistant/message'), `时间线有回答：${log1.join(',')}`)
    assert.ok(log1.includes('tool/call') && log1.includes('tool/result'), '时间线有工具调用与结果')
    const assistant = JSON.stringify((h.logs.get(sessionId) ?? []).filter(e => e.type === 'assistant/message'))
    assert.match(assistant, /先看看目录/u, '思考进时间线')
    assert.match(assistant, /TURN1_DONE/u, '文本进时间线')
    const done1 = events.find(e => e.kind === 'turn_completed') as { usage?: unknown }
    assert.deepEqual(done1.usage, { inputTokens: 135, outputTokens: 11, totalTokens: 46226 }, '轮次用量取回执')
    assert.ok(!JSON.stringify(done1.usage).includes('46215'), 'usage_update 的上下文占用不是轮次用量')
    // F014 T016：上下文占用单独放在 context 字段（取自 usage_update），不混进 usage。
    assert.equal((done1 as { context?: { used: number } }).context?.used, 46215)
    assert.equal(h.core.projection.executionsOf(d1).at(-1)?.observed_state, 'completed')
    const answer = await h.core.projection.executionAnswer(exec1.execution_id)
    assert.equal(answer.kind, 'complete')
    assert.match(answer.kind === 'complete' ? answer.text : '', /TURN1_DONE/u, 'Core 按锚点从日志取到回答')

    // ② 续派：同一会话、同一进程再发 prompt。
    const d2 = await dispatchTo(h, roomId, 'm-2', 'discuss')
    const exec2 = executionOf(h, d2)
    assert.equal(exec2.executor_session_id, sessionId, '续用同一会话')
    await waitFor(() => proc.requests('session/prompt').length === 2)
    assert.equal(h.runner.spawns.filter(sp => sp.argv[1] === 'acp').length, 1, '续派不起新进程')

    // ③ 引导：进入同一轮，日志与事件都不出现第二轮。
    const turnsBefore = turnsOf(h, sessionId)
    await h.core.dispatch.send({ roomId, clientMessageId: 'm-3', body: '@成员 顺便看一下 LICENSE', mentions: [{ comboRef: h.comboRef }], mode: 'discuss' })
    await waitFor(() => proc.requests('session/prompt').length === 3)
    assert.match(JSON.stringify(proc.requests('session/prompt')[2]?.params), /LICENSE/u, '引导以同会话的第二个 prompt 送达')
    proc.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'TURN2_DONE' } })
    proc.respond('session/prompt', { stopReason: 'end_turn', usage: { inputTokens: 20, outputTokens: 5, totalTokens: 25 } }, 1)
    proc.respond('session/prompt', { stopReason: 'end_turn', usage: { inputTokens: 20, outputTokens: 5, totalTokens: 25 } }, 2)
    await waitFor(() => events.filter(e => e.kind === 'turn_completed').length === 2)
    await h.settle()
    assert.equal(turnsOf(h, sessionId), turnsBefore, '引导不开新轮次（日志）')
    assert.equal(events.filter(e => e.kind === 'turn_completed').length, 2, '两次回执只结算一次')
    assert.ok(events.some(e => e.kind === 'raw' && e.sourceType === 'orkest/discarded-prompt-response'))

    // ④ 停止：未到终态的工具记 cancelled、该轮用量缺省；状态 stopped。
    const d4 = await dispatchTo(h, roomId, 'm-4', 'discuss')
    await waitFor(() => proc.requests('session/prompt').length === 4)
    proc.update({ sessionUpdate: 'tool_call', toolCallId: 'call_00_sleep', title: 'bash', kind: 'execute', status: 'pending', rawInput: {} })
    await waitFor(() => events.some(e => e.kind === 'tool_use' && e.callId === 'call_00_sleep'))
    await h.core.dispatch.stop(d4)
    await waitFor(() => proc.requests('session/cancel').length === 1)
    proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 'call_00_sleep', status: 'completed', title: 'sleep 30; echo NEVER' })
    proc.respond('session/prompt', { stopReason: 'cancelled', usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 }, _meta: {} })
    await waitFor(() => events.filter(e => e.kind === 'turn_completed').length === 3)
    await h.settle()
    const cancelled = events.filter(e => e.kind === 'tool_result' && e.callId === 'call_00_sleep') as { status?: string }[]
    assert.deepEqual(cancelled.map(r => r.status), ['cancelled'], 'CLI 事后报的 completed 不作数')
    const done4 = events.filter(e => e.kind === 'turn_completed').at(-1)!
    assert.equal('usage' in done4, false, '停止那一轮用量未知，不照抄 0')
    assert.ok(events.some(e => e.kind === 'status' && e.state === 'stopped'))
    const lastEnd = (h.logs.get(sessionId) ?? []).filter(e => e.type === 'turn/end').at(-1) as { data: { reason?: { kind?: string } } } | undefined
    assert.equal(lastEnd?.data.reason?.kind, 'aborted', '日志里这一轮记为中止，而不是正常完成（F002-CODE-008）')
    assert.equal(h.core.projection.executionsOf(d4).at(-1)?.observed_state, 'stopped', 'Core 把这次执行结算为已停止')

    // ⑤ 排队入口置灰：queue_followup = false，原因套「OpenCode 不支持排队：」模板。
    const status = (await h.core.executors()).find(e => e.executorId === 'opencode')!
    assert.equal(status.capabilities.queue_followup, false)
    assert.match(status.capabilityReasons.queue_followup ?? '', /^OpenCode 不支持排队：/u)
    assert.equal(status.capabilities.steer_followup, true)
  } finally {
    await h.close()
  }
})
