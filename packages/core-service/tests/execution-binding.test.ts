/**
 * T017 — 执行绑定（spec FR-005 / DR-006 / DR-009 / TR-002；design §4「订阅 F002 事件流」、§5「执行观测」；AC-005 / AC-015）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { bodyDigestOf } from '@qiaozhi/orkest-core-domain'

import { at, dispatchHarness } from './support/dispatch-harness.ts'

test('首个可见事件：ExecutionRef starting → running，写 first_visible_event_at；执行器层首响从 started_at 起算', async () => {
  const h = await dispatchHarness()
  try {
    const { executionId, sessionId } = await h.dispatched()
    h.f.tick(1500)
    await h.emit(sessionId, { kind: 'text', delta: '正在看 README…', ...at(1500) })
    const e = h.f.store.get('executions', executionId)!
    assert.equal(e.observed_state, 'running')
    assert.ok(e.first_visible_event_at && e.started_at)
    assert.equal(Date.parse(e.first_visible_event_at) - Date.parse(e.started_at), 1500)
  } finally { await h.f.close() }
})

test('BUG-20261006001：answer_digest 与日志重建同一口径——handoff 与 ToolSearch 不截断，工作工具才截断', async () => {
  const h = await dispatchHarness()
  try {
    const { executionId, sessionId } = await h.dispatched()
    await h.emit(sessionId, { kind: 'text', delta: '先看看。', ...at(1) })
    await h.emit(sessionId, { kind: 'tool_use', callId: 'b1', name: 'Bash', input: { command: 'ls' }, ...at(2) })
    await h.emit(sessionId, { kind: 'text', delta: '三节正文。', ...at(3) })
    await h.emit(sessionId, { kind: 'tool_use', callId: 's1', name: 'ToolSearch', input: { query: 'select:mcp__orkest__handoff' }, ...at(4) })
    await h.emit(sessionId, { kind: 'tool_use', callId: 'h1', name: 'mcp__orkest__handoff', input: { action: 'done' }, ...at(5) })
    await h.emit(sessionId, { kind: 'text', delta: '已提交。', ...at(6) })
    await h.emit(sessionId, { kind: 'turn_completed', ...at(7) })
    assert.equal(h.f.store.get('executions', executionId)?.answer_digest, bodyDigestOf('三节正文。已提交。'))
  } finally { await h.f.close() }
})

test('轮次完成：completed + ended_at + answer_digest（最终回答文本的指纹）；Dispatch settled、adoption pending；存储里没有正文', async () => {
  const h = await dispatchHarness()
  try {
    const { dispatchId, executionId, sessionId } = await h.dispatched()
    await h.emit(sessionId, { kind: 'thinking', delta: '想一想', ...at(1) })
    await h.emit(sessionId, { kind: 'text', delta: '安装段', ...at(2) })
    await h.emit(sessionId, { kind: 'text', delta: '已补全。', ...at(3) })
    await h.emit(sessionId, { kind: 'turn_completed', ...at(4) })
    const e = h.f.store.get('executions', executionId)!
    assert.deepEqual([e.observed_state, e.answer_digest], ['completed', bodyDigestOf('安装段已补全。')])
    assert.ok(e.ended_at)
    const d = h.f.store.get('dispatches', dispatchId)!
    assert.deepEqual([d.state, d.adoption, d.failure_code], ['settled', 'pending', undefined])
    assert.ok(d.settled_at)
    assert.equal(JSON.stringify(h.f.store.snapshot()).includes('安装段已补全'), false, 'Core storage 不含回答正文（DR-005 / AC-015）')
  } finally { await h.f.close() }
})

test('执行器失败：error(rate_limited) → failed，Dispatch failed + 同一失败码', async () => {
  const h = await dispatchHarness()
  try {
    const { dispatchId, executionId, sessionId } = await h.dispatched()
    await h.emit(sessionId, { kind: 'error', code: 'rate_limited', message: '额度耗尽', ...at(1) })
    assert.equal(h.f.store.get('executions', executionId)?.observed_state, 'failed')
    const d = h.f.store.get('dispatches', dispatchId)!
    assert.deepEqual([d.state, d.failure_code], ['failed', 'rate_limited'])
  } finally { await h.f.close() }
})

test('未分类的错误码落 protocol（不丢原因、不冒充其它分类）', async () => {
  const h = await dispatchHarness()
  try {
    const { dispatchId, sessionId } = await h.dispatched()
    await h.emit(sessionId, { kind: 'error', code: 'weird', message: '??', ...at(1) })
    assert.deepEqual([h.f.store.get('dispatches', dispatchId)?.state, h.f.store.get('dispatches', dispatchId)?.failure_code], ['failed', 'protocol'])
  } finally { await h.f.close() }
})

test('进程退出：status exited → failed(process_exit)', async () => {
  const h = await dispatchHarness()
  try {
    const { dispatchId, sessionId } = await h.dispatched()
    await h.emit(sessionId, { kind: 'status', state: 'exited', ...at(1) })
    const d = h.f.store.get('dispatches', dispatchId)!
    assert.deepEqual([d.state, d.failure_code], ['failed', 'process_exit'])
  } finally { await h.f.close() }
})

test('用户停止：status stopped → stopped，Dispatch settled（Q-002）', async () => {
  const h = await dispatchHarness()
  try {
    const { dispatchId, executionId, sessionId } = await h.dispatched()
    await h.emit(sessionId, { kind: 'text', delta: '写到一半', ...at(1) })
    await h.emit(sessionId, { kind: 'status', state: 'stopped', ...at(2) })
    assert.equal(h.f.store.get('executions', executionId)?.observed_state, 'stopped')
    assert.equal(h.f.store.get('dispatches', dispatchId)?.state, 'settled')
  } finally { await h.f.close() }
})

test('审批：approval_request → waiting_approval；应答之后 status running → 回到 running（F018：待答项未清前不回 running）', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { approvals: true, approvals_active: true })
    const { executionId, sessionId } = await h.dispatched()
    await h.emit(sessionId, { kind: 'text', delta: '要跑个命令', ...at(1) })
    await h.emit(sessionId, { kind: 'approval_request', requestId: '1', approvalKind: 'command_execution', detail: { command: 'ls' }, ...at(2) })
    assert.equal(h.f.store.get('executions', executionId)?.observed_state, 'waiting_approval')
    await h.emit(sessionId, { kind: 'status', state: 'running', ...at(3) })
    assert.equal(h.f.store.get('executions', executionId)?.observed_state, 'waiting_approval', '仍有待答项')
    assert.ok((await h.dispatch.answerApproval({ executionId, requestId: '1', decision: 'allow' })).ok)
    await h.emit(sessionId, { kind: 'status', state: 'running', ...at(4) })
    assert.equal(h.f.store.get('executions', executionId)?.observed_state, 'running')
  } finally { await h.f.close() }
})

test('按 (sessionId, seq) 去重：同一 seq 的事件重放不产生第二次转移；断线后带 afterSeq 重订阅', async () => {
  const h = await dispatchHarness()
  try {
    const { executionId, sessionId } = await h.dispatched()
    await h.emit(sessionId, { kind: 'text', delta: 'a', ...at(1) })
    h.executors.endStream(sessionId)
    await h.emit(sessionId, { kind: 'text', delta: 'b', ...at(2) })
    const resub = h.executors.subscriptions.filter(s => s.sessionId === sessionId)
    assert.ok(resub.length >= 2, '断线后重订阅')
    assert.equal(resub.at(-1)?.afterSeq, 1, '重订阅带最后处理过的 seq')
    await h.emit(sessionId, { kind: 'turn_completed', ...at(3) })
    assert.equal(h.f.store.get('executions', executionId)?.answer_digest, bodyDigestOf('ab'), '重放没有让文本重复累积')
  } finally { await h.f.close() }
})

test('流里出现 orkest/replay-gap：不猜缺口内容，改为从 session 日志重建该执行', async () => {
  const rebuilt: string[] = []
  const h = await dispatchHarness({ rebuild: async id => { rebuilt.push(id) } })
  try {
    const { executionId, sessionId } = await h.dispatched()
    await h.emit(sessionId, { kind: 'raw', sourceType: 'orkest/replay-gap', payload: { from: 1, to: 9 }, ...at(1) })
    assert.deepEqual(rebuilt, [executionId])
  } finally { await h.f.close() }
})

test('CODE-012：生产装配（不注入 rebuild）遇到 replay-gap——缺省按锚点读日志重建：缺口里已结束的轮次被结算', async () => {
  const h = await dispatchHarness()
  try {
    const { executionId, dispatchId, sessionId } = await h.dispatched()
    // 缺口里丢掉的正是这一轮的结束：日志里有，事件流里没有。
    h.executors.writeTurn(sessionId, executionId, 'completed', '缺口里的回答')
    await h.emit(sessionId, { kind: 'raw', sourceType: 'orkest/replay-gap', payload: { from: 1, to: 9 }, ...at(1) })
    assert.equal(h.f.store.get('executions', executionId)?.observed_state, 'completed')
    assert.equal(h.f.store.get('dispatches', dispatchId)?.state, 'settled')
  } finally { await h.f.close() }
})

test('CODE-012：缺省重建时锚点轮次还没结束（会话仍在跑）——不结算、不判中断，继续消费后续事件', async () => {
  const h = await dispatchHarness()
  try {
    const { executionId, sessionId } = await h.dispatched()
    await h.emit(sessionId, { kind: 'text', delta: '进行中', ...at(1) })
    await h.emit(sessionId, { kind: 'raw', sourceType: 'orkest/replay-gap', payload: { from: 1, to: 9 }, ...at(2) })
    assert.equal(h.f.store.get('executions', executionId)?.observed_state, 'running')
    await h.emit(sessionId, { kind: 'turn_completed', ...at(3) })
    assert.equal(h.f.store.get('executions', executionId)?.observed_state, 'completed')
  } finally { await h.f.close() }
})

test('续派竞态：新一轮的事件先于 continue 返回到达，也记到新的 ExecutionRef 上（不丢首响）', async () => {
  const h = await dispatchHarness()
  try {
    const first = await h.dispatched('m-1', '@codex 先看看')
    await h.emit(first.sessionId, { kind: 'turn_completed', ...at(1) })
    h.executors.onContinue = req => { h.executors.emit(req.sessionId, { kind: 'text', delta: '第二轮开工', ...at(2) }) }
    const second = await h.dispatched('m-2', '@codex 再补')
    await h.emit(second.sessionId, { kind: 'turn_completed', ...at(3) })
    const e2 = h.f.store.get('executions', second.executionId)!
    assert.ok(e2.first_visible_event_at, '第二轮的首个可见事件没有丢')
    assert.equal(e2.answer_digest, bodyDigestOf('第二轮开工'))
    assert.equal(h.f.store.get('executions', first.executionId)?.answer_digest, bodyDigestOf(''), '不串到上一轮')
  } finally { await h.f.close() }
})

test('没有活动执行、也没有在交付中的派工时到达的事件被忽略，不抛异常、不改历史', async () => {
  const h = await dispatchHarness()
  try {
    const { executionId, sessionId } = await h.dispatched()
    await h.emit(sessionId, { kind: 'turn_completed', ...at(1) })
    const before = h.f.store.get('executions', executionId)
    await h.emit(sessionId, { kind: 'text', delta: '接管后 CLI 自己开的一轮', ...at(2) })
    assert.deepEqual(h.f.store.get('executions', executionId), before)
  } finally { await h.f.close() }
})

// ------------------------------------------------ 补测：变异存活项

test('F002 回放重叠：同一 seq 的事件到达两次只处理一次（文本不重复累积）（补测）', async () => {
  const h = await dispatchHarness()
  try {
    const { executionId, sessionId } = await h.dispatched()
    h.executors.emitWithSeq(sessionId, { kind: 'text', delta: 'a', ...at(1) }, 1)
    h.executors.emitWithSeq(sessionId, { kind: 'text', delta: 'a', ...at(1) }, 1)
    await h.emit(sessionId, { kind: 'turn_completed', ...at(2) })
    assert.equal(h.f.store.get('executions', executionId)?.answer_digest, bodyDigestOf('a'))
  } finally { await h.f.close() }
})

test('续派竞态（强制事件先于 ExecutionRef 写入被处理）：缓冲后回放到新的 ExecutionRef（补测）', async () => {
  const h = await dispatchHarness()
  try {
    const first = await h.dispatched('m-1', '@codex 先看看')
    await h.emit(first.sessionId, { kind: 'turn_completed', ...at(1) })
    h.executors.onContinue = async req => {
      h.executors.emit(req.sessionId, { kind: 'text', delta: '第二轮开工', ...at(2) })
      await new Promise(r => setTimeout(r, 10)) // 让绑定先把这条事件排进队列，再受理 continue
    }
    const second = await h.dispatched('m-2', '@codex 再补')
    await h.emit(second.sessionId, { kind: 'turn_completed', ...at(3) })
    const e2 = h.f.store.get('executions', second.executionId)!
    assert.ok(e2.first_visible_event_at, '缓冲的首个可见事件回放到了新执行上')
    assert.equal(e2.answer_digest, bodyDigestOf('第二轮开工'))
  } finally { await h.f.close() }
})

test('状态先经 status running 离开 starting、之后才来第一段内容：首响时间仍在那一刻写入（补测）', async () => {
  const h = await dispatchHarness()
  try {
    const { executionId, sessionId } = await h.dispatched()
    await h.emit(sessionId, { kind: 'status', state: 'running', ...at(1) })
    assert.equal(h.f.store.get('executions', executionId)?.first_visible_event_at, undefined, 'status 不算可见内容')
    await h.emit(sessionId, { kind: 'text', delta: '内容', ...at(2) })
    assert.ok(h.f.store.get('executions', executionId)?.first_visible_event_at)
  } finally { await h.f.close() }
})

test('T039：轮次结束写入 context_provenance = incomplete（v0.1 CLI 执行器无法观测压缩）', async () => {
  const h = await dispatchHarness()
  try {
    const { executionId, sessionId } = await h.dispatched()
    assert.equal(h.f.store.get('executions', executionId)?.context_provenance, undefined, '轮次结束前不写')
    await h.emit(sessionId, { kind: 'turn_completed', ...at(1) })
    assert.equal(h.f.store.get('executions', executionId)?.context_provenance, 'incomplete')
  } finally { await h.f.close() }
})

test('answer_digest 取最终回答（最后一次工具调用之后的文本），与从日志重建同一口径', async () => {
  const h = await dispatchHarness()
  try {
    const { executionId, sessionId } = await h.dispatched()
    await h.emit(sessionId, { kind: 'text', delta: '我先看看。', ...at(1) })
    await h.emit(sessionId, { kind: 'tool_use', callId: 'c1', name: 'shell', input: {}, ...at(2) })
    await h.emit(sessionId, { kind: 'text', delta: '结论。', ...at(3) })
    await h.emit(sessionId, { kind: 'turn_completed', ...at(4) })
    assert.equal(h.f.store.get('executions', executionId)?.answer_digest, bodyDigestOf('结论。'))
  } finally { await h.f.close() }
})

// ------------------------------------------------ 处理失败：游标只在处理成功后推进

type H = Awaited<ReturnType<typeof dispatchHarness>>

/** 让写 executions 的调用按 `when` 抛错；返回已注入的次数。 */
function failExecutionPuts(h: H, when: (record: Record<string, unknown>, injected: number) => boolean): { readonly injected: number } {
  const original = h.f.store.put.bind(h.f.store)
  const state = { injected: 0 }
  h.f.store.put = (async (t: string, record: Record<string, unknown>) => {
    if (t === 'executions' && when(record, state.injected)) { state.injected += 1; throw new Error('注入故障：executions') }
    return original(t as never, record as never)
  }) as typeof h.f.store.put
  return state
}

