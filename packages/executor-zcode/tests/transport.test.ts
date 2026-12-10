/**
 * F008 FR-005 / FR-006 / design §4 反向请求处理表 —— NDJSON 传输：
 * 同一 `params.requestId` 的重发（新的 wire id，门前探针 Q1）只交给处理器一次，应答回给**最近一条**报文的 wire id，
 * 应答后再到的重发补回同一应答；未登记的方法回 `-32601` 并进诊断；非协议行进诊断不当协议错误；错误应答保留 code / data。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { ZcodeConnection, ZcodeRpcError } from '../src/transport.ts'
import { FakeZcodeProcess, evidenceWire, until } from './support/fake-zcode.ts'

test('重发去重（Q1 固件：同一 requestId 三条报文、三个 wire id）：处理器只调一次，应答回给最近一条', async () => {
  const proc = new FakeZcodeProcess()
  const conn = new ZcodeConnection(proc)
  const asks = evidenceWire('gate-q1-question.log').filter(w => w.direction === 'in' && w.message.method === 'interaction/requestUserInput').map(w => w.message)
  assert.equal(new Set(asks.map(a => a.id)).size >= 2, true, '固件里应有多个 wire id')
  assert.equal(new Set(asks.map(a => (a.params as { requestId?: string }).requestId)).size, 1, '固件里只有一个 requestId')
  let calls = 0
  let release!: () => void
  conn.handle('interaction/requestUserInput', async () => { calls += 1; await new Promise<void>(r => { release = r }); return { result: { action: 'decline' } } })
  for (const ask of asks) proc.push(ask)
  await until(() => calls === 1)
  await new Promise(r => setTimeout(r, 20))
  assert.equal(calls, 1)
  release()
  const last = asks.at(-1)
  await until(() => proc.written.some(m => m.id === last?.id))
  const replies = proc.written.filter(m => m.method === undefined)
  assert.deepEqual(replies.map(r => r.id), [last?.id])
  assert.deepEqual(replies[0]?.result, { action: 'decline' })
  // 应答之后又来一条重发：原样补回同一应答，处理器不再被调用。
  proc.push({ id: 'server-99', method: 'interaction/requestUserInput', params: asks[0]?.params ?? {} })
  await until(() => proc.written.some(m => m.id === 'server-99'))
  assert.equal(calls, 1)
  assert.deepEqual(proc.written.find(m => m.id === 'server-99')?.result, { action: 'decline' })
})

test('未登记的反向请求：回 -32601 并进诊断（不静默）', async () => {
  const proc = new FakeZcodeProcess()
  const diags: { kind: string; detail: Record<string, unknown> }[] = []
  new ZcodeConnection(proc, { diagnostic: (kind, detail) => { diags.push({ kind, detail }) } })
  const reply = await proc.reverse('interaction/requestOfficialMcpAuthHeaders', { mcpKey: 'image_search', requestId: 'official-mcp-auth:1' })
  assert.equal(reply.error?.code, -32601)
  assert.deepEqual(diags, [{ kind: 'unhandled-reverse-request', detail: { method: 'interaction/requestOfficialMcpAuthHeaders' } }])
})

test('不带 requestId 的反向请求（偏好）不去重：每次都应答', async () => {
  const proc = new FakeZcodeProcess()
  const conn = new ZcodeConnection(proc)
  let calls = 0
  conn.handle('session/requestRuntimePreferences', () => { calls += 1; return { result: { ok: calls } } })
  const a = await proc.reverse('session/requestRuntimePreferences', { scope: 'runtime-materialization' })
  const b = await proc.reverse('session/requestRuntimePreferences', { scope: 'user-execution' })
  assert.equal(calls, 2)
  assert.deepEqual([a.result, b.result], [{ ok: 1 }, { ok: 2 }])
})

test('处理器抛错：回 -32603，不让请求挂起', async () => {
  const proc = new FakeZcodeProcess()
  const conn = new ZcodeConnection(proc)
  conn.handle('interaction/requestPermission', () => { throw new Error('boom') })
  const reply = await proc.reverse('interaction/requestPermission', { requestId: 'p1' })
  assert.equal(reply.error?.code, -32603)
})

test('请求 / 应答配对；错误应答保留 code 与 data（-32031 分类依据）；非协议行进诊断', async () => {
  const proc = new FakeZcodeProcess()
  const diags: string[] = []
  const conn = new ZcodeConnection(proc, { diagnostic: kind => { diags.push(kind) } })
  proc.handlers.set('session/send', () => ({ error: { code: -32031, message: '历史任务使用的模型已不可用', data: { code: 'ZCODE_RUNTIME_MODEL_UNAVAILABLE' } } }))
  proc.push('[desktop launcher] hello')
  const error = await conn.request('session/send', { sessionId: 's' }, 1000).then(() => undefined, (e: unknown) => e)
  assert.ok(error instanceof ZcodeRpcError)
  assert.equal(error.code, -32031)
  assert.deepEqual(error.data, { code: 'ZCODE_RUNTIME_MODEL_UNAVAILABLE' })
  assert.deepEqual(diags, ['non-protocol-line'])
  assert.deepEqual(await conn.request('session/subscribe', { sessionId: 's' }, 1000), { eventSeq: 0, events: [], sessionId: 'sess_4a1c0e5f-25c5-4b28-96c0-e44bc4493fb3' })
})

test('进程退出：在途请求以错误结束，之后的请求立即拒绝', async () => {
  const proc = new FakeZcodeProcess()
  const conn = new ZcodeConnection(proc)
  proc.handlers.set('session/create', () => new Promise(() => undefined))
  const pending = conn.request('session/create', {}, 5000).then(() => 'ok', (e: unknown) => (e as Error).message)
  proc.kill(1)
  assert.match(await pending, /退出/u)
  await until(() => conn.closed)
  await assert.rejects(conn.request('session/read', {}, 1000), /已退出/u)
})

test('通知分发给观察者（session/event 与 state.updated 都交出，由会话决定取舍）', async () => {
  const proc = new FakeZcodeProcess()
  const seen: string[] = []
  new ZcodeConnection(proc, { notification: method => { seen.push(method) } })
  proc.event('turn.started')
  proc.push({ method: 'state.updated', params: { patch: {} } })
  await until(() => seen.length === 2)
  assert.deepEqual(seen, ['session/event', 'state.updated'])
})
