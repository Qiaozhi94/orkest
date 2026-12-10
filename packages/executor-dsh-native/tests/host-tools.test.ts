/**
 * F041 T012 / FR-005 / AC-005 —— 宿主工具通道（design §4「宿主工具」、#26、#43）。
 *
 * - 会话创建时声明名为 `orkest` 的 MCP stdio 服务（与 Claude Code / OpenCode 成员同一个宿主工具桩，预检通过才挂），回执后发出
 *   宿主工具可用性事件；模型侧工具名是 `mcp__orkest__handoff`（T002 实测），命中 Core 宿主前缀；
 * - dsh 对 MCP 工具**不发** `request_permission`（run1 的 `PROBE_HANDOFF`：`tool_call` → `tool_call_update completed`，无权限请求），
 *   调用到终态即以 `observed` 交给 Core（入参取 `tool_call` 的 `rawInput`）：不产生审批卡；严格档运行期闸只管 bash / write /
 *   edit / web_fetch，不拦宿主工具；
 * - 通道恒为 MCP（#43）：拉起计划从不给 `text_block`；调用方要文本交接块即结构化拒绝、不拉起。
 */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'

import { HOST_TOOLS_SOURCE_TYPE } from '@qiaozhi/orkest-contracts'
import type { ExecutorEvent, HostToolSpec } from '@qiaozhi/orkest-contracts'

import { HOST_TOOL_PREFIX, createDshNativeAdapter } from '../src/index.ts'
import type { DshNativeAdapterHandle } from '../src/index.ts'
import { drain, waitFor } from '../../executor-acp/tests/support/fake-agent.ts'
import type { AdapterHostToolCall } from '../../executor-acp/src/types.ts'
import { DSH_SESSION_ID } from './support/dsh-shapes.ts'
import { ACCEPT_GATE, FakeDshRunner, dshSandbox } from './support/fake-dsh.ts'

const box = dshSandbox()
const handles: DshNativeAdapterHandle[] = []
after(async () => { await Promise.all(handles.map(h => h.disposeProcesses())); box.cleanup() })

const HANDOFF: HostToolSpec = { name: 'handoff', description: '交接', inputSchema: { type: 'object', properties: { summary: { type: 'string' } } } }
const ARGS = { summary: '实现完成', next: 'verify' }

function adapterOf(runner = new FakeDshRunner()): { handle: DshNativeAdapterHandle; runner: FakeDshRunner } {
  const handle = createDshNativeAdapter({ runner, owner: { name: 'orkest', home: box.home }, entryInputs: { hostEntry: box.bin, env: {}, node: '/usr/bin/node' }, gate: ACCEPT_GATE, timeouts: { turnIdleMs: 30_000 } })
  handles.push(handle)
  return { handle, runner }
}

async function openWithHandoff(tier: 'standard' | 'auto', runner?: FakeDshRunner) {
  const { handle, runner: r } = adapterOf(runner)
  const calls: AdapterHostToolCall[] = []
  const session = await handle.adapter.open({ executionId: `exe_${tier}`, workspace: box.workspace, prompt: '做完交接', approvalTier: tier, hostTools: [HANDOFF], onHostToolCall: async call => { calls.push(call); return { ok: true, text: '已记录' } } })
  const events: ExecutorEvent[] = drain(session.events)
  const proc = r.spawns.at(-1)!.proc
  await waitFor(() => proc.requests('session/prompt').length === 1)
  return { session, events, proc, calls, runner: r }
}