async function until(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 500 && !check(); i++) await new Promise(r => setTimeout(r, 2))
  assert.ok(check(), what)
}

test('事件处理抛错：游标不前移，重订阅后该事件重投并落盘；重投不让文本重复累积', async () => {
  const h = await dispatchHarness()
  try {
    const { dispatchId, executionId, sessionId } = await h.dispatched()
    failExecutionPuts(h, (r, n) => n === 0 && r.observed_state === 'running')
    await h.emit(sessionId, { kind: 'text', delta: 'a', ...at(1) })
    await until(() => h.f.store.get('executions', executionId)?.observed_state === 'running', '失败的事件重投后落盘')
    await h.emit(sessionId, { kind: 'turn_completed', ...at(2) })
    await until(() => h.f.store.get('dispatches', dispatchId)?.state === 'settled', '终态落盘')
    assert.equal(h.f.store.get('executions', executionId)?.answer_digest, bodyDigestOf('a'))
  } finally { await h.f.close() }
})

test('同一事件确定性失败：重试有上限，超限后跳过并交给 rebuild 从日志重建，之后的事件照常处理', async () => {
  const rebuilt: string[] = []
  const h = await dispatchHarness({ rebuild: async id => { rebuilt.push(id) } })
  try {
    const { executionId, sessionId } = await h.dispatched()
    const injected = failExecutionPuts(h, r => r.observed_state === 'running')
    await h.emit(sessionId, { kind: 'status', state: 'running', ...at(1) })
    await until(() => rebuilt.length > 0, '超限后走 rebuild')
    assert.deepEqual(rebuilt, [executionId])
    assert.equal(injected.injected, 3, '同一事件最多处理 3 次')
    await h.emit(sessionId, { kind: 'turn_completed', ...at(2) })
    await until(() => h.f.store.get('executions', executionId)?.observed_state === 'completed', '后续事件照常处理')
    assert.equal(injected.injected, 3, '跳过之后不再重试')
  } finally { await h.f.close() }
})

