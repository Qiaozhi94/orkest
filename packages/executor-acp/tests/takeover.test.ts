/**
 * F007 T012 / FR-007 / AC-003 —— 接管：声明了 resume 用 `session/resume`（零重放，gate-p6）；否则 `session/load` 并把回执之前的
 * 重放**整段丢弃**（不进事件流 → 不写日志、不进 Room，轮次数不变）；接管带记录的 cwd 与 mcpServers；接管本身不发 prompt。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { openSession } from './support/harness.ts'
import { INIT_RESULT, SESSION_ID, tick, waitFor } from './support/fake-agent.ts'

const RESUME = { resumeSessionId: SESSION_ID, prompt: '', workspace: '/recorded/workspace' }

test('resume 接管：session/resume 带记录的 cwd；不发 prompt；只有 status 与诊断 raw，没有时间线条目', async () => {
  const h = openSession(RESUME)
  await h.until(e => e.kind === 'status' && e.state === 'ready')
  assert.deepEqual(h.proc.requests('session/resume')[0]?.params, { sessionId: SESSION_ID, cwd: '/recorded/workspace', mcpServers: [] })
  assert.equal(h.proc.requests('session/load').length, 0)
  assert.equal(h.proc.requests('session/prompt').length, 0)
  assert.deepEqual(h.events.filter(e => e.kind !== 'status' && e.kind !== 'raw'), [])
  assert.equal(h.session.sessionRef.sessionId, SESSION_ID)
})

test('未声明 resume → session/load；回执之前的重放（user / thought / tool / message）整段丢弃', async () => {
  const h = openSession({
    ...RESUME,
    configure: proc => {
      proc.handlers.set('initialize', () => ({ ...INIT_RESULT, agentCapabilities: { ...INIT_RESULT.agentCapabilities, sessionCapabilities: {} } }))
      proc.handlers.set('session/load', async () => {
        proc.update({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Use bash to run exactly: echo ORKEST_DENY_PROBE' } })
        proc.update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'old thought' } })
        proc.update({ sessionUpdate: 'tool_call', toolCallId: 'call_old', title: 'bash', kind: 'execute', status: 'pending' })
        proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 'call_old', status: 'failed' })
        proc.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'old answer' } })
        await tick(10)
        return { configOptions: [] }
      })
    },
  })
  await h.until(e => e.kind === 'status' && e.state === 'ready')
  assert.equal(h.proc.requests('session/load').length, 1)
  assert.deepEqual(h.events.filter(e => e.kind !== 'status' && e.kind !== 'raw'), [], '重放不进事件流')
  const suppressed = h.events.find(e => e.kind === 'raw' && e.sourceType === 'orkest/replay-suppressed') as { payload: { dropped: number } }
  assert.equal(suppressed.payload.dropped, 5)
  h.proc.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'live' } })
  await h.until(e => e.kind === 'text')
})

test('接管重带 mcpServers（宿主工具桩）', async () => {
  const h = openSession({
    ...RESUME,
    hostToolPrefix: 'orkest_',
    hostTools: { names: ['handoff'], preflight: Promise.resolve({ ok: true }), mcpServer: { name: 'orkest', command: 'node', args: ['stub'], env: [] }, onCall: async () => ({ ok: true, text: '' }) },
  })
  await h.until(e => e.kind === 'status' && e.state === 'ready')
  const servers = (h.proc.requests('session/resume')[0]?.params?.['mcpServers'] ?? []) as { name: string }[]
  assert.deepEqual(servers.map(s => s.name), ['orkest'])
})

test('既不支持 resume 也不支持 load：接管明确失败（protocol），不新起会话', async () => {
  const h = openSession({ ...RESUME, configure: proc => { proc.handlers.set('initialize', () => ({ ...INIT_RESULT, agentCapabilities: { loadSession: false, sessionCapabilities: {} } })) } })
  const error = await h.until(e => e.kind === 'error') as { message: string }
  assert.match(error.message, /无法接管/u)
  await waitFor(() => h.proc.terminated > 0)
  assert.equal(h.proc.requests('session/new').length, 0)
})

test('接管后续派：同一会话发 prompt', async () => {
  const h = openSession(RESUME)
  await h.until(e => e.kind === 'status' && e.state === 'ready')
  await h.session.continue('上一轮让你运行的命令是什么？')
  assert.equal(h.proc.requests('session/prompt')[0]?.params?.['sessionId'], SESSION_ID)
})

test('回归（旅程 J3 发现）：接管握手未完成就续派——等握手完成后照常发 prompt，不以 not_ready 拒绝', async () => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const h = openSession({ ...RESUME, configure: proc => { proc.handlers.set('initialize', async () => { await gate; return INIT_RESULT }) } })
  const continued = h.session.continue('接着来')
  await tick(20)
  assert.equal(h.proc.requests('session/prompt').length, 0, '握手完成之前不发')
  release()
  await continued
  assert.equal(h.proc.requests('session/prompt').length, 1)
})

test('握手失败后的续派：protocol 并带原因（不是 not_ready）——F007-CODE-011：进程回收生效前续派，断言码与原因本身', async () => {
  const h = openSession({
    ...RESUME,
    configure: proc => {
      proc.handlers.set('session/resume', () => ({ __error: { code: -32000, message: 'session not found' } }))
      proc.terminate = async () => { proc.terminated += 1 }
    },
  })
  await h.until(e => e.kind === 'error')
  await assert.rejects(h.session.continue('x'), (error: { code?: string; message?: string }) => error.code === 'protocol' && /session not found/u.test(error.message ?? ''))
  assert.equal(h.proc.requests('session/prompt').length, 0)
})
