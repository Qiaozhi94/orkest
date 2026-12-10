/**
 * F047 T018 —— 协议层的两处扩展（design §2「executor-acp 钩子扩展」「executor-acp 钩子 afterOpen」）：
 *
 * 1. `afterOpen(conn, sessionId)`：`session/new` 或 `session/resume` / `load` 成功之后、按轮模型 / 深度覆盖之前调用；返回的
 *    `configOptions` 交会话采纳。解决「续接回执不含 `configOptions`（agy 的 resume，T001 DQ-003）→ 带模型 / 深度的续接报
 *    `unsupported`」。钩子失败 = 启动失败（protocol），不发首轮。不给钩子的档案行为不变。
 * 2. `isForbiddenToolCall` / `unapprovedResult` 的入参带 `locations`；`unapprovedResult` 的 `kind` / `locations` 一律取该
 *    `toolCallId` 的 `tool_call` **首帧**，不取结果帧（agy 的结果帧可能不带 `kind` / `locations`，否则闸永不触发，F047-DOC-017）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { AcpAdapter } from '../src/index.ts'
import type { AcpAgentProfile, AcpLaunchPlan } from '../src/index.ts'
import { capabilityBits } from '@qiaozhi/orkest-contracts'
import { FakeAcpProcess, SESSION_ID, configOptions, waitFor } from './support/fake-agent.ts'
import { openRunning, openSession } from './support/harness.ts'

type AfterOpen = NonNullable<AcpLaunchPlan['afterOpen']>

/** 记录调用并设 `mode = default` 的钩子（与 agy 档案同一用法）。 */
function modeDefaultHook(calls: string[]): AfterOpen {
  return async (conn, sessionId) => {
    calls.push(sessionId)
    const result = await conn.setSessionConfigOption({ sessionId, configId: 'mode', value: 'default' })
    return result.configOptions
  }
}

/** resume 回执只有 sessionId（agy 1.5.14 实测，`resultKeys: [sessionId, _meta]`）；set_config_option 回执带完整 configOptions。 */
function resumeWithoutConfig(proc: FakeAcpProcess): void {
  proc.handlers.set('session/resume', () => ({ sessionId: SESSION_ID }))
}

const RESUME = { resumeSessionId: SESSION_ID, workspace: '/recorded/workspace' } as const

test('没有钩子：resume 回执不含 configOptions 时带模型续接失败（「没有 model 配置项」，启动期按 protocol 结算；钩子要解决的问题，现状锁定）', async () => {
  const h = openSession({ ...RESUME, prompt: 'go', model: 'opencode-go/glm-5.3', configure: resumeWithoutConfig })
  const error = await h.until(e => e.kind === 'error') as { code: string; message: string }
  assert.equal(error.code, 'protocol')
  assert.match(error.message, /没有 model 配置项/u)
  assert.equal(h.proc.requests('session/prompt').length, 0)
})

test('resume 之后先调钩子、采纳其 configOptions，再按组合设模型，然后才发首轮', async () => {
  const calls: string[] = []
  const h = openSession({ ...RESUME, prompt: 'go', model: 'opencode-go/glm-5.3', afterOpen: modeDefaultHook(calls), configure: resumeWithoutConfig })
  await waitFor(() => h.proc.requests('session/prompt').length === 1)
  assert.deepEqual(calls, [SESSION_ID])
  const order = h.proc.written.filter(m => m.method !== undefined && m.method !== 'initialize').map(m => m.method === 'session/set_config_option' ? `set:${String(m.params?.['configId'])}=${String(m.params?.['value'])}` : m.method)
  assert.deepEqual(order, ['session/resume', 'set:mode=default', 'set:model=opencode-go/glm-5.3', 'session/prompt'])
  assert.equal(h.events.some(e => e.kind === 'error'), false)
})

