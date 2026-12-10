/**
 * F018 T026（`FR-008`、`TR-001`、`TR-002`、`AC-006`）— 审批记录的读时派生。
 *
 * 会话日志用 F002 **真实映射器**（含 T016 的结果状态保真与入参补充落盘）写出，派生只读持久日志与 Core 存储，不碰执行器事件流：
 * - Orkest 应答取 operation intent（依据、摘要、决定、红线 id），旧记录读作「人工 · 无摘要」；
 * - CLI 自行处理的调用按 `call_id` 与应答关联，对不上的按结果分「已执行 / 未成功 / 未知」；排除宿主工具；入参缺失标出、补充即补齐；
 * - 同命令两次调用、同一输出不同终态可区分；关轮补写 / 上游修复补写 / 无结果为「未知」；执行结束、宿主重启后照常可读。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { UNRETURNED_TOOL_RESULT_TEXT } from '@qiaozhi/orkest-contracts'
import { approvalOperationIdOf } from '@qiaozhi/orkest-core-domain'

import { SessionEventMapper } from '../../executor-shared/src/mapping.ts'
import { readApprovalTrace } from '../src/logic.ts'
import type { ApprovalTrace } from '../src/logic.ts'
import { at, dispatchHarness } from './support/dispatch-harness.ts'

type Harness = Awaited<ReturnType<typeof dispatchHarness>>
const t = { at: 0, elapsedMs: 0 }

/** 用真实映射器写一个会话日志：先一轮别的执行（不得混进来），再本执行的一轮。 */
function sessionLog(sessionId: string, executionId: string) {
  const m = new SessionEventMapper({ sessionId, executorId: 'claude-code', model: 'x' })
  const log: unknown[] = []
  const push = (evs: readonly { type: string; data: unknown }[]) => { for (const e of evs) log.push({ type: e.type, seq: log.length, time: 0, data: e.data }) }
  const use = (callId: string, name: string, input: unknown) => push(m.push({ kind: 'tool_use', callId, name, input, ...t }))
  const result = (callId: string, output: unknown, status?: 'completed' | 'failed') => push(m.push({ kind: 'tool_result', callId, output, ...(status === undefined ? {} : { status }), ...t }))
  push(m.beginTurn('上一轮', { rpcId: 'exe_earlier' }))
  use('old-1', 'Bash', { command: 'ls' }); result('old-1', 'a')
  push(m.push({ kind: 'turn_completed', ...t }))
  push(m.beginTurn('本轮', { rpcId: executionId }))
  use('c1', 'Bash', { command: 'npm test' }); result('c1', 'ok')
  use('c2', 'Bash', { command: 'npm test' }); result('c2', 'ok', 'failed')
  use('c3', 'Bash', { command: 'git push --force origin main' }); result('c3', '用户拒绝', 'failed')
  use('c4', 'Bash', { command: 'rm -rf /tmp/x' }); result('c4', 'Permission denied', 'failed')
  use('c5', 'read', {}); push(m.push({ kind: 'tool_input', callId: 'c5', input: { path: '/repo/README.md' }, ...t })); result('c5', '# README')
  use('h1', 'mcp__orkest__handoff', { summary: 's' }); result('h1', 'ok')
  use('h2', 'orkest_handoff', { summary: 's' }); result('h2', 'ok')
  use('h3', 'handoff', { summary: 's' }); result('h3', 'ok')
  use('c6', 'glob', {}); result('c6', 'x')
  use('c7', 'Bash', { command: 'npm run build' }); result('c7', 'built')
  use('c8', 'Bash', { command: 'sleep 100' })
  push(m.push({ kind: 'status', state: 'stopped', ...t }))
  return log
}

