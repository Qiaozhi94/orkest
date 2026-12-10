/**
 * BUG-20261005005 —— 成员会话日志按 dsh V4 的生命周期关系写入（在 0.1.6 上先行修正，F035 依赖它）。
 *
 * V4 读盘新增整份日志的关系校验（F035 design §1 第 13 行）：每轮 step 从 1 起；`tool/call` 之前本 step 的
 * assistant 消息必须有同 id / name / arguments 的 `tool-call` 声明块；`step/end` 前不得留下未返回的工具调用。
 * 旧映射三条全犯，执行期一切正常、升级后重启读盘才报错——只能靠这里锁住。校验规则见 `support/v4-lifecycle.ts`。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { UNRETURNED_TOOL_RESULT_TEXT, type ExecutorEvent } from '@qiaozhi/orkest-contracts'

import { SessionEventMapper, type MappedEvent } from '../src/mapping.ts'
import { assertV4Lifecycle } from './support/v4-lifecycle.ts'

const OPTIONS = { sessionId: 'ses_v4', executorId: 'claude-code', model: 'm' }
const text = (delta: string): ExecutorEvent => ({ kind: 'text', delta }) as ExecutorEvent
const toolUse = (callId: string, name = 'Bash', input: unknown = { command: 'ls' }): ExecutorEvent => ({ kind: 'tool_use', callId, name, input }) as ExecutorEvent
const toolResult = (callId: string, output = 'ok'): ExecutorEvent => ({ kind: 'tool_result', callId, output }) as ExecutorEvent
const done = { kind: 'turn_completed' } as ExecutorEvent

function run(mapper: SessionEventMapper, script: readonly (string | ExecutorEvent)[]): MappedEvent[] {
  const out: MappedEvent[] = []
  for (const item of script) out.push(...(typeof item === 'string' ? mapper.beginTurn(item) : mapper.push(item)))
  return out
}

test('BUG-20261005005：连续两轮纯文本——每轮 step 都从 1 起', () => {
  const events = run(new SessionEventMapper(OPTIONS), ['一', text('a'), done, '二', text('b'), done])
  assertV4Lifecycle(events)
  const steps = events.filter(e => e.type === 'step/start').map(e => e.data)
  assert.deepEqual(steps, [{ turn: 1, step: 1 }, { turn: 2, step: 1 }])
})

test('BUG-20261005005：工具调用前，本 step 的 assistant 消息带同 id / name / arguments 的 tool-call 声明块', () => {
  const events = run(new SessionEventMapper(OPTIONS), ['做', text('先看看'), toolUse('c1'), toolResult('c1'), text('完成'), done])
  assertV4Lifecycle(events)
  const call = events.find(e => e.type === 'tool/call')!.data as { callId: string; name: string; arguments: string }
  const declaring = events.filter(e => e.type === 'assistant/message').find(e =>
    ((e.data as { message: { content: { type: string; id?: string }[] } }).message.content).some(b => b.type === 'tool-call' && b.id === 'c1'))
  assert.ok(declaring !== undefined, '缺 tool-call 声明块')
  const block = (declaring.data as { message: { content: { type: string; id?: string; name?: string; arguments?: string }[] } }).message.content.find(b => b.type === 'tool-call')!
  assert.deepEqual({ name: block.name, arguments: block.arguments }, { name: call.name, arguments: call.arguments })
  assert.ok(events.indexOf(declaring) < events.findIndex(e => e.type === 'tool/call'), '声明块必须在 tool/call 之前')
})

test('BUG-20261005005：一轮多个工具、没有前置文本也合法；回答投影的「最终回答」仍取最后一次工具之后的文本', () => {
  const events = run(new SessionEventMapper(OPTIONS), ['做', toolUse('c1'), toolUse('c2', 'Read', { path: 'a' }), toolResult('c1'), toolResult('c2'), text('总结'), done])
  assertV4Lifecycle(events)
})

test('BUG-20261005005：停止时仍有未返回的工具——先补 isError 结果再关 step / 轮；之后晚到的真实结果不再写入', () => {
  const mapper = new SessionEventMapper(OPTIONS)
  const events = run(mapper, ['做', toolUse('c1'), toolUse('c2'), toolResult('c1'), { kind: 'status', state: 'stopped' } as ExecutorEvent])
  assertV4Lifecycle(events)
  const synthetic = events.filter(e => e.type === 'tool/result').at(-1)!.data as { message: { source: { callId: string }; isError?: boolean; content: { text: string }[] } }
  assert.equal(synthetic.message.source.callId, 'c2')
  assert.equal(synthetic.message.isError, true)
  // F018 T016：正文统一为导出常量（停止原因在 turn/end 里），读时派生据它判「未知」。
  assert.equal(synthetic.message.content[0]!.text, UNRETURNED_TOOL_RESULT_TEXT)
  assert.deepEqual(mapper.push(toolResult('c2', 'late')), [], '晚到的结果不得写入已关闭的 step')
})

test('BUG-20261005005：出错与正常结束时有未返回的工具，同样补错误结果后再关轮', () => {
  const errored = run(new SessionEventMapper(OPTIONS), ['做', toolUse('c1'), { kind: 'error', message: 'boom', code: 'protocol' } as ExecutorEvent])
  assertV4Lifecycle(errored)
  const completed = run(new SessionEventMapper(OPTIONS), ['做', toolUse('c1'), done])
  assertV4Lifecycle(completed)
})

test('BUG-20261005005：CLI 自开的轮次（未经 beginTurn）也从 step 1 起', () => {
  const events = run(new SessionEventMapper(OPTIONS), ['一', text('a'), done, text('CLI 自己又说了一轮'), done])
  assertV4Lifecycle(events)
  assert.deepEqual(events.filter(e => e.type === 'step/start').map(e => e.data), [{ turn: 1, step: 1 }, { turn: 2, step: 1 }])
})

test('BUG-20261005005：接管恢复后续派——轮号与 id 序号接着编，step 回到 1，整份日志仍合法', () => {
  const first = run(new SessionEventMapper(OPTIONS), ['一', toolUse('c1'), toolResult('c1'), text('a'), done])
  const resumed = SessionEventMapper.resuming(OPTIONS, first)
  const second = run(resumed, ['二', text('b'), done])
  assertV4Lifecycle([...first, ...second])
  const ids = [...first, ...second].map(e => (e.data as { id?: string; message?: { id?: string } }).id ?? (e.data as { message?: { id?: string } }).message?.id).filter(Boolean)
  assert.equal(new Set(ids).size, ids.length, '消息 id 不得重复')
})

test('BUG-20261005005：同时有多个未返回的工具调用，关轮时每个都补上错误结果', () => {
  const events = run(new SessionEventMapper(OPTIONS), ['做', toolUse('c1'), toolUse('c2'), toolUse('c3'), { kind: 'status', state: 'exited' } as ExecutorEvent])
  assertV4Lifecycle(events)
  const closed = events.filter(e => e.type === 'tool/result').map(e => (e.data as { message: { source: { callId: string } } }).message.source.callId)
  assert.deepEqual(closed, ['c1', 'c2', 'c3'])
})
