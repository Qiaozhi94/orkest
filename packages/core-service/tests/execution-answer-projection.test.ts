/**
 * T022 — 经 ExecutionRef 从 dsh session 日志只读重建完整回答（spec FR-005 / DR-005 / IR-004 / NFR-006；
 * design §4「完整回答投影的读取与定位」；AC-010）。
 *
 * 日志事件用 F002 的真实映射器生成（与生产写法一致）。定位只按 `user/message.source.rpcId = executionId`，
 * 不按轮次序号推断——经 dsh Chat 的投递、接管后 CLI 自开的轮次都会让序号偏移（静默失效清单第 10 条）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { SessionEventMapper } from '../../executor-shared/src/mapping.ts'
import { CLI_DEFAULT_MODEL, turnModelEvent } from '@qiaozhi/orkest-contracts'
import type { ExecutorEvent } from '@qiaozhi/orkest-contracts'

import { locateAnchorTurn, readExecutionAnswer } from '../src/logic.ts'
import { sessionModelOf } from '../src/answer.ts'
import { coreFixture } from './support/core.ts'

const at = (ms = 0) => ({ at: 1_790_000_000_000 + ms, elapsedMs: ms })
const LONG = Array.from({ length: 6 }, (_, i) => `## 第 ${i + 1} 节\n\n${'安装步骤说明。'.repeat(40)}`).join('\n\n')

/** 用真实映射器写一段会话日志：返回事件数组（带 seq）。 */
function log(build: (m: SessionEventMapper, push: (evs: readonly { type: string; data: unknown }[]) => void) => void): unknown[] {
  const mapper = new SessionEventMapper({ sessionId: 's1', executorId: 'codex', model: 'gpt-5-codex' })
  const out: unknown[] = []
  build(mapper, evs => { for (const e of evs) out.push({ type: e.type, seq: out.length, time: 0, data: e.data }) })
  return out
}
const ev = (e: ExecutorEvent) => e

test('按 rpcId 锚点定位：前面有 dsh Chat 的轮次、接管后 CLI 自开的轮次，也取回本次那一轮的完整长回答', () => {
  const events = log((m, push) => {
    push(m.beginTurn('从 dsh Chat 发的消息'))
    push(m.push(ev({ kind: 'text', delta: '别的回答', ...at(1) })))
    push(m.push(ev({ kind: 'turn_completed', ...at(2) })))
    push(m.push(ev({ kind: 'text', delta: '接管后 CLI 自己开的一轮', ...at(3) })))
    push(m.push(ev({ kind: 'turn_completed', ...at(4) })))
    push(m.beginTurn('@codex 写安装段', { rpcId: 'exe_1' }))
    push(m.push(ev({ kind: 'text', delta: LONG, ...at(5) })))
    push(m.push(ev({ kind: 'turn_completed', ...at(6) })))
  })
  const turn = locateAnchorTurn(events, 'exe_1')
  assert.deepEqual([turn.found, turn.end, turn.finalText], [true, 'completed', LONG])
})

test('工具调用前后都有文本：finalText 只取最后一次工具调用之后的回答，fullText 保留全部', () => {
  const events = log((m, push) => {
    push(m.beginTurn('@codex 查一下', { rpcId: 'exe_1' }))
    push(m.push(ev({ kind: 'text', delta: '我先看看文件。', ...at(1) })))
    push(m.push(ev({ kind: 'tool_use', callId: 'c1', name: 'shell', input: { cmd: 'ls' }, ...at(2) })))
    push(m.push(ev({ kind: 'tool_result', callId: 'c1', output: 'README.md', ...at(3) })))
    push(m.push(ev({ kind: 'text', delta: '结论：只有 README。', ...at(4) })))
    push(m.push(ev({ kind: 'turn_completed', ...at(5) })))
  })
  const turn = locateAnchorTurn(events, 'exe_1')
  assert.equal(turn.finalText, '结论：只有 README。')
  assert.ok(turn.fullText.includes('我先看看文件。') && turn.fullText.includes('结论：只有 README。'))
})

test('日志里没有本次锚点：found = false', () => {
  const events = log((m, push) => { push(m.beginTurn('别的', { rpcId: 'exe_other' })); push(m.push(ev({ kind: 'turn_completed', ...at(1) }))) })
  assert.equal(locateAnchorTurn(events, 'exe_1').found, false)
})

