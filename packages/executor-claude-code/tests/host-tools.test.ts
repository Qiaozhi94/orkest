/**
 * F005 T006 / FR-001 / AC-001 / NFR-003 / NFR-004 — Claude Code 侧的宿主工具（design §4 适配器映射表 Claude 行、DQ-003 / DQ-024）。
 *
 * 锁住：新建与 `--resume` 都追加 `--mcp-config`（桩随包分发、以 `process.execPath` 拉起、工具定义经环境变量）；
 * `mcp__orkest__*` 的 `can_use_tool` 交给回调、**不产生审批事件**，其它工具审批不变；按 `tool_use_id` 识别放行旁路
 * （`tool_result` 先于 `can_use_tool` → observed，以 round4 真实帧摘要为 fixture）；init 帧之后报可用性。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { HOST_TOOLS_STUB_PATH } from '@qiaozhi/orkest-host-tools-stub'

import { HOST_TOOLS_SOURCE_TYPE, type ExecutorEvent, type HostToolSpec, type HostToolVerdict } from '@qiaozhi/orkest-contracts'

import type { AdapterHostToolCall } from '../src/types.ts'
import { SESSION_ID } from './support/frames.ts'
import { startSession, waitForRequest } from './support/harness.ts'

const HANDOFF: HostToolSpec = {
  name: 'handoff',
  description: '给出本次派工完成后的下一步建议',
  inputSchema: { type: 'object', properties: { action: { type: 'string' } }, additionalProperties: false },
}
const ROUND4 = JSON.parse(readFileSync(new URL('./fixtures/can-use-tool-round4.json', import.meta.url), 'utf8')) as {
  requestKeys: string[]; tool_name: string; tool_use_id: string
}
const ARGS = { action: 'next_member', combo_ref: 'codex/x', mode: 'verify', reason: 'r' }

/** 按 round4 实测键集合构造宿主工具的 can_use_tool（键集合与真实帧逐一对应）。 */
function hostCanUseTool(requestId: string, toolUseId = ROUND4.tool_use_id): Record<string, unknown> {
  const request: Record<string, unknown> = {
    subtype: 'can_use_tool', tool_name: ROUND4.tool_name, display_name: 'handoff', input: ARGS,
    mcp_server: 'orkest', permission_suggestions: [], tool_use_id: toolUseId,
  }
  assert.deepEqual(Object.keys(request).sort(), ROUND4.requestKeys, 'fixture 键集合必须与 round4 实测一致')
  return { type: 'control_request', request_id: requestId, request }
}

function assistantHostToolUse(toolUseId = ROUND4.tool_use_id): Record<string, unknown> {
  return {
    type: 'assistant', session_id: SESSION_ID,
    message: { id: 'msg_h', type: 'message', role: 'assistant', content: [{ type: 'tool_use', id: toolUseId, name: ROUND4.tool_name, input: ARGS }] },
  }
}

function hostToolResult(toolUseId = ROUND4.tool_use_id): Record<string, unknown> {
  return { type: 'user', session_id: SESSION_ID, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content: '已提交，等宿主判定' }] } }
}

const recorder = (verdicts: HostToolVerdict[] = [{ ok: true, text: '已记录' }]) => {
  const calls: AdapterHostToolCall[] = []
  return { calls, onHostToolCall: async (call: AdapterHostToolCall) => { calls.push(call); return verdicts.shift() ?? { ok: true, text: '' } } }
}

const availability = (events: readonly ExecutorEvent[]) =>
  events.filter(e => e.kind === 'raw' && e.sourceType === HOST_TOOLS_SOURCE_TYPE).map(e => (e as { payload: unknown }).payload)

function controlResponses(frames: Record<string, unknown>[], requestId: string): unknown[] {
  return frames
    .filter(f => f['type'] === 'control_response' && (f['response'] as { request_id?: string }).request_id === requestId)
    .map(f => (f['response'] as { response?: unknown }).response)
}