/** 写一条审批 operation（与 F018 应答路径同形的 intent）。 */
async function answer(h: Harness, ids: { dispatchId: string; executionId: string }, requestId: string, intent: Record<string, unknown>, end: { settle: 'allow' | 'deny' } | { fail: string }) {
  const opId = approvalOperationIdOf(ids.executionId, requestId)
  await h.f.operations.begin({ operation_id: opId, kind: 'approval', dispatch_id: ids.dispatchId, execution_id: ids.executionId, intent: { request_id: requestId, ...intent } }, h.f.now())
  if ('settle' in end) await h.f.operations.settle(opId, end.settle, h.f.now())
  else await h.f.operations.fail(opId, end.fail, h.f.now())
  h.f.tick()
}

async function scenario() {
  const h = await dispatchHarness()
  const ids = await h.dispatched()
  const logs = new Map<string, readonly unknown[]>([[ids.sessionId, sessionLog(ids.sessionId, ids.executionId)]])
  const reads: string[] = []
  const readSessionEvents = async (id: string) => { reads.push(id); const l = logs.get(id); if (l === undefined) throw new Error(`no log ${id}`); return l }
  const subject = { tool: 'Bash', call_id: 'c3', command: 'git push --force origin main', cwd: '/repo', cwd_source: 'per_command' }
  await answer(h, ids, '1', { decision: 'deny', call_id: 'c3', subject, basis: { kind: 'manual', red_line_id: 'force_push' }, action: {} }, { settle: 'deny' })
  await answer(h, ids, '2', { decision: 'allow', call_id: 'c7', subject: { tool: 'Bash', call_id: 'c7', command: 'npm run build', cwd_source: 'per_command' }, basis: { kind: 'tier_auto', ref: 'auto' } }, { settle: 'allow' })
  await answer(h, ids, '3', { decision: 'allow', session_id: ids.sessionId }, { settle: 'allow' }) // F018 之前的旧记录
  await answer(h, ids, '4', { decision: 'allow', call_id: 'c10', basis: { kind: 'rule', ref: 'apr_x' } }, { fail: 'protocol' })
  return { h, ids, logs, reads, readSessionEvents }
}

function assertTrace(trace: ApprovalTrace, ids: { dispatchId: string; executionId: string }) {
  assert.deepEqual(trace.answered.map(a => [a.requestId, a.callId ?? null, a.basis.kind, a.outcome, a.redLineId ?? null, a.callResult ?? null]), [
    ['1', 'c3', 'manual', 'denied', 'force_push', 'unsuccessful'],
    ['2', 'c7', 'tier_auto', 'allowed', null, 'executed'],
    ['3', null, 'manual', 'allowed', null, null],
    ['4', 'c10', 'rule', 'not_delivered', null, null],
  ])
  assert.equal(trace.answered[0]?.subject?.command, 'git push --force origin main', '应答带调用摘要')
  assert.equal(trace.answered[2]?.subject, undefined, '旧记录：人工 · 无摘要')
  assert.equal(trace.answered[3]?.failureCode, 'protocol')
  assert.equal(trace.answersWithoutCallId, 1)
  assert.ok(trace.answered.every(a => a.dispatchId === ids.dispatchId && a.executionId === ids.executionId))
  assert.deepEqual(trace.cliHandled.map(c => [c.callId, c.tool, c.outcome, c.brief ?? null, c.inputMissing, c.inputSupplemented]), [
    ['c1', 'Bash', 'cli_executed', 'npm test', false, false],
    ['c2', 'Bash', 'cli_unsuccessful', 'npm test', false, false],
    ['c4', 'Bash', 'cli_unsuccessful', 'rm -rf /tmp/x', false, false],
    ['c5', 'read', 'cli_executed', '/repo/README.md', false, true],
    ['c6', 'glob', 'cli_executed', null, true, false],
    ['c8', 'Bash', 'unknown', 'sleep 100', false, false],
  ])
  assert.equal(trace.cliHandled.find(c => c.callId === 'c6')?.inputJson, undefined, '入参未记录：不给入参、不猜')
  assert.deepEqual(trace.unreadable, [])
}

