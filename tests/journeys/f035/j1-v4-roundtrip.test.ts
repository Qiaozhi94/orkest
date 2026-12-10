/**
 * T101 / US-002 / AC-002；承接 T010。
 * 经 Core 派工、真实共享层映射和 JSONL 写盘，三个独立宿主阶段证明回答 / 轨迹 / 续派
 * 不是内存假象。第二轮无工具、多工具、failed、晚到入参及停止补结果覆盖 #10 #18 #19 #28。
 * 0.1.6 已成立的行为单独跑绿；V4 结果形状在真实重开后验收，失败不限定编码或读盘阶段。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { TOOL_INPUT_META_KEY, UNRETURNED_TOOL_RESULT_TEXT } from '@qiaozhi/orkest-contracts'
import { accepted, createHarness, stamp } from './harness.ts'

type Event = { type: string; data: { message?: { role: string; toolCallId?: string; isError?: boolean; source?: { callId?: string }; content: unknown[] }; meta?: unknown; source?: { rpcId?: string } } }

async function roundtrip(requireV4: boolean) {
  const h = await createHarness()
  try {
    const { room } = await h.room('新会话往返')
    const roomId = room.room_id
    const first = await h.send(roomId, '第一轮')
    const exec1 = await h.execution(roomId, first.dispatch_id)
    const sessionId = exec1.executor_session_id
    const originalCliId = (await h.process(sessionId)).sessionRef.sessionId
    const emit = (draft: Record<string, unknown>) => h.emit(sessionId, { ...draft, ...stamp } as never)
    await emit({ kind: 'tool_use', callId: 'ok', name: 'Bash', input: { command: 'ls' } })
    await emit({ kind: 'tool_result', callId: 'ok', output: 'same output', status: 'completed' })
    await emit({ kind: 'tool_use', callId: 'failed', name: 'Bash', input: {} })
    await emit({ kind: 'tool_input', callId: 'failed', input: { command: 'make' } })
    await emit({ kind: 'tool_result', callId: 'failed', output: 'same output', status: 'failed' })
    await emit({ kind: 'text', delta: 'FIRST_ANSWER' })
    await emit({ kind: 'turn_completed' })
    await h.ended(roomId, first.dispatch_id)

    const second = await h.send(roomId, '第二轮无工具', { participantId: first.target_participant_id })
    const exec2 = await h.execution(roomId, second.dispatch_id)
    assert.equal(exec2.executor_session_id, sessionId)
    await emit({ kind: 'text', delta: 'SECOND_NO_TOOLS' })
    await emit({ kind: 'turn_completed' })
    await h.ended(roomId, second.dispatch_id)

    const third = await h.send(roomId, '第三轮停止', { participantId: first.target_participant_id })
    const exec3 = await h.execution(roomId, third.dispatch_id)
    assert.equal(exec3.executor_session_id, sessionId)
    await emit({ kind: 'tool_use', callId: 'unreturned', name: 'Bash', input: { command: 'sleep 100' } })
    accepted(await h.services.dispatch.stop({ dispatchId: third.dispatch_id }))
    await emit({ kind: 'status', state: 'stopped' })
    await h.ended(roomId, third.dispatch_id, 'stopped')

    await h.restart()
    for (const [exec, text] of [[exec1, 'FIRST_ANSWER'], [exec2, 'SECOND_NO_TOOLS']] as const) {
      const answer = accepted(await h.services.projection.executionAnswer({ executionId: exec.execution_id }))
      assert.equal(answer.kind, 'complete')
      assert.equal(answer.kind === 'complete' ? answer.text : '', text, '按 executionId 锚点读回答，不能串轮')
    }
    const cold = await h.read(sessionId)
    const trace = accepted(await h.services.policy.approvalTrace({ executionId: exec1.execution_id }))
    assert.deepEqual(trace.unreadable, [])
    assert.deepEqual(trace.cliHandled.map(c => [c.callId, c.outcome]), [['ok', 'cli_executed'], ['failed', 'cli_unsuccessful']])
    assert.equal(trace.cliHandled.find(c => c.callId === 'failed')?.inputSupplemented, true)
    const stoppedTrace = accepted(await h.services.policy.approvalTrace({ executionId: exec3.execution_id }))
    assert.deepEqual(stoppedTrace.unreadable, [])
    assert.deepEqual(stoppedTrace.cliHandled.map(c => [c.callId, c.outcome]), [['unreturned', 'unknown']])
    assert.ok(JSON.stringify(cold.events).includes(UNRETURNED_TOOL_RESULT_TEXT), '未返回结果正文真实落盘')
    const results = (cold.events as Event[]).filter(e => e.type === 'tool/result')
    assert.deepEqual(results.find(e => e.data.message?.source?.callId === 'failed')?.data.meta, { [TOOL_INPUT_META_KEY]: { command: 'make' } })

    const continued = await h.send(roomId, '重启后续派', { participantId: first.target_participant_id })
    const exec4 = await h.execution(roomId, continued.dispatch_id)
    assert.equal(exec4.executor_session_id, sessionId, '接管续用原会话，不换新会话')
    assert.equal(h.opened.at(-1)?.resumeSessionId, originalCliId, '假 CLI 收到原 CLI 会话的续接标识')
    await emit({ kind: 'text', delta: 'RESUMED_ANSWER' })
    await emit({ kind: 'turn_completed' })
    await h.ended(roomId, continued.dispatch_id)

    await h.restart()
    const answer4 = accepted(await h.services.projection.executionAnswer({ executionId: exec4.execution_id }))
    assert.equal(answer4.kind === 'complete' ? answer4.text : '', 'RESUMED_ANSWER', '续派写句柄仍正常落盘（#18）')
    const final = await h.read(sessionId)
    assert.deepEqual((final.events as Event[]).filter(e => e.type === 'user/message').map(e => e.data.source?.rpcId), [exec1, exec2, exec3, exec4].map(e => e.execution_id))
    assert.ok((final.events as Event[]).some(e => e.type === 'tool/call'), '轨迹重开后仍有工具调用')
    if (requireV4) {
      for (const e of (final.events as Event[]).filter(e => e.type === 'tool/result')) {
        assert.equal(e.data.message?.role, 'tool', '真实读回的工具结果应为 V4 tool 消息')
        assert.equal(e.data.message?.toolCallId, e.data.message?.source?.callId)
        assert.deepEqual(e.data.message?.content, [{ type: 'text', text: e.data.message?.source?.callId === 'unreturned' ? UNRETURNED_TOOL_RESULT_TEXT : 'same output' }], 'V4 结果正文直接读回文本块')
      }
      assert.equal(final.header.version, 4)
      assert.equal(results.find(e => e.data.message?.source?.callId === 'failed')?.data.message?.isError, true)
      assert.equal(results.find(e => e.data.message?.source?.callId === 'unreturned')?.data.message?.isError, true)
    }
  } finally { await h.close() }
}

test('J1 基线：真实落盘 → 重启读回答与审批记录 → 同成员接管续派 → 再重启读回', () => roundtrip(false))
test('J1 V4：多轮多工具、失败与停止补结果经真实重开仍可读可续派', () => roundtrip(true))