test('新建会话：--mcp-config 挂随包分发的桩（process.execPath 拉起、工具定义经环境变量），声明值为 handoff', async () => {
  const h = await startSession({ prompt: '做实现', hostTools: [HANDOFF], ...recorder() })
  const at = h.argv.indexOf('--mcp-config')
  assert.ok(at > 0, '必须带 --mcp-config')
  assert.equal(at, h.argv.length - 2, '--mcp-config 是可变参数，必须放在最后，免得吞掉后面的值')
  const config = JSON.parse(h.argv[at + 1] as string) as { mcpServers: { orkest: { type: string; command: string; args: string[]; env: Record<string, string> } } }
  const server = config.mcpServers.orkest
  assert.equal(server.type, 'stdio')
  assert.equal(server.command, process.execPath, 'Windows 不依赖 shebang')
  assert.match(server.args[0] ?? '', /host-tools-stub[/\\]bin[/\\]host-tools-mcp\.mjs$/u)
  assert.ok(existsSync(server.args[0] ?? ''), '桩路径在运行时解析到真实文件')
  assert.deepEqual(JSON.parse(server.env['ORKEST_HOST_TOOLS'] ?? '[]'), [HANDOFF])
  assert.deepEqual(h.session.hostToolsDeclared, ['handoff'])
})

test('--resume 同样下发 --mcp-config（L3）；未登记时不带 --mcp-config、不报可用性（与 F002 现状一致）', async () => {
  const resumed = await startSession({ resumeSessionId: 'old-session', hostTools: [HANDOFF], ...recorder() })
  assert.ok(resumed.argv.includes('--resume') && resumed.argv.includes('--mcp-config'))
  const plain = await startSession({ prompt: 'x' })
  assert.equal(plain.argv.includes('--mcp-config'), false)
  assert.equal(plain.session.hostToolsDeclared, undefined)
  assert.deepEqual(availability(plain.events), [])
})

test('init 帧之后报可用性：取 tools 里 mcp__orkest__* 去前缀；声明了但 init 里没有 → []', async () => {
  const listed = await startSession({ prompt: 'x', hostTools: [HANDOFF], initTools: ['Bash', 'mcp__orkest__handoff', 'mcp__other__handoff'], ...recorder() })
  await listed.waitFor(e => e.kind === 'raw' && e.sourceType === HOST_TOOLS_SOURCE_TYPE)
  assert.deepEqual(availability(listed.events), [{ available: ['handoff'] }])
  const missing = await startSession({ prompt: 'x', hostTools: [HANDOFF], initTools: ['Bash'], ...recorder() })
  await missing.waitFor(e => e.kind === 'raw' && e.sourceType === HOST_TOOLS_SOURCE_TYPE)
  assert.deepEqual(availability(missing.events), [{ available: [] }])
})

test('宿主工具的 can_use_tool：交给回调（via=callback），通过 → allow + updatedInput；不通过 → deny + 原因；不产生审批事件', async () => {
  const rec = recorder([{ ok: true, text: '已记录' }, { ok: false, text: '校验未通过：combo_unknown' }])
  const h = await startSession({ prompt: '做实现', hostTools: [HANDOFF], ...rec })
  await h.push(assistantHostToolUse('toolu_a'))
  await h.push(hostCanUseTool('req-h1', 'toolu_a'))
  await h.push(assistantHostToolUse('toolu_b'))
  await h.push(hostCanUseTool('req-h2', 'toolu_b'))
  await new Promise(resolve => { setTimeout(resolve, 20) })
  assert.deepEqual(rec.calls, [
    { toolName: 'handoff', args: ARGS, via: 'callback' },
    { toolName: 'handoff', args: ARGS, via: 'callback' },
  ])
  assert.deepEqual(controlResponses(h.stdinFrames(), 'req-h1'), [{ behavior: 'allow', updatedInput: ARGS }])
  assert.deepEqual(controlResponses(h.stdinFrames(), 'req-h2'), [{ behavior: 'deny', message: '校验未通过：combo_unknown' }])
  assert.equal(h.hasKind('approval_request'), false, '宿主工具不进审批面')
  assert.equal(h.events.some(e => e.kind === 'status' && e.state === 'awaiting_approval'), false, '不产生「等待权限」')
})

test('其它工具的审批行为不变：Write 的 can_use_tool 仍是审批请求', async () => {
  const h = await startSession({ prompt: '做实现', hostTools: [HANDOFF], ...recorder() })
  await h.push({
    type: 'control_request', request_id: 'req-w',
    request: { subtype: 'can_use_tool', tool_name: 'Write', display_name: 'Write', input: { file_path: '/x' }, permission_suggestions: [], tool_use_id: 'toolu_w' },
  })
  await h.waitKind('approval_request')
})