test('锚点轮次没有 turn/end（在飞中崩溃）→ end = missing；被补闭合（reason interrupted）→ end = interrupted', () => {
  const open = log((m, push) => { push(m.beginTurn('x', { rpcId: 'exe_1' })); push(m.push(ev({ kind: 'text', delta: '流了一半', ...at(1) }))) })
  assert.equal(locateAnchorTurn(open, 'exe_1').end, 'missing')
  const closed = [...open, { type: 'turn/end', seq: open.length, time: 0, data: { turn: 1, reason: { kind: 'interrupted' } } }]
  assert.equal(locateAnchorTurn(closed, 'exe_1').end, 'interrupted')
})

test('用户停止（aborted/user）→ end = stopped；执行器错误 → end = error 并带错误码', () => {
  const stopped = log((m, push) => { push(m.beginTurn('x', { rpcId: 'exe_1' })); push(m.push(ev({ kind: 'text', delta: '写到一半', ...at(1) }))); push(m.push(ev({ kind: 'status', state: 'stopped', ...at(2) }))) })
  assert.deepEqual([locateAnchorTurn(stopped, 'exe_1').end, locateAnchorTurn(stopped, 'exe_1').fullText], ['stopped', '写到一半'])
  const failed = log((m, push) => { push(m.beginTurn('x', { rpcId: 'exe_1' })); push(m.push(ev({ kind: 'error', code: 'rate_limited', message: '额度', ...at(1) }))) })
  const t = locateAnchorTurn(failed, 'exe_1')
  assert.deepEqual([t.end, t.errorCode], ['error', 'rate_limited'])
})

// ------------------------------------------------ readExecutionAnswer：经 ExecutionRef 读

async function withExecution(fn: (ctx: { f: Awaited<ReturnType<typeof coreFixture>> }) => Promise<void>): Promise<void> {
  const f = await coreFixture()
  try {
    await f.store.put('executions', {
      execution_id: 'exe_1', dispatch_id: 'dsp_1', sequence: 1, executor_id: 'codex', runtime_id: 'local', executor_session_id: 'codex:s1',
      observed_state: 'completed', cold_start: true, last_observed_at: f.now(), answer_digest: 'd',
    })
    await fn({ f })
  } finally { await f.close() }
}

test('完整回答：经 ExecutionRef 的会话 id 读日志，返回完整正文；Core storage 不含正文', async () => {
  await withExecution(async ({ f }) => {
    const events = log((m, push) => { push(m.beginTurn('@codex 写', { rpcId: 'exe_1' })); push(m.push(ev({ kind: 'text', delta: LONG, ...at(1) }))); push(m.push(ev({ kind: 'turn_completed', ...at(2) }))) })
    const reads: string[] = []
    const answer = await readExecutionAnswer({ store: f.store, readSessionEvents: async id => { reads.push(id); return events } }, 'exe_1')
    assert.deepEqual(answer, { kind: 'complete', text: LONG, model: 'gpt-5-codex', sessionModel: 'gpt-5-codex' })
    assert.deepEqual(reads, ['codex:s1'])
    assert.equal(JSON.stringify(f.store.snapshot()).includes('安装步骤说明'), false)
  })
})

test('无 turn/end 的轮次 → typed interrupted（「本轮中断，未留下完整回答」），不拿摘要补', async () => {
  await withExecution(async ({ f }) => {
    const events = log((m, push) => { push(m.beginTurn('x', { rpcId: 'exe_1' })) })
    assert.deepEqual(await readExecutionAnswer({ store: f.store, readSessionEvents: async () => events }, 'exe_1'), { kind: 'interrupted' })
  })
})

test('用户停止 → stopped + 已产出部分', async () => {
  await withExecution(async ({ f }) => {
    const events = log((m, push) => { push(m.beginTurn('x', { rpcId: 'exe_1' })); push(m.push(ev({ kind: 'text', delta: '写到一半', ...at(1) }))); push(m.push(ev({ kind: 'status', state: 'stopped', ...at(2) }))) })
    assert.deepEqual(await readExecutionAnswer({ store: f.store, readSessionEvents: async () => events }, 'exe_1'), { kind: 'stopped', partial: '写到一半', model: 'gpt-5-codex', sessionModel: 'gpt-5-codex' })
  })
})

