/**
 * F016 T012（`FR-009`, `TR-002`；design §4「Core 读接口」`anchorTurnCalls`）——供能力只读的执行工具调用读取。
 *
 * 在库包的锚点轮读取之上附三样：执行器 id（命令核对按执行器取命令原文与退出码）、`tool/result` 正文、F018 审批记录里按
 * `call_id` 关联的决定（审批拒绝**只看 Core 审批记录**——zcode 被拒的调用在日志里只有关轮补写，DQ-001）。
 * 回送失败的应答不算决定；会话日志读不出 → `found: false` 并带原因，不猜。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { UNRETURNED_TOOL_RESULT_TEXT } from '@qiaozhi/orkest-contracts'
import { approvalOperationIdOf } from '@qiaozhi/orkest-core-domain'

import { SessionEventMapper } from '../../executor-shared/src/mapping.ts'
import { capabilityReadsOf } from '../src/capability-reads.ts'
import { readExecutionCalls } from '../src/logic.ts'
import { dispatchHarness } from './support/dispatch-harness.ts'

type Harness = Awaited<ReturnType<typeof dispatchHarness>>
const t = { at: 0, elapsedMs: 0 }

function sessionLog(sessionId: string, executionId: string) {
  const m = new SessionEventMapper({ sessionId, executorId: 'claude-code', model: 'x' })
  const log: unknown[] = []
  const push = (evs: readonly { type: string; data: unknown }[]) => { for (const e of evs) log.push({ type: e.type, seq: log.length, time: 0, data: e.data }) }
  const use = (callId: string, input: unknown) => push(m.push({ kind: 'tool_use', callId, name: 'Bash', input, ...t }))
  const result = (callId: string, output: unknown, status?: 'completed' | 'failed') => push(m.push({ kind: 'tool_result', callId, output, ...(status === undefined ? {} : { status }), ...t }))
  push(m.beginTurn('本轮', { rpcId: executionId }))
  use('c1', { command: 'echo ok' }); result('c1', 'probe-ok')
  use('c2', { command: 'touch denied' }); result('c2', 'denied by orkest', 'failed')
  use('c3', { command: 'npm run build' }); result('c3', 'built')
  use('c4', { command: 'sleep 9' })
  push(m.push({ kind: 'turn_completed', ...t }))
  return log
}

async function answer(h: Harness, ids: { dispatchId: string; executionId: string }, requestId: string, callId: string, end: 'allow' | 'deny' | 'fail') {
  const opId = approvalOperationIdOf(ids.executionId, requestId)
  await h.f.operations.begin({ operation_id: opId, kind: 'approval', dispatch_id: ids.dispatchId, execution_id: ids.executionId, intent: { request_id: requestId, decision: end === 'fail' ? 'allow' : end, call_id: callId, basis: { kind: 'manual' } } }, h.f.now())
  if (end === 'fail') await h.f.operations.fail(opId, 'protocol', h.f.now())
  else await h.f.operations.settle(opId, end, h.f.now())
  h.f.tick()
}

test('执行器 id、结果正文、按 call_id 关联的审批决定（回送失败不算决定）', async () => {
  const h = await dispatchHarness()
  const ids = await h.dispatched()
  const log = sessionLog(ids.sessionId, ids.executionId)
  await answer(h, ids, '1', 'c2', 'deny')
  await answer(h, ids, '2', 'c3', 'allow')
  await answer(h, ids, '3', 'c4', 'fail')
  const out = await readExecutionCalls({ store: h.f.store, readSessionEvents: async () => log }, ids.executionId)
  assert.ok(!('ok' in out), JSON.stringify(out))
  assert.equal(out.executorId, h.f.store.get('executions', ids.executionId)?.executor_id)
  assert.equal(out.found, true)
  assert.deepEqual(out.calls.map(c => [c.callId, c.result, c.approval ?? null]), [
    ['c1', 'executed', null],
    ['c2', 'unsuccessful', 'denied'],
    ['c3', 'executed', 'allowed'],
    ['c4', 'unknown', null],
  ])
  assert.match(out.calls[0]?.resultText ?? '', /probe-ok/, '结果正文原样带出')
  assert.equal(out.calls[3]?.resultText, UNRETURNED_TOOL_RESULT_TEXT, '没返回的调用：映射层关轮补写的正文原样带出（结果读作 unknown）')
})

test('会话日志读不出：found=false 并带原因；执行不存在：execution_unknown', async () => {
  const h = await dispatchHarness()
  const ids = await h.dispatched()
  const out = await readExecutionCalls({ store: h.f.store, readSessionEvents: async () => { throw new Error('locked') } }, ids.executionId)
  assert.ok(!('ok' in out))
  assert.equal(out.found, false)
  assert.match(out.unreadable ?? '', /locked/)
  const missing = await readExecutionCalls({ store: h.f.store, readSessionEvents: async () => [] }, 'exe_nope')
  assert.ok('ok' in missing && missing.code === 'execution_unknown')
})

test('F016-CODE-058：读不出的原因分永久与暂时——会话不存在 not_found、上游拒绝解析 rejected、其余（锁住 / 取消）transient', async () => {
  const h = await dispatchHarness()
  const ids = await h.dispatched()
  const named = (name: string, message: string) => Object.assign(new Error(message), { name })
  const kindOf = async (error: unknown, signal?: AbortSignal) => {
    const out = await readExecutionCalls({ store: h.f.store, readSessionEvents: async () => { throw error } }, ids.executionId, signal)
    assert.ok(!('ok' in out))
    assert.ok(out.unreadable !== undefined)
    return out.unreadableKind
  }
  // 名字取自 dsh 0.2.1 dsh-session-persistence（按错误名识别，不用 instanceof，同 recovery.ts）。
  assert.equal(await kindOf(named('SessionPersistenceNotFoundError', 'session "ses_x" not found')), 'not_found')
  assert.equal(await kindOf(named('SessionPersistenceCorruptionError', 'stored log is corrupt')), 'rejected')
  assert.equal(await kindOf(named('SessionFormatUnsupportedError', 'format v9 unsupported')), 'rejected')
  assert.equal(await kindOf(new Error('locked')), 'transient')
  const controller = new AbortController()
  controller.abort()
  assert.equal(await kindOf(named('SessionPersistenceNotFoundError', 'x'), controller.signal), 'transient', '已取消：不读日志，按暂时读不出')
})

test('F016-CODE-042：取消信号经能力读接口透传到会话日志读取；已取消 → 不读日志，按读不出返回', async () => {
  const h = await dispatchHarness()
  const ids = await h.dispatched()
  const seen: (AbortSignal | undefined)[] = []
  const reads = capabilityReadsOf({ store: h.f.store, readSessionEvents: async (_sessionId, signal) => { seen.push(signal); return [] } })
  const controller = new AbortController()
  const ok = await reads.executionCalls(ids.executionId, controller.signal)
  assert.ok(!('ok' in ok))
  assert.equal(seen[0], controller.signal, '信号原样传到会话日志读取')
  controller.abort()
  const cancelled = await reads.executionCalls(ids.executionId, controller.signal)
  assert.ok(!('ok' in cancelled))
  assert.equal(seen.length, 1, '已取消不再读日志')
  assert.equal(cancelled.found, false)
  assert.ok(cancelled.unreadable !== undefined)
})

test('结果正文超长时截断到 16 KiB（只供核对与展示，不承载全文）', async () => {
  const h = await dispatchHarness()
  const ids = await h.dispatched()
  const m = new SessionEventMapper({ sessionId: ids.sessionId, executorId: 'claude-code', model: 'x' })
  const log: unknown[] = []
  const push = (evs: readonly { type: string; data: unknown }[]) => { for (const e of evs) log.push({ type: e.type, seq: log.length, time: 0, data: e.data }) }
  push(m.beginTurn('本轮', { rpcId: ids.executionId }))
  push(m.push({ kind: 'tool_use', callId: 'big', name: 'Bash', input: { command: 'cat big' }, ...t }))
  push(m.push({ kind: 'tool_result', callId: 'big', output: 'x'.repeat(40_000), ...t }))
  push(m.push({ kind: 'turn_completed', ...t }))
  const out = await readExecutionCalls({ store: h.f.store, readSessionEvents: async () => log }, ids.executionId)
  assert.ok(!('ok' in out))
  assert.ok((out.calls[0]?.resultText?.length ?? 0) <= 16 * 1024)
})

/**
 * F016-CODE-005：四个执行器的结果正文都是 JSON，截断到 16 KiB 后再解析即失败、退出码丢失。命令证据（命令原文、退出码、输出）
 * 须从**完整正文**取，截断只作用于输出摘录。用真实 `SessionEventMapper` 写日志（Claude、Codex 各一条 20 KB 输出的通过命令）。
 */