test('没有回调（未登记）而模型仍调用宿主工具 → deny「宿主未接收该工具」，不挂起', async () => {
  const h = await startSession({ prompt: '做实现' })
  await h.push(hostCanUseTool('req-n'))
  await new Promise(resolve => { setTimeout(resolve, 20) })
  assert.deepEqual(controlResponses(h.stdinFrames(), 'req-n'), [{ behavior: 'deny', message: '宿主未接收该工具' }])
  assert.equal(h.hasKind('approval_request'), false)
})

test('放行旁路（DQ-003）：tool_result 先于 can_use_tool 到达 → 以 tool_use 的入参按 observed 交给回调，判定不回模型', async () => {
  const rec = recorder([{ ok: false, text: '会被忽略' }])
  const h = await startSession({ prompt: '做实现', hostTools: [HANDOFF], ...rec })
  const before = h.stdinFrames().length
  await h.push(assistantHostToolUse('toolu_bypass'))
  await h.push(hostToolResult('toolu_bypass'))
  await new Promise(resolve => { setTimeout(resolve, 20) })
  assert.deepEqual(rec.calls, [{ toolName: 'handoff', args: ARGS, via: 'observed' }])
  assert.equal(h.stdinFrames().length, before, 'observed 的判定只落库、不写回 CLI')
})

test('F005-CODE-007：tool_result 带 is_error（被设置 deny / hook 拒绝 / 入参校验失败）→ 调用没有发生，只清待判定、不报 observed', async () => {
  const rec = recorder()
  const h = await startSession({ prompt: '做实现', hostTools: [HANDOFF], ...rec })
  await h.push(assistantHostToolUse('toolu_denied'))
  await h.push({ type: 'user', session_id: SESSION_ID, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_denied', content: 'Permission denied by settings', is_error: true }] } })
  await new Promise(resolve => { setTimeout(resolve, 20) })
  assert.equal(rec.calls.length, 0, '被拒的调用不能落成一条建议')
  await h.push(hostCanUseTool('req-late', 'toolu_denied'))
  await new Promise(resolve => { setTimeout(resolve, 10) })
  assert.deepEqual(rec.calls.map(c => c.via), ['callback'], '待判定已清：迟到的 can_use_tool 照常走回调、不重复')
})

test('正常路径不会被误判为旁路：can_use_tool 之后的 tool_result 不再触发 observed', async () => {
  const rec = recorder()
  const h = await startSession({ prompt: '做实现', hostTools: [HANDOFF], ...rec })
  await h.push(assistantHostToolUse('toolu_n'))
  await h.push(hostCanUseTool('req-ok', 'toolu_n'))
  await new Promise(resolve => { setTimeout(resolve, 10) })
  await h.push(hostToolResult('toolu_n'))
  await new Promise(resolve => { setTimeout(resolve, 10) })
  assert.deepEqual(rec.calls.map(c => c.via), ['callback'])
})

test('桩 bin/host-tools-mcp.mjs：initialize / tools/list 回登记的工具 / tools/call 回中性文本', () => {
  const stub = HOST_TOOLS_STUB_PATH
  const lines = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'handoff', arguments: ARGS } },
    { jsonrpc: '2.0', id: 4, method: 'nope' },
  ].map(l => JSON.stringify(l)).join('\n')
  const out = spawnSync(process.execPath, [stub], { input: `${lines}\n`, env: { ...process.env, ORKEST_HOST_TOOLS: JSON.stringify([HANDOFF]) }, encoding: 'utf8', timeout: 5000 })
  const replies = out.stdout.trim().split('\n').map(l => JSON.parse(l) as { id: number; result?: Record<string, unknown>; error?: unknown })
  assert.deepEqual(replies.map(r => r.id), [1, 2, 3, 4], '通知不应答，其余逐一应答')
  assert.deepEqual(replies[1]?.result, { tools: [HANDOFF] })
  assert.deepEqual(replies[2]?.result, { content: [{ type: 'text', text: '已提交，等宿主判定' }] }, '不向模型谎称「已记录」')
  assert.ok(replies[3]?.error !== undefined)
})

void waitForRequest