test('正本不可达：日志读不了 / 找不到锚点 / 没有这个执行 → typed unavailable（带原因），不抛异常', async () => {
  await withExecution(async ({ f }) => {
    const broken = await readExecutionAnswer({ store: f.store, readSessionEvents: async () => { throw new Error('ENOENT') } }, 'exe_1')
    assert.equal(broken.kind, 'unavailable')
    const noAnchor = await readExecutionAnswer({ store: f.store, readSessionEvents: async () => [] }, 'exe_1')
    assert.equal(noAnchor.kind, 'unavailable')
    const missing = await readExecutionAnswer({ store: f.store, readSessionEvents: async () => [] }, 'exe_nope')
    assert.equal(missing.kind, 'unavailable')
    for (const a of [broken, noAnchor, missing]) assert.ok(a.kind === 'unavailable' && a.reason.length > 0)
  })
})

// ------------------------------------------------ 补测：变异存活项

test('锚点轮次没结束、之后又开了别的轮：本轮判 missing，不把后一轮的文本 / turn/end 算进来（补测）', () => {
  const events = log((m, push) => {
    push(m.beginTurn('@codex 写', { rpcId: 'exe_1' }))
    push(m.push(ev({ kind: 'text', delta: '本轮半截', ...at(1) })))
    // 模拟：本轮未闭合就被下一轮打断（dsh Chat 直接发了一条）——映射器会先补一个 completed，这里改用裸事件造「无 turn/end」。
  })
  const tail = [
    { type: 'turn/start', seq: events.length, time: 0, data: { turn: 9 } },
    { type: 'assistant/message', seq: events.length + 1, time: 0, data: { turn: 9, step: 1, message: { content: [{ type: 'text', text: '别的轮' }] } } },
    { type: 'turn/end', seq: events.length + 2, time: 0, data: { turn: 9, reason: { kind: 'completed' } } },
  ]
  const turn = locateAnchorTurn([...events, ...tail], 'exe_1')
  assert.equal(turn.end, 'missing')
  assert.equal(turn.fullText.includes('别的轮'), false)
})

test('CLI 进程退出（aborted/disposed）→ end = error、码 process_exit，不冒充用户停止（补测）', () => {
  const exited = log((m, push) => { push(m.beginTurn('x', { rpcId: 'exe_1' })); push(m.push(ev({ kind: 'status', state: 'exited', ...at(1) }))) })
  const t = locateAnchorTurn(exited, 'exe_1')
  assert.deepEqual([t.end, t.errorCode], ['error', 'process_exit'])
})

test('经 ExecutionRef 读取带工具调用的一轮：返回最后一次工具调用之后的最终回答（补测）', async () => {
  await withExecution(async ({ f }) => {
    const events = log((m, push) => {
      push(m.beginTurn('@codex 查', { rpcId: 'exe_1' }))
      push(m.push(ev({ kind: 'text', delta: '我先看看。', ...at(1) })))
      push(m.push(ev({ kind: 'tool_use', callId: 'c1', name: 'shell', input: {}, ...at(2) })))
      push(m.push(ev({ kind: 'text', delta: '结论。', ...at(3) })))
      push(m.push(ev({ kind: 'turn_completed', ...at(4) })))
    })
    assert.deepEqual(await readExecutionAnswer({ store: f.store, readSessionEvents: async () => events }, 'exe_1'), { kind: 'complete', text: '结论。', model: 'gpt-5-codex', sessionModel: 'gpt-5-codex' })
  })
})

test('接管后映射器重新从轮号 1 计数：后面的轮与本轮轮号撞车时，也不把它算进本轮（补测）', () => {
  const ours = log((m, push) => { push(m.beginTurn('@codex 写', { rpcId: 'exe_1' })); push(m.push(ev({ kind: 'text', delta: '本轮半截', ...at(1) }))) })
  const n = ours.length
  const after = [
    { type: 'turn/end', seq: n, time: 0, data: { turn: 1, reason: { kind: 'interrupted' } } },
  ]
  // 补闭合之后，接管出的新映射器又从 turn 1 开始：
  const retake = [
    { type: 'turn/start', seq: n + 1, time: 0, data: { turn: 1 } },
    { type: 'assistant/message', seq: n + 2, time: 0, data: { turn: 1, step: 1, message: { content: [{ type: 'text', text: '接管后的新一轮' }] } } },
    { type: 'turn/end', seq: n + 3, time: 0, data: { turn: 1, reason: { kind: 'completed' } } },
  ]
  const unclosed = locateAnchorTurn([...ours, ...retake], 'exe_1')
  // 在飞正文攒在映射器内存里、未落盘（T034 实测），所以本轮 fullText 为空；关键是不能拿到后一轮的文本。
  assert.deepEqual([unclosed.end, unclosed.fullText], ['missing', ''], '本轮未闭合，后面同号的轮不能冒充它的结束')
  const closed = locateAnchorTurn([...ours, ...after, ...retake], 'exe_1')
  assert.deepEqual([closed.end, closed.fullText], ['interrupted', ''])
})