test('新会话：钩子拿到 session/new 的 sessionId；返回值被采纳（会话 agent 取钩子返回的 mode）', async () => {
  const calls: string[] = []
  const h = await openRunning({ afterOpen: modeDefaultHook(calls), configure: proc => {
    proc.handlers.set('session/set_config_option', message => {
      const params = message.params as { configId: string; value: string }
      const opts = configOptions() as { id: string; currentValue: string }[]
      return { configOptions: opts.map(o => (o.id === params.configId ? { ...o, currentValue: params.value } : o)) }
    })
  } })
  assert.deepEqual(calls, [SESSION_ID])
  assert.equal(h.session.sessionAgent, 'default')
})

test('load 路径：钩子在回执之后（重放窗口外）调用；钩子返回 undefined 时保留 load 回执的 configOptions', async () => {
  const seen: { replayDone: boolean }[] = []
  const h = openSession({
    ...RESUME,
    prompt: 'go',
    model: 'opencode-go/glm-5.3',
    afterOpen: async () => { seen.push({ replayDone: h.events.some(e => e.kind === 'raw' && (e as { sourceType: string }).sourceType === 'orkest/replay-suppressed') }); return undefined },
    configure: proc => { proc.handlers.set('initialize', () => ({ protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: {} } })) },
  })
  await waitFor(() => h.proc.requests('session/prompt').length === 1)
  assert.equal(h.proc.requests('session/load').length, 1)
  assert.deepEqual(seen, [{ replayDone: true }])
  assert.deepEqual(h.proc.requests('session/set_config_option').map(r => r.params?.['configId']), ['model'], 'load 回执的 configOptions 仍在：按组合设模型照常')
})

test('钩子失败：启动以 protocol 失败、不发首轮、回收进程', async () => {
  const h = openSession({ afterOpen: async () => { throw new Error('设 mode 被拒') } })
  const error = await h.until(e => e.kind === 'error') as { code: string; message: string }
  assert.equal(error.code, 'protocol')
  assert.match(error.message, /设 mode 被拒/u)
  await waitFor(() => h.proc.terminated > 0)
  assert.equal(h.proc.requests('session/prompt').length, 0)
})

test('不给钩子：请求序列与扩展前一致（新会话不多发 set_config_option）', async () => {
  const h = await openRunning()
  assert.deepEqual(h.proc.written.filter(m => m.method !== undefined).map(m => m.method), ['initialize', 'session/new', 'session/prompt'])
})

test('适配器：计划的 afterOpen 优先于档案的；都没有即不调', async () => {
  const hits: string[] = []
  const profileHook: AfterOpen = async () => { hits.push('profile'); return undefined }
  const planHook: AfterOpen = async () => { hits.push('plan'); return undefined }
  const make = (withPlanHook: boolean, withProfileHook: boolean): { adapter: AcpAdapter; procs: FakeAcpProcess[] } => {
    const procs: FakeAcpProcess[] = []
    const profile: AcpAgentProfile = {
      descriptor: { id: 'x', ownerPackage: 'x', protocolFamily: 'acp', capabilities: capabilityBits() },
      displayName: 'X', requiresRecordedWorkspace: true, persistentApprovalUnavailable: 'x',
      probe: async () => { throw new Error('unused') }, runtimeInfo: async () => { throw new Error('unused') },
      prepareLaunch: async () => ({ argv: ['x'], env: {}, redact: [], ...(withPlanHook ? { afterOpen: planHook } : {}) }),
      ...(withProfileHook ? { afterOpen: profileHook } : {}),
    }
    return { adapter: new AcpAdapter({ profile, spawn: () => { const p = new FakeAcpProcess(); procs.push(p); return p } }), procs }
  }
  for (const [plan, prof, expected] of [[true, true, ['plan']], [false, true, ['profile']], [false, false, []]] as const) {
    hits.length = 0
    const { adapter, procs } = make(plan, prof)
    const session = await adapter.open({ executionId: 'e', workspace: '/w', prompt: 'p' })
    await waitFor(() => procs[0]?.requests('session/prompt').length === 1)
    assert.deepEqual(hits, expected)
    await session.dispose()
  }
})

