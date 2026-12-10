/**
 * F005 T005 / FR-001 / AC-001 / NFR-005 — Codex 侧的宿主工具（design §4 适配器映射表 Codex 行、DQ-024）。
 *
 * 帧形状取自 `spikes/handoff-tool-probe/`（C1–C3 实测）：`thread/start.dynamicTools = [{ type: 'function', name,
 * description, inputSchema }]`；调用经反向请求 `item/tool/call`（`{ threadId, turnId, callId, tool, arguments }`）到达，
 * 应答 `{ success, contentItems: [{ type: 'inputText', text }] }`；`thread/resume` 不接受 `dynamicTools`（工具随 thread 持久化）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { HOST_TOOLS_SOURCE_TYPE, type ExecutorEvent, type HostToolSpec } from '@qiaozhi/orkest-contracts'

import { createCodexAdapter } from '../src/index.ts'
import { codexError } from '../src/errors.ts'
import { rejectedByCli } from '../src/session-begin.ts'
import type { AdapterHostToolCall } from '../src/types.ts'
import { EventCollector, FakeRunner, asRecord, waitUntil } from './support.ts'

const HANDOFF: HostToolSpec = {
  name: 'handoff',
  description: '给出本次派工完成后的下一步建议',
  inputSchema: { type: 'object', properties: { action: { type: 'string' } }, additionalProperties: false },
}

const availabilityOf = (events: readonly ExecutorEvent[]) =>
  events.filter(e => e.kind === 'raw' && e.sourceType === HOST_TOOLS_SOURCE_TYPE).map(e => (e as { payload: unknown }).payload)

test('新建会话：thread/start 带 dynamicTools（spike 实测形状），声明值与可用性事件都报 handoff', async () => {
  const runner = new FakeRunner()
  const session = await createCodexAdapter({ runner }).open({
    executionId: 'e1', workspace: '/w', prompt: '做实现', hostTools: [HANDOFF], onHostToolCall: async () => ({ ok: true, text: '' }),
  })
  const collector = new EventCollector(session)
  const params = runner.last.lastFrame('thread/start')?.params
  assert.deepEqual(params?.dynamicTools, [{ type: 'function', name: 'handoff', description: HANDOFF.description, inputSchema: HANDOFF.inputSchema }])
  assert.deepEqual(session.hostToolsDeclared, ['handoff'])
  await waitUntil(() => availabilityOf(collector.events).length > 0, 2000, '可用性事件')
  assert.deepEqual(availabilityOf(collector.events), [{ available: ['handoff'] }])
})

test('未登记：thread/start 没有 dynamicTools 键、不报可用性（与 F002 现状一致）', async () => {
  const runner = new FakeRunner()
  const session = await createCodexAdapter({ runner }).open({ executionId: 'e1', workspace: '/w', prompt: '做实现' })
  const collector = new EventCollector(session)
  assert.equal('dynamicTools' in asRecord(runner.last.lastFrame('thread/start')?.params), false)
  assert.equal(session.hostToolsDeclared, undefined)
  await new Promise(resolve => { setTimeout(resolve, 20) })
  assert.deepEqual(availabilityOf(collector.events), [])
})

test('item/tool/call：参数交给回调（via=callback），判定按 spike 形状回给 CLI；判定不通过 → success:false', async () => {
  const runner = new FakeRunner()
  const calls: AdapterHostToolCall[] = []
  const verdicts = [{ ok: false as const, text: '校验未通过：combo_unknown' }, { ok: true as const, text: '已记录' }]
  const session = await createCodexAdapter({ runner }).open({
    executionId: 'e1', workspace: '/w', prompt: '做实现', hostTools: [HANDOFF],
    onHostToolCall: async call => { calls.push(call); return verdicts.shift() as { ok: boolean; text: string } as never },
  })
  const server = runner.last
  const threadId = session.sessionRef.sessionId
  const args = { action: 'next_member', combo_ref: 'x', mode: 'verify', reason: 'r' }
  server.serverRequest(901, 'item/tool/call', { threadId, turnId: 'turn-1', callId: 'c1', namespace: null, tool: 'handoff', arguments: args })
  server.serverRequest(902, 'item/tool/call', { threadId, turnId: 'turn-1', callId: 'c2', namespace: null, tool: 'handoff', arguments: args })
  await waitUntil(() => server.responses.length >= 2, 2000, '两次应答')
  assert.deepEqual(calls, [
    { toolName: 'handoff', args, via: 'callback' },
    { toolName: 'handoff', args, via: 'callback' },
  ])
  const byId = (id: number) => server.responses.find(r => r.id === id)?.result
  assert.deepEqual(byId(901), { success: false, contentItems: [{ type: 'inputText', text: '校验未通过：combo_unknown' }] })
  assert.deepEqual(byId(902), { success: true, contentItems: [{ type: 'inputText', text: '已记录' }] })
  assert.equal(server.responses.some(r => r.error !== undefined), false, '不得再回 -32601')
})

test('没有回调（未登记）而模型仍调用 → success:false「宿主未接收该工具」，不悬挂', async () => {
  const runner = new FakeRunner()
  const session = await createCodexAdapter({ runner }).open({ executionId: 'e1', workspace: '/w', prompt: '做实现' })
  const server = runner.last
  server.serverRequest(903, 'item/tool/call', { threadId: session.sessionRef.sessionId, turnId: 'turn-1', callId: 'c', tool: 'handoff', arguments: {} })
  await waitUntil(() => server.responses.length >= 1, 2000, '应答')
  assert.deepEqual(server.responses[0]?.result, { success: false, contentItems: [{ type: 'inputText', text: '宿主未接收该工具' }] })
})

test('NFR-005：dynamicTools 被 CLI 拒绝 → 不带工具重试一次 thread/start，派工照常，可用性报 [] + cli_rejected', async () => {
  const runner = new FakeRunner(undefined, server => {
    server.handlers.set('thread/start', params => {
      if (params.dynamicTools !== undefined) throw new Error('unknown field `dynamicTools`')
      server.threadSeq += 1
      return { thread: { id: `th-${server.threadSeq}`, status: { type: 'idle' } }, approvalPolicy: 'on-request', sandbox: {} }
    })
  })
  const session = await createCodexAdapter({ runner }).open({
    executionId: 'e1', workspace: '/w', prompt: '做实现', hostTools: [HANDOFF], onHostToolCall: async () => ({ ok: true, text: '' }),
  })
  const collector = new EventCollector(session)
  const starts = runner.last.frames.filter(f => f.method === 'thread/start')
  assert.equal(starts.length, 2, '只重试一次')
  assert.ok(starts[0]?.params?.dynamicTools !== undefined)
  assert.equal('dynamicTools' in asRecord(starts[1]?.params), false)
  assert.ok(runner.last.frames.some(f => f.method === 'turn/start'), '派工照常执行')
  assert.deepEqual(session.hostToolsDeclared, [])
  await waitUntil(() => availabilityOf(collector.events).length > 0, 2000, '可用性事件')
  assert.deepEqual(availabilityOf(collector.events), [{ available: [], reason: 'cli_rejected' }])
})

test('thread/resume 拉起（接管 / 续接）：不带 dynamicTools、不报可用性、声明值 undefined（Core 走继承）', async () => {
  const runner = new FakeRunner()
  const session = await createCodexAdapter({ runner }).open({
    executionId: 'takeover-x', workspace: '/w', prompt: '', resumeSessionId: 'th-old', hostTools: [HANDOFF],
    onHostToolCall: async () => ({ ok: true, text: '' }),
  })
  const collector = new EventCollector(session)
  assert.equal('dynamicTools' in asRecord(runner.last.lastFrame('thread/resume')?.params), false)
  assert.equal(session.hostToolsDeclared, undefined)
  await new Promise(resolve => { setTimeout(resolve, 20) })
  assert.deepEqual(availabilityOf(collector.events), [])
})

test('F005-CODE-014：只有 CLI 明确拒绝（JSON-RPC 错误应答）才不带工具重试；超时 / 进程退出不重试（不把会话永久标成 cli_rejected）', () => {
  assert.equal(rejectedByCli(codexError('protocol', 'codex thread/start: unknown field `dynamicTools`', { code: -32602, message: 'unknown field' })), true)
  assert.equal(rejectedByCli(codexError('protocol', 'codex thread/start: 超过 60000ms 未响应（timeout）')), false, '超时：CLI 侧可能已建出带工具的 thread')
  assert.equal(rejectedByCli(codexError('process_exit', 'codex app-server 连接已关闭')), false)
  assert.equal(rejectedByCli(new Error('随便什么')), false)
})

test('F005-CODE-014：带工具的 thread/start 失败但不是 CLI 拒绝（进程还活着，应答形状不对 / 超时这一类）→ 不做不带工具的重试', async () => {
  const runner = new FakeRunner(undefined, server => {
    server.handlers.set('thread/start', () => ({ unexpected: true }))
  })
  await assert.rejects(createCodexAdapter({ runner }).open({
    executionId: 'e1', workspace: '/w', prompt: '做实现', hostTools: [HANDOFF], onHostToolCall: async () => ({ ok: true, text: '' }),
  }))
  assert.equal(runner.last.frames.filter(f => f.method === 'thread/start').length, 1, '没有重试')
})