test('派生：应答取 intent；CLI 自行处理按 call_id 关联、按结果分类；同命令两次可区分；宿主工具排除；补充入参补齐；关轮补写为未知', async () => {
  const { h, ids, readSessionEvents } = await scenario()
  try {
    const trace = await readApprovalTrace({ store: h.f.store, readSessionEvents }, { executionId: ids.executionId })
    assert.ok(!('ok' in trace), JSON.stringify(trace))
    assertTrace(trace, ids)
    assert.ok(!trace.cliHandled.some(c => c.callId === 'old-1'), '只看本执行的锚点轮')
  } finally { await h.f.close() }
})

test('范围：按派工、按任务给出同一份记录；范围不存在 → 结构化拒绝', async () => {
  const { h, ids, readSessionEvents, reads } = await scenario()
  try {
    const deps = { store: h.f.store, readSessionEvents }
    for (const scope of [{ dispatchId: ids.dispatchId }, { taskId: h.task.task_id }]) {
      const trace = await readApprovalTrace(deps, scope)
      assert.ok(!('ok' in trace), JSON.stringify(trace))
      assertTrace(trace, ids)
    }
    const codes = await Promise.all([{ executionId: 'exe_nope' }, { dispatchId: 'dsp_nope' }, { taskId: 'tsk_nope' }, {} as never].map(s => readApprovalTrace(deps, s)))
    assert.deepEqual(codes.map(r => ('ok' in r ? r.code : 'ok')), ['execution_unknown', 'dispatch_not_found', 'task_not_found', 'invalid_input'])
    assert.ok(reads.length >= 2)
  } finally { await h.f.close() }
})

test('执行结束、宿主重启后仍可读：只读持久日志与 Core 存储，结论不变', async () => {
  const { h, ids, readSessionEvents } = await scenario()
  let close = () => h.f.close()
  try {
    await h.emit(ids.sessionId, { kind: 'turn_completed', ...at(5) })
    assert.equal(h.f.store.get('executions', ids.executionId)?.observed_state, 'completed')
    const before = await readApprovalTrace({ store: h.f.store, readSessionEvents }, { executionId: ids.executionId })
    const restarted = await h.restart()
    close = () => restarted.f.close()
    const after = await readApprovalTrace({ store: restarted.f.store, readSessionEvents }, { executionId: ids.executionId })
    assert.ok(!('ok' in after), JSON.stringify(after))
    assertTrace(after, ids)
    assert.deepEqual(after, before)
  } finally { await close() }
})

test('日志读不出：应答照常列出，执行进 unreadable（不猜）；已结束却找不到锚点同样列出原因', async () => {
  const { h, ids } = await scenario()
  try {
    const broken = await readApprovalTrace({ store: h.f.store, readSessionEvents: async () => { throw new Error('EIO') } }, { executionId: ids.executionId })
    assert.ok(!('ok' in broken))
    assert.deepEqual([broken.answered.length, broken.cliHandled.length, broken.unreadable[0]?.reason], [4, 0, '会话日志不可读：EIO'])
    const running = await readApprovalTrace({ store: h.f.store, readSessionEvents: async () => [] }, { executionId: ids.executionId })
    assert.deepEqual('ok' in running ? null : running.unreadable, [], '进行中的执行还没写下锚点：没有记录，不算读不出')
    await h.emit(ids.sessionId, { kind: 'turn_completed', ...at(5) })
    const ended = await readApprovalTrace({ store: h.f.store, readSessionEvents: async () => [] }, { executionId: ids.executionId })
    assert.equal('ok' in ended ? null : ended.unreadable[0]?.reason, '会话日志里找不到本次执行的锚点')
  } finally { await h.f.close() }
})