test('attach 回放缓冲事件时抛错：不产生 unhandled rejection，缓冲事件保留到下次处理', async () => {
  const unhandled: unknown[] = []
  const onUnhandled = (reason: unknown) => { unhandled.push(reason) }
  process.on('unhandledRejection', onUnhandled)
  const h = await dispatchHarness()
  try {
    const first = await h.dispatched('m-1', '@codex 先看看')
    await h.emit(first.sessionId, { kind: 'turn_completed', ...at(1) })
    h.executors.onContinue = async req => {
      h.executors.emit(req.sessionId, { kind: 'text', delta: '第二轮开工', ...at(2) })
      await new Promise(r => setTimeout(r, 10))
      injected = failExecutionPuts(h, (r, n) => n === 0 && r.observed_state === 'running')
    }
    let injected = { injected: 0 }
    const second = await h.dispatched('m-2', '@codex 再补')
    await new Promise(r => setTimeout(r, 10))
    await h.emit(second.sessionId, { kind: 'turn_completed', ...at(3) })
    await until(() => h.f.store.get('executions', second.executionId)?.observed_state === 'completed', '终态落盘')
    const e2 = h.f.store.get('executions', second.executionId)
    assert.ok(e2?.first_visible_event_at, '缓冲的首个可见事件没有随失败丢掉')
    assert.equal(e2?.answer_digest, bodyDigestOf('第二轮开工'))
    assert.equal(injected.injected, 1, '确实在回放缓冲事件时注入了故障')
    assert.deepEqual(unhandled, [])
  } finally {
    process.off('unhandledRejection', onUnhandled)
    await h.f.close()
  }
})