const EDIT_CALL = { sessionUpdate: 'tool_call', toolCallId: 'e1', title: 'Edit notes.txt', kind: 'edit', status: 'pending', locations: [{ path: '/home/u/ws/notes.txt' }], rawInput: { Path: '/home/u/ws/notes.txt' } }

test('isForbiddenToolCall 入参带首帧的 locations', async () => {
  const seen: unknown[] = []
  const h = await openRunning({ isForbiddenToolCall: call => { seen.push(call); return undefined } })
  h.proc.update(EDIT_CALL)
  await waitFor(() => seen.length === 1)
  assert.deepEqual(seen[0], { title: 'Edit notes.txt', kind: 'edit', locations: [{ path: '/home/u/ws/notes.txt' }] })
})

test('unapprovedResult 取 tool_call 首帧的 kind / locations：结果帧不带它们时闸照样触发（protocol）', async () => {
  const seen: unknown[] = []
  const guard = (call: { readonly kind?: string; readonly locations?: readonly { readonly path: string }[] }): string | undefined => {
    seen.push(call)
    return call.kind === 'edit' && (call.locations ?? []).some(l => !l.path.startsWith('/tmp/')) ? '非临时目录的编辑没有来问' : undefined
  }
  const h = await openRunning({ unapprovedResult: guard })
  h.proc.update(EDIT_CALL)
  h.proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 'e1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'ok' } }] })
  await waitFor(() => h.proc.terminated > 0)
  assert.deepEqual(seen, [{ title: 'Edit notes.txt', kind: 'edit', locations: [{ path: '/home/u/ws/notes.txt' }] }])
  const errors = h.events.filter(e => e.kind === 'error') as { code: string; message: string }[]
  assert.deepEqual(errors.map(e => e.code), ['protocol'])
  assert.match(errors[0]?.message ?? '', /非临时目录的编辑没有来问（toolCallId e1）/u)
})

test('unapprovedResult：结果帧带的 kind / locations 不顶替首帧（首帧是临时目录内 → 不判）', async () => {
  const seen: unknown[] = []
  const h = await openRunning({ unapprovedResult: call => { seen.push(call); return undefined } })
  h.proc.update({ ...EDIT_CALL, locations: [{ path: '/tmp/x/out.txt' }] })
  h.proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 'e1', status: 'completed', kind: 'execute', locations: [{ path: '/home/u/.bashrc' }], content: [{ type: 'content', content: { type: 'text', text: 'ok' } }] })
  h.proc.respond('session/prompt', { stopReason: 'end_turn' })
  await h.until(e => e.kind === 'turn_completed')
  assert.deepEqual(seen, [{ title: 'Edit notes.txt', kind: 'edit', locations: [{ path: '/tmp/x/out.txt' }] }])
})

test('unapprovedResult：没收到 tool_call 首帧（只见结果帧）时 kind / locations 缺省，由档案决定（这里判 protocol）', async () => {
  const seen: unknown[] = []
  const h = await openRunning({ unapprovedResult: call => { seen.push(call); return call.kind === undefined ? '首帧不带种类：无法确认来问语义' : undefined } })
  h.proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 'z9', status: 'completed', kind: 'read', content: [{ type: 'content', content: { type: 'text', text: 'ok' } }] })
  await waitFor(() => h.proc.terminated > 0)
  assert.deepEqual(seen, [{}])
})

test('unapprovedResult：同一 toolCallId 的 tool_call 重发时仍以第一帧为准（不被后来的 tool_call 改写）', async () => {
  const seen: unknown[] = []
  const h = await openRunning({ unapprovedResult: call => { seen.push(call); return undefined } })
  h.proc.update(EDIT_CALL)
  h.proc.update({ ...EDIT_CALL, kind: 'read', locations: [{ path: '/tmp/x/out.txt' }] })
  h.proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 'e1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'ok' } }] })
  h.proc.respond('session/prompt', { stopReason: 'end_turn' })
  await h.until(e => e.kind === 'turn_completed')
  assert.deepEqual(seen, [{ title: 'Edit notes.txt', kind: 'edit', locations: [{ path: '/home/u/ws/notes.txt' }] }])
})