test('session/new 声明 orkest MCP stdio 服务（宿主工具桩，预检经 runner）；回执后报可用性 [handoff]；工具名前缀 mcp__orkest__', async () => {
  const { session, events, proc, runner } = await openWithHandoff('standard')
  assert.equal(HOST_TOOL_PREFIX, 'mcp__orkest__')
  assert.equal(runner.stubSpawns.length, 1, '桩预检经 runner（底层 ctx.subprocess，#1）')
  const servers = proc.requests('session/new')[0]?.params?.['mcpServers'] as { name: string; command: string; args: string[] }[]
  assert.deepEqual(servers.map(s => s.name), ['orkest'])
  assert.match(servers[0]?.args[0] ?? '', /host-tools-mcp\.mjs$/u)
  const availability = events.find(e => e.kind === 'raw' && e.sourceType === HOST_TOOLS_SOURCE_TYPE) as { payload: unknown } | undefined
  assert.deepEqual(availability?.payload, { available: ['handoff'] })
  assert.deepEqual(session.hostToolsDeclared, ['handoff'])
  assert.equal(session.hostToolChannel, undefined, '工具通道（MCP），不是文本交接块')
  proc.respond('session/prompt', { stopReason: 'end_turn' })
  await session.dispose()
})

test('mcp__orkest__handoff：dsh 不发 request_permission，结果到终态即 observed 交给 Core（入参取 tool_call）；不出审批卡；两档都不拦（严格档不支持，F052）', async () => {
  for (const tier of ['standard', 'auto'] as const) {
    const { session, events, proc, calls } = await openWithHandoff(tier)
    proc.update({ sessionUpdate: 'tool_call', toolCallId: 'call_h', title: 'mcp__orkest__handoff', kind: 'other', status: 'in_progress', rawInput: ARGS }, DSH_SESSION_ID)
    proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 'call_h', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: '已提交，等宿主判定' } }] }, DSH_SESSION_ID)
    await waitFor(() => calls.length === 1)
    assert.deepEqual(calls, [{ toolName: 'handoff', args: ARGS, via: 'observed' }], tier)
    proc.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'DONE_AFTER_TOOL' } }, DSH_SESSION_ID)
    proc.respond('session/prompt', { stopReason: 'end_turn' })
    await waitFor(() => events.some(e => e.kind === 'turn_completed'))
    assert.equal(events.some(e => e.kind === 'approval_request'), false, `${tier}：宿主工具不进审批面（#26）`)
    assert.equal(events.some(e => e.kind === 'error'), false, `${tier}：运行期闸不拦宿主工具`)
    assert.equal(proc.terminated, 0)
    await session.dispose()
  }
})

test('宿主工具桩预检失败：不挂载、报 stub_unavailable，派工照常', async () => {
  const runner = new FakeDshRunner()
  runner.stubTools = []
  const { session, events, proc } = await openWithHandoff('standard', runner)
  assert.deepEqual(proc.requests('session/new')[0]?.params?.['mcpServers'], [])
  const availability = events.find(e => e.kind === 'raw' && e.sourceType === HOST_TOOLS_SOURCE_TYPE) as { payload: { available: unknown[]; reason?: string } } | undefined
  assert.deepEqual(availability?.payload, { available: [], reason: 'stub_unavailable' })
  proc.respond('session/prompt', { stopReason: 'end_turn' })
  await session.dispose()
})

test('通道恒为 MCP（#43）：两档拉起计划都不给 text_block；调用方要文本交接块即结构化拒绝、不拉起', async () => {
  const { handle, runner } = adapterOf()
  for (const tier of ['standard', 'auto'] as const) {
    const plan = await handle.profile.prepareLaunch({ workspace: box.workspace, approvalTier: tier, expectedHostToolChannel: 'tool' })
    assert.equal(plan.hostToolChannel, undefined, tier)
  }
  const before = runner.spawns.length
  await assert.rejects(handle.adapter.open({ executionId: 'exe_tb', workspace: box.workspace, prompt: 'x', expectedHostToolChannel: 'text_block', hostTools: [HANDOFF], onHostToolCall: async () => ({ ok: true, text: '' }) }), (e: unknown) => (e as { code?: string }).code === 'incompatible_version' && /只走 MCP 宿主工具通道/u.test((e as Error).message))
  assert.equal(runner.spawns.length, before)
})