test('宿主工具（handoff）调用不截断最终回答：长回答之后调 handoff、再补一句，Room 仍显示完整长回答（f003 冒烟「claude 多节长回答」）', () => {
  // F005 起派工带协作元信息，成员常在写完回答后调 handoff 再补一句「已提交」。handoff 是协作记账、不是工作步骤；
  // 把它当普通工具调用会让「最后一次工具调用之后的文本」只剩那一句，长回答从 Room 消失。
  for (const name of ['mcp__orkest__handoff', 'handoff', 'orkest_handoff']) {
    const events = log((m, push) => {
      push(m.beginTurn('写三节说明', { rpcId: 'exe_1' }))
      push(m.push(ev({ kind: 'text', delta: LONG, ...at(1) })))
      push(m.push(ev({ kind: 'tool_use', callId: 'h1', name, input: { action: 'done', reason: '完成' }, ...at(2) })))
      push(m.push(ev({ kind: 'tool_result', callId: 'h1', output: '已提交，等宿主判定', ...at(3) })))
      push(m.push(ev({ kind: 'text', delta: 'handoff 已提交（action=done）。', ...at(4) })))
      push(m.push(ev({ kind: 'turn_completed', ...at(5) })))
    })
    const turn = locateAnchorTurn(events, 'exe_1')
    assert.equal(turn.end, 'completed')
    assert.ok(turn.finalText.startsWith(LONG), `${name}：最终回答必须保留 handoff 之前的长回答，实际：${turn.finalText.slice(0, 60)}`)
    assert.ok(turn.finalText.endsWith('handoff 已提交（action=done）。'), `${name}：handoff 之后的补充仍在`)
  }
})

test('BUG-20261006001：Claude 先调 ToolSearch 加载延迟的 handoff 再调用——ToolSearch 不截断其前的长回答', () => {
  // 真实 Claude 成员里宿主工具是延迟加载的 MCP 工具：写完正文后先 ToolSearch 取 handoff 的 schema、再调 handoff、再补一句。
  // ToolSearch 只是加载工具、不干活，按工作工具清空会让 Room 只剩那句收尾（日用日志 ses_ca647515… 第 1 轮同一形状）。
  const events = log((m, push) => {
    push(m.beginTurn('写三节说明', { rpcId: 'exe_1' }))
    push(m.push(ev({ kind: 'text', delta: LONG, ...at(1) })))
    push(m.push(ev({ kind: 'tool_use', callId: 's1', name: 'ToolSearch', input: { query: 'select:mcp__orkest__handoff' }, ...at(2) })))
    push(m.push(ev({ kind: 'tool_result', callId: 's1', output: '<functions>…</functions>', ...at(3) })))
    push(m.push(ev({ kind: 'tool_use', callId: 'h1', name: 'mcp__orkest__handoff', input: { action: 'done' }, ...at(4) })))
    push(m.push(ev({ kind: 'tool_result', callId: 'h1', output: '已提交', ...at(5) })))
    push(m.push(ev({ kind: 'text', delta: '冒烟任务已完成，派工已标记 done。', ...at(6) })))
    push(m.push(ev({ kind: 'turn_completed', ...at(7) })))
  })
  const turn = locateAnchorTurn(events, 'exe_1')
  assert.equal(turn.finalText, `${LONG}冒烟任务已完成，派工已标记 done。`)
})