test('F008 spec §5：待作答账本——input_request + awaiting_input → waiting_input；running 到达时账本非空不转移；作答后 running 才回 running；双挂起审批优先', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { approvals: true, approvals_active: true })
    const { executionId, sessionId } = await h.dispatched()
    const state = () => h.f.store.get('executions', executionId)?.observed_state
    await h.emit(sessionId, { kind: 'text', delta: '先问一句', ...at(1) })
    await h.emit(sessionId, { kind: 'input_request', requestId: 'q1', prompt: 'Q?', questions: [{ id: 'Q?', question: 'Q?', multiSelect: false, options: [] }], ...at(2) })
    await h.emit(sessionId, { kind: 'status', state: 'awaiting_input', ...at(3) })
    assert.equal(state(), 'waiting_input')
    await h.emit(sessionId, { kind: 'status', state: 'running', ...at(4) })
    assert.equal(state(), 'waiting_input', '账本仍非空：running 只是触发信号')
    await h.emit(sessionId, { kind: 'approval_request', requestId: 'a1', approvalKind: 'command_execution', detail: { command: 'ls' }, ...at(5) })
    assert.equal(state(), 'waiting_approval', '等作答期间来审批：审批优先')
    assert.ok((await h.dispatch.answerApproval({ executionId, requestId: 'a1', decision: 'allow' })).ok)
    await h.emit(sessionId, { kind: 'status', state: 'running', ...at(6) })
    assert.equal(state(), 'waiting_input', '审批答完而提问仍在 → waiting_input')
    assert.ok((await h.dispatch.answerInput({ executionId, requestId: 'q1', action: 'decline' })).ok)
    await h.emit(sessionId, { kind: 'status', state: 'running', ...at(7) })
    assert.equal(state(), 'running')
  } finally { await h.f.close() }
})