test('F035：V4 形状的结果（role:tool，错误标志在消息上）——执行 / 未成功 / 补写常量为未知；0.2.1 上游补写按错误码认（id 前缀随原因变化）', async () => {
  const h = await dispatchHarness()
  try {
    const ids = await h.dispatched()
    const call = (callId: string) => ({ type: 'tool/call', data: { turn: 1, step: 1, callId, name: 'Bash', arguments: JSON.stringify({ command: `echo ${callId}` }) } })
    const v4 = (callId: string, text: string, extra: { isError?: boolean; id?: string; code?: string } = {}) => ({
      type: 'tool/result',
      data: {
        turn: 1, step: 1,
        message: { id: extra.id ?? `m-${callId}`, role: 'tool', toolCallId: callId, source: { kind: 'tool', callId }, ...(extra.isError === true ? { isError: true } : {}), content: [{ type: 'text', text }] },
        ...(extra.code === undefined ? {} : { error: { name: 'ToolOutcomeUnknownError', code: extra.code } }),
      },
    })
    const log = [
      { type: 'user/message', data: { source: { kind: 'user', rpcId: ids.executionId } } },
      { type: 'turn/start', data: { turn: 1 } },
      call('ok'), v4('ok', 'done'),
      call('bad'), v4('bad', 'exit 1', { isError: true }),
      call('cut'), v4('cut', UNRETURNED_TOOL_RESULT_TEXT, { isError: true }),
      call('forked'), v4('forked', 'The tool call was interrupted …', { isError: true, id: 'forked-tool-result-forked-7', code: 'TOOL_OUTCOME_UNKNOWN' }),
      call('ns'), v4('ns', 'not started', { isError: true, id: 'interrupted-tool-result-ns-9', code: 'TOOL_NOT_STARTED' }),
    ]
    const trace = await readApprovalTrace({ store: h.f.store, readSessionEvents: async () => log }, { executionId: ids.executionId })
    assert.ok(!('ok' in trace))
    assert.deepEqual(trace.cliHandled.map(c => [c.callId, c.outcome]), [
      ['ok', 'cli_executed'], ['bad', 'cli_unsuccessful'], ['cut', 'unknown'], ['forked', 'unknown'], ['ns', 'unknown'],
    ])
  } finally { await h.f.close() }
})

test('未知的几种来源：无结果、契约常量补写、上游崩溃修复补写、F018 之前的补写正文；普通出错仍是未成功', async () => {
  const h = await dispatchHarness()
  try {
    const ids = await h.dispatched()
    const call = (turn: number, callId: string) => ({ type: 'tool/call', data: { turn, step: 1, callId, name: 'Bash', arguments: JSON.stringify({ command: `echo ${callId}` }) } })
    const res = (turn: number, callId: string, text: string, extra: { isError?: boolean; id?: string; v4?: boolean } = {}) => ({
      type: 'tool/result',
      data: {
        turn, step: 1,
        message: {
          id: extra.id ?? `m-${callId}`, role: 'user', source: { kind: 'tool', callId }, ...(extra.v4 === true ? { isError: true } : {}),
          content: [{ type: 'tool-result', toolCallId: callId, content: [{ type: 'text', text }], ...(extra.isError === true ? { isError: true } : {}) }],
        },
        ...(extra.id?.startsWith('interrupted-tool-result-') === true ? { error: { code: 'tool_outcome_unknown' } } : {}),
      },
    })
    const log = [
      { type: 'user/message', data: { source: { kind: 'user', rpcId: ids.executionId } } },
      { type: 'turn/start', data: { turn: 1 } },
      call(1, 'n1'),
      call(1, 'u1'), res(1, 'u1', UNRETURNED_TOOL_RESULT_TEXT, { isError: true }),
      call(1, 'u2'), res(1, 'u2', 'The tool call was interrupted …', { isError: true, id: 'interrupted-tool-result-u2-9' }),
      call(1, 'u3'), res(1, 'u3', '执行被停止，工具未返回结果。', { isError: true }),
      call(1, 'u4'), res(1, 'u4', '执行出错（rate_limited），工具未返回结果。', { isError: true }),
      call(1, 'e1'), res(1, 'e1', 'exit 1', { v4: true }),
      call(1, 'e2'), res(1, 'e2', '执行被停止，工具未返回结果。'),
    ]
    const trace = await readApprovalTrace({ store: h.f.store, readSessionEvents: async () => log }, { executionId: ids.executionId })
    assert.ok(!('ok' in trace))
    assert.deepEqual(trace.cliHandled.map(c => [c.callId, c.outcome]), [
      ['n1', 'unknown'], ['u1', 'unknown'], ['u2', 'unknown'], ['u3', 'unknown'], ['u4', 'unknown'], ['e1', 'cli_unsuccessful'], ['e2', 'cli_executed'],
    ])
  } finally { await h.f.close() }
})