test('ToolSearch 之后真的调了工作工具：照旧只取其后的文本（豁免只给「加载工具」这一步）', () => {
  const events = log((m, push) => {
    push(m.beginTurn('先查再答', { rpcId: 'exe_1' }))
    push(m.push(ev({ kind: 'text', delta: '我先加载工具。', ...at(1) })))
    push(m.push(ev({ kind: 'tool_use', callId: 's1', name: 'ToolSearch', input: { query: 'select:WebFetch' }, ...at(2) })))
    push(m.push(ev({ kind: 'tool_result', callId: 's1', output: '<functions>…</functions>', ...at(3) })))
    push(m.push(ev({ kind: 'tool_use', callId: 'w1', name: 'WebFetch', input: { url: 'https://example.com' }, ...at(4) })))
    push(m.push(ev({ kind: 'tool_result', callId: 'w1', output: 'ok', ...at(5) })))
    push(m.push(ev({ kind: 'text', delta: LONG, ...at(6) })))
    push(m.push(ev({ kind: 'turn_completed', ...at(7) })))
  })
  assert.equal(locateAnchorTurn(events, 'exe_1').finalText, LONG)
})

test('普通工具调用照旧：最终回答只取最后一次工作工具调用之后的文本（宿主工具豁免不外溢）', () => {
  const events = log((m, push) => {
    push(m.beginTurn('先查再答', { rpcId: 'exe_1' }))
    push(m.push(ev({ kind: 'text', delta: '我先看一下目录。', ...at(1) })))
    push(m.push(ev({ kind: 'tool_use', callId: 'c1', name: 'Bash', input: { command: 'ls' }, ...at(2) })))
    push(m.push(ev({ kind: 'tool_result', callId: 'c1', output: 'README.md', ...at(3) })))
    push(m.push(ev({ kind: 'text', delta: LONG, ...at(4) })))
    push(m.push(ev({ kind: 'tool_use', callId: 'h1', name: 'mcp__orkest__handoff', input: { action: 'done' }, ...at(5) })))
    push(m.push(ev({ kind: 'tool_result', callId: 'h1', output: '已提交', ...at(6) })))
    push(m.push(ev({ kind: 'turn_completed', ...at(7) })))
  })
  const turn = locateAnchorTurn(events, 'exe_1')
  assert.equal(turn.finalText, LONG, 'Bash 之前的「我先看一下目录」不属于最终回答；handoff 不截断其后的长回答')
})

test('F008 D2：本轮模型与会话开始时的模型都从落盘日志派生（assistant 的 source.model），不靠实时流', async () => {
  // 组合模型是占位 default；执行器在建立时与换模型时报本轮实际模型（orkest/turn-model），映射器据此写 source.model。
  const mapper = new SessionEventMapper({ sessionId: 's1', executorId: 'zcode', model: CLI_DEFAULT_MODEL })
  const events: unknown[] = []
  const push = (evs: readonly { type: string; data: unknown }[]) => { for (const e of evs) events.push({ type: e.type, seq: events.length, time: 0, data: e.data }) }
  const raw = (model: string) => ({ ...turnModelEvent({ model }), ...at(0) }) as ExecutorEvent
  push(mapper.beginTurn('第一轮', { rpcId: 'exe_0' }))
  push(mapper.push(raw('bigmodel/glm-5.2')))
  push(mapper.push(ev({ kind: 'text', delta: '一', ...at(1) })))
  push(mapper.push(ev({ kind: 'turn_completed', ...at(2) })))
  push(mapper.beginTurn('第二轮', { rpcId: 'exe_1' }))
  push(mapper.push(raw('bigmodel/glm-4.7')))
  push(mapper.push(ev({ kind: 'text', delta: '二', ...at(3) })))
  push(mapper.push(ev({ kind: 'turn_completed', ...at(4) })))
  assert.equal(sessionModelOf(events), 'bigmodel/glm-5.2')
  assert.equal(locateAnchorTurn(events, 'exe_0').model, 'bigmodel/glm-5.2')
  assert.equal(locateAnchorTurn(events, 'exe_1').model, 'bigmodel/glm-4.7')
  // 本轮没有 assistant 消息（只有错误）→ 不给 model，界面不注明。
  push(mapper.beginTurn('第三轮', { rpcId: 'exe_2' }))
  push(mapper.push(ev({ kind: 'error', code: 'protocol', message: 'x', ...at(5) })))
  assert.equal(locateAnchorTurn(events, 'exe_2').model, undefined)
  await withExecution(async ({ f }) => {
    const answer = await readExecutionAnswer({ store: f.store, readSessionEvents: async () => events }, 'exe_1')
    assert.deepEqual(answer, { kind: 'complete', text: '二', model: 'bigmodel/glm-4.7', sessionModel: 'bigmodel/glm-5.2' })
  })
})
