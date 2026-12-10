/**
 * F007 T015 / FR-008 / AC-006 —— 宿主工具：预检通过才挂 `mcpServers`、权限回调取先到的入参、
 * 回调不产生 approval_request、不通过回 reject_once、放行旁路 observed、预检失败报 stub_unavailable。
 * 固件：gate-p5-host-tools-ok-scoped-ask（入参随 in_progress 更新先到，权限请求 rawInput 为空）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { HOST_TOOLS_SOURCE_TYPE } from '@qiaozhi/orkest-contracts'
import type { HostToolVerdict } from '@qiaozhi/orkest-contracts'

import type { AcpHostToolMount } from '../src/session.ts'
import type { AdapterHostToolCall } from '../src/types.ts'
import { openRunning, openSession } from './support/harness.ts'
import { PERMISSION_OPTIONS, waitFor } from './support/fake-agent.ts'

const ARGS = { summary: 'probe done', next: 'verify' }
const CALL_ID = 'call_00_zbgv3bht2ixkm3n6a8gh0umi'

function mount(verdicts: HostToolVerdict[] = [{ ok: true, text: '已记录' }], preflightOk = true): { mount: AcpHostToolMount; calls: AdapterHostToolCall[] } {
  const calls: AdapterHostToolCall[] = []
  return {
    calls,
    mount: {
      names: ['handoff'],
      preflight: Promise.resolve(preflightOk ? { ok: true } : { ok: false, reason: '宿主工具桩 5000ms 内未完成 MCP 握手与 tools/list' }),
      mcpServer: { name: 'orkest', command: '/usr/bin/node', args: ['/x/host-tools-mcp.mjs'], env: [{ name: 'ORKEST_HOST_TOOLS', value: '[]' }] },
      onCall: async call => { calls.push(call); return verdicts.shift() ?? { ok: true, text: '' } },
    },
  }
}

function hostToolUpdates(h: Awaited<ReturnType<typeof openRunning>>): void {
  h.proc.update({ sessionUpdate: 'tool_call', toolCallId: CALL_ID, title: 'orkest_handoff', kind: 'other', status: 'pending', rawInput: {} })
  h.proc.update({ sessionUpdate: 'tool_call_update', toolCallId: CALL_ID, status: 'in_progress', kind: 'other', title: 'orkest_handoff', locations: [], rawInput: ARGS })
}

const permission = (h: Awaited<ReturnType<typeof openRunning>>) =>
  h.proc.request('session/request_permission', { sessionId: 's', toolCall: { toolCallId: CALL_ID, title: 'orkest_handoff', kind: 'other', status: 'pending', locations: [], rawInput: {} }, options: PERMISSION_OPTIONS })

test('预检通过：session/new 带 orkest 桩；回执后报可用性 [handoff]；hostToolsDeclared = [handoff]', async () => {
  const { mount: m } = mount()
  const h = await openRunning({ hostTools: m, hostToolPrefix: 'orkest_' })
  const servers = h.proc.requests('session/new')[0]?.params?.['mcpServers'] as { name: string }[]
  assert.deepEqual(servers.map(s => s.name), ['orkest'])
  const availability = h.events.find(e => e.kind === 'raw' && e.sourceType === HOST_TOOLS_SOURCE_TYPE) as { payload: unknown }
  assert.deepEqual(availability.payload, { available: ['handoff'] })
  assert.deepEqual(h.session.hostToolsDeclared, ['handoff'])
})

test('预检失败：不挂载（mcpServers 为空）、报 stub_unavailable，派工照常', async () => {
  const { mount: m } = mount([], false)
  const h = await openRunning({ hostTools: m, hostToolPrefix: 'orkest_' })
  assert.deepEqual(h.proc.requests('session/new')[0]?.params?.['mcpServers'], [])
  const availability = h.events.find(e => e.kind === 'raw' && e.sourceType === HOST_TOOLS_SOURCE_TYPE) as { payload: unknown }
  assert.deepEqual(availability.payload, { available: [], reason: 'stub_unavailable' })
})

test('权限回调：取先到的入参交给 Core（via callback），通过回 allow_once，不产生 approval_request', async () => {
  const { mount: m, calls } = mount([{ ok: true, text: '已记录' }])
  const h = await openRunning({ hostTools: m, hostToolPrefix: 'orkest_' })
  hostToolUpdates(h)
  const answer = await permission(h)
  assert.deepEqual(answer.result, { outcome: { outcome: 'selected', optionId: 'once' } })
  assert.deepEqual(calls, [{ toolName: 'handoff', args: ARGS, via: 'callback' }])
  h.proc.update({ sessionUpdate: 'tool_call_update', toolCallId: CALL_ID, status: 'completed', content: [{ type: 'content', content: { type: 'text', text: '已提交，等宿主判定' } }] })
  await waitFor(() => h.events.some(e => e.kind === 'tool_result'))
  assert.equal(calls.length, 1, '有过回调的调用到终态不再走旁路')
  assert.equal(h.events.some(e => e.kind === 'approval_request'), false)
})

test('Core 判定不通过 → reject_once（原因回不到模型，只落库）', async () => {
  const { mount: m } = mount([{ ok: false, text: 'combo_unknown' }])
  const h = await openRunning({ hostTools: m, hostToolPrefix: 'orkest_' })
  hostToolUpdates(h)
  assert.deepEqual((await permission(h)).result, { outcome: { outcome: 'selected', optionId: 'reject' } })
})

test('放行旁路：从未收到权限请求就 completed → via observed（入参取缓存）；failed 不算发生', async () => {
  const { mount: m, calls } = mount()
  const h = await openRunning({ hostTools: m, hostToolPrefix: 'orkest_' })
  hostToolUpdates(h)
  h.proc.update({ sessionUpdate: 'tool_call_update', toolCallId: CALL_ID, status: 'completed' })
  h.proc.update({ sessionUpdate: 'tool_call', toolCallId: 'call_failed', title: 'orkest_handoff', kind: 'other', status: 'pending', rawInput: ARGS })
  h.proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 'call_failed', status: 'failed' })
  await waitFor(() => calls.length === 1)
  await new Promise(resolve => { setTimeout(resolve, 20) })
  assert.deepEqual(calls, [{ toolName: 'handoff', args: ARGS, via: 'observed' }])
})

test('请求到达时缓存里没有入参 → reject_once，记「宿主未收到入参」', async () => {
  const { mount: m, calls } = mount()
  const h = await openRunning({ hostTools: m, hostToolPrefix: 'orkest_' })
  h.proc.update({ sessionUpdate: 'tool_call', toolCallId: CALL_ID, title: 'orkest_handoff', kind: 'other', status: 'pending', rawInput: {} })
  assert.deepEqual((await permission(h)).result, { outcome: { outcome: 'selected', optionId: 'reject' } })
  assert.equal(calls.length, 0)
  assert.ok(h.events.some(e => e.kind === 'raw' && e.sourceType === 'orkest/host-tool-missing-input'))
})

test('未登记宿主工具时不挂载、不报可用性（与 F002 现状一致）', async () => {
  const h = openSession()
  await waitFor(() => h.proc.requests('session/prompt').length === 1)
  assert.deepEqual(h.proc.requests('session/new')[0]?.params?.['mcpServers'], [])
  assert.equal(h.events.some(e => e.kind === 'raw' && e.sourceType === HOST_TOOLS_SOURCE_TYPE), false)
  assert.equal(h.session.hostToolsDeclared, undefined)
})

test('回归（真实冒烟发现）：权限请求先于带入参的 tool_call_update 到达 → 等入参到齐再交给 Core，不误判为缺入参', async () => {
  const { mount: m, calls } = mount([{ ok: true, text: '已记录' }])
  const h = await openRunning({ hostTools: m, hostToolPrefix: 'orkest_' })
  h.proc.update({ sessionUpdate: 'tool_call', toolCallId: CALL_ID, title: 'orkest_handoff', kind: 'other', status: 'pending', rawInput: {} })
  const answer = permission(h)
  await new Promise(resolve => { setTimeout(resolve, 20) })
  h.proc.update({ sessionUpdate: 'tool_call_update', toolCallId: CALL_ID, status: 'in_progress', kind: 'other', title: 'orkest_handoff', locations: [], rawInput: ARGS })
  assert.deepEqual((await answer).result, { outcome: { outcome: 'selected', optionId: 'once' } })
  assert.deepEqual(calls, [{ toolName: 'handoff', args: ARGS, via: 'callback' }])
  assert.equal(h.events.some(e => e.kind === 'raw' && e.sourceType === 'orkest/host-tool-missing-input'), false)
})