for (const executor of ['claude-code', 'codex'] as const) {
  test(`F016-CODE-005 ${executor}：>16 KiB 的 JSON 结果正文——退出码取自完整正文，只截断输出`, async () => {
    const h = await dispatchHarness()
    const ids = await h.dispatched()
    const m = new SessionEventMapper({ sessionId: ids.sessionId, executorId: executor, model: 'x' })
    const log: unknown[] = []
    const push = (evs: readonly { type: string; data: unknown }[]) => { for (const e of evs) log.push({ type: e.type, seq: log.length, time: 0, data: e.data }) }
    const big = 'ok 1 - passes\n'.repeat(1500)
    assert.ok(big.length > 20_000)
    push(m.beginTurn('本轮', { rpcId: ids.executionId }))
    if (executor === 'claude-code') {
      push(m.push({ kind: 'tool_use', callId: 'big', name: 'Bash', input: { command: 'npm test', description: 'd' }, ...t }))
      push(m.push({ kind: 'tool_result', callId: 'big', output: { content: big, isError: false }, status: 'completed', ...t }))
    } else {
      push(m.push({ kind: 'tool_use', callId: 'big', name: 'exec_command', input: { command: "/bin/bash -lc 'npm test'", cwd: '/w', actions: ['npm test'], actionTypes: ['unknown'] }, ...t }))
      push(m.push({ kind: 'tool_result', callId: 'big', output: { aggregatedOutput: big, exitCode: 0, status: 'completed' }, status: 'completed', ...t }))
    }
    push(m.push({ kind: 'turn_completed', ...t }))
    const exec = h.f.store.get('executions', ids.executionId)
    assert.ok(exec !== undefined)
    const store = {
      get: ((table: string, id: string) => (table === 'executions' && id === ids.executionId ? { ...exec, executor_id: executor } : h.f.store.get(table as never, id))) as typeof h.f.store.get,
      list: h.f.store.list.bind(h.f.store),
    }
    const out = await readExecutionCalls({ store, readSessionEvents: async () => log }, ids.executionId)
    assert.ok(!('ok' in out))
    const call = out.calls[0]
    assert.ok((call?.resultText?.length ?? 0) <= 16 * 1024, '展示用正文仍截断')
    assert.equal(call?.commandEvidence?.command, 'npm test')
    assert.equal(call?.commandEvidence?.exitCode, 0, '退出码取自完整正文')
    const output = call?.commandEvidence?.output ?? ''
    assert.ok(output.startsWith('ok 1 - passes') && output.length <= 16 * 1024, '输出摘录取自完整正文并截断')
  })
}