test('F008 FR-004：适配器取不到入参时的标注（toolInputUnavailable）按「入参未记录」处理，不当成真实入参', async () => {
  const { toolInputUnavailable } = await import('@qiaozhi/orkest-contracts')
  const h = await dispatchHarness()
  try {
    const ids = await h.dispatched()
    const m = new SessionEventMapper({ sessionId: ids.sessionId, executorId: 'zcode', model: 'x' })
    const log: unknown[] = []
    const push = (evs: readonly { type: string; data: unknown }[]) => { for (const e of evs) log.push({ type: e.type, seq: log.length, time: 0, data: e.data }) }
    push(m.beginTurn('本轮', { rpcId: ids.executionId }))
    push(m.push({ kind: 'tool_use', callId: 'z1', name: 'Agent', input: toolInputUnavailable('zcode 未提供该工具调用的入参（补取失败）'), ...t }))
    push(m.push({ kind: 'tool_result', callId: 'z1', output: 'ok', status: 'completed', ...t }))
    push(m.push({ kind: 'turn_completed', ...t }))
    const trace = await readApprovalTrace({ store: h.f.store, readSessionEvents: async () => log }, { executionId: ids.executionId })
    assert.ok(!('ok' in trace))
    const call = trace.cliHandled.find(c => c.callId === 'z1')
    assert.deepEqual([call?.inputMissing, call?.inputJson], [true, undefined])
  } finally { await h.f.close() }
})

test('F008 FR-005：标注之后入参晚到（tool_input 补充）→ 留痕记「已补充」，不再是「入参未记录」', async () => {
  const { toolInputUnavailable } = await import('@qiaozhi/orkest-contracts')
  const h = await dispatchHarness()
  try {
    const ids = await h.dispatched()
    const m = new SessionEventMapper({ sessionId: ids.sessionId, executorId: 'zcode', model: 'x' })
    const log: unknown[] = []
    const push = (evs: readonly { type: string; data: unknown }[]) => { for (const e of evs) log.push({ type: e.type, seq: log.length, time: 0, data: e.data }) }
    push(m.beginTurn('本轮', { rpcId: ids.executionId }))
    push(m.push({ kind: 'tool_use', callId: 'z2', name: 'Read', input: toolInputUnavailable('补取失败'), ...t }))
    push(m.push({ kind: 'tool_input', callId: 'z2', input: { file_path: '/repo/README.md' }, ...t }))
    push(m.push({ kind: 'tool_result', callId: 'z2', output: '# README', status: 'completed', ...t }))
    push(m.push({ kind: 'turn_completed', ...t }))
    const trace = await readApprovalTrace({ store: h.f.store, readSessionEvents: async () => log }, { executionId: ids.executionId })
    assert.ok(!('ok' in trace))
    const call = trace.cliHandled.find(c => c.callId === 'z2')
    assert.deepEqual([call?.inputMissing, call?.inputSupplemented, call?.brief], [false, true, '/repo/README.md'])
  } finally { await h.f.close() }
})
