/**
 * F016 T012（`FR-009`, `TR-002`；design §2 / §4「Core 读接口」）——会话日志锚点轮工具调用读取，自 core-service
 * `approval-trace-log.ts` 移入无 `apply` 的库包，Core（F018 审批记录）与 Evidence（F016 命令核对）共用一份。
 *
 * 行为基线（F018 T026 的口径不变）：只看 `user/message.source.rpcId = executionId` 之后的第一个 `turn/start` 那一轮（#10）；
 * V4 / V3 两种结果形态；结果三类；入参补充。F016 追加：每条调用带 `tool/result` 的正文 `resultText`（命令核对按执行器解析退出码）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { TOOL_INPUT_META_KEY, UNRETURNED_TOOL_RESULT_TEXT } from '@qiaozhi/orkest-contracts'

import { anchorTurnCalls } from '../src/index.ts'

const EXE = 'exe_1'
const anchor = (rpcId = EXE) => ({ type: 'user/message', data: { source: { rpcId } } })
const turnStart = (turn: number) => ({ type: 'turn/start', data: { turn } })
const turnEnd = (turn: number) => ({ type: 'turn/end', data: { turn } })
const call = (turn: number, callId: string, name: string, args: unknown) => ({ type: 'tool/call', data: { turn, callId, name, arguments: JSON.stringify(args) } })
const v4Result = (turn: number, callId: string, text: string, isError?: boolean, meta?: Record<string, unknown>) => ({
  type: 'tool/result',
  data: { turn, message: { id: `m-${callId}`, role: 'tool', toolCallId: callId, ...(isError === undefined ? {} : { isError }), content: [{ type: 'text', text }] }, ...(meta === undefined ? {} : { meta }) },
})

test('找不到锚点：found=false；锚点之后没有轮：found=true、无调用', () => {
  assert.deepEqual(anchorTurnCalls([turnStart(1)], EXE), { found: false, calls: [] })
  assert.deepEqual(anchorTurnCalls([anchor()], EXE), { found: true, calls: [] })
})

test('结果三类与正文：无错误 executed、有错误 unsuccessful、关轮补写 unknown；每条带 resultText', () => {
  const events = [
    anchor(), turnStart(1),
    call(1, 'c1', 'Bash', { command: 'echo ok' }), v4Result(1, 'c1', '{"content":"ok","isError":false}'),
    call(1, 'c2', 'Bash', { command: 'false' }), v4Result(1, 'c2', '{"content":"Exit code 1","isError":true}', true),
    call(1, 'c3', 'Bash', { command: 'touch x' }), v4Result(1, 'c3', UNRETURNED_TOOL_RESULT_TEXT, true),
    call(1, 'c4', 'Bash', { command: 'never' }),
    turnEnd(1),
  ]
  const out = anchorTurnCalls(events, EXE)
  assert.equal(out.found, true)
  assert.deepEqual(out.calls.map(c => [c.callId, c.result, c.resultText]), [
    ['c1', 'executed', '{"content":"ok","isError":false}'],
    ['c2', 'unsuccessful', '{"content":"Exit code 1","isError":true}'],
    ['c3', 'unknown', UNRETURNED_TOOL_RESULT_TEXT],
    ['c4', 'unknown', undefined],
  ])
  assert.equal(out.calls[0]?.argumentsText, '{"command":"echo ok"}')
})

test('入参补充：结果的 meta 带晚到入参（OpenCode 的命令只在这里）', () => {
  const events = [
    anchor(), turnStart(1),
    call(1, 'o1', 'bash', { cwd: '/w' }), v4Result(1, 'o1', '{"output":"x","metadata":{"exit":3}}', undefined, { [TOOL_INPUT_META_KEY]: { command: 'sh -c exit 3', cwd: '/w' } }),
    turnEnd(1),
  ]
  const [c] = anchorTurnCalls(events, EXE).calls
  assert.equal(c?.hasSupplement, true)
  assert.deepEqual(c?.supplement, { command: 'sh -c exit 3', cwd: '/w' })
  assert.equal(c?.result, 'executed', '三类口径下 OpenCode 的非零退出读作已执行——成败须另按退出码判（F016 DQ-001）')
})

test('只看锚点之后的第一轮（#10）：其它执行的轮次不混入', () => {
  const events = [
    anchor('exe_other'), turnStart(1), call(1, 'x', 'Bash', {}), v4Result(1, 'x', 'a'), turnEnd(1),
    anchor(), turnStart(2), call(2, 'y', 'Bash', {}), v4Result(2, 'y', 'b'), turnEnd(2),
    turnStart(3), call(3, 'z', 'Bash', {}), v4Result(3, 'z', 'c'), turnEnd(3),
  ]
  assert.deepEqual(anchorTurnCalls(events, EXE).calls.map(c => c.callId), ['y'])
})

test('V3 结果块（tool-result）：错误标志在块上', () => {
  const events = [
    anchor(), turnStart(1), call(1, 'v', 'Bash', {}),
    { type: 'tool/result', data: { turn: 1, message: { role: 'user', content: [{ type: 'tool-result', toolCallId: 'v', isError: true, content: [{ type: 'text', text: 'boom' }] }] } } },
    turnEnd(1),
  ]
  const [c] = anchorTurnCalls(events, EXE).calls
  assert.deepEqual([c?.result, c?.resultText], ['unsuccessful', 'boom'])
})
