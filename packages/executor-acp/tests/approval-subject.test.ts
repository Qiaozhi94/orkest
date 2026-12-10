/**
 * F018 T019 / IR-001 / FR-009 / AC-007 —— 审批请求的归一化调用摘要 `subject`。
 * 固件取自探针 O2（`request_permission` 报文）与 O6（`tool_call` 首帧 `rawInput.cwd` 恒为会话目录、与实际起始目录不符）。
 *
 * 锁住：工具名取同一 `toolCallId` 的 `tool_call` 首帧标题（请求标题是命令文本，不当工具名）；命令取 `rawInput.command`；
 * 路径只取 `locations` 的绝对路径；`cwd_source` 恒为 `unknown`、不填 `cwd`（不拿首帧 `rawInput.cwd` 冒充）；
 * 没收到首帧就不给摘要（不猜）；宿主工具在审批层之前分流、不产生 `approval_request`。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { openRunning } from './support/harness.ts'
import { PERMISSION_OPTIONS, tick } from './support/fake-agent.ts'

const D = '/work/space'

type Subject = { tool: string; call_id?: string; command?: string; paths?: string[]; domain?: string; cwd?: string; cwd_source: string }

async function requestFor(firstFrame: Record<string, unknown> | undefined, toolCall: Record<string, unknown>) {
  const h = await openRunning()
  if (firstFrame !== undefined) h.proc.update({ sessionUpdate: 'tool_call', status: 'pending', ...firstFrame })
  void h.proc.request('session/request_permission', { sessionId: 's', toolCall, options: PERMISSION_OPTIONS })
  const request = await h.until(e => e.kind === 'approval_request') as { subject?: Subject }
  return { h, subject: request.subject }
}

test('bash：tool 取首帧标题（不是请求里的命令文本），command 取 rawInput.command，call_id 取 toolCallId', async () => {
  const { subject } = await requestFor(
    { toolCallId: 'call_00_lskgrbo3', title: 'bash', kind: 'execute', rawInput: { cwd: D } },
    { toolCallId: 'call_00_lskgrbo3', title: 'cd sub && ls', kind: 'execute', status: 'pending', locations: [], rawInput: { command: 'cd sub && ls' } },
  )
  assert.deepEqual(subject, { tool: 'bash', call_id: 'call_00_lskgrbo3', command: 'cd sub && ls', cwd_source: 'unknown' })
})

test('cwd：首帧 rawInput.cwd 是会话目录、不是调用的实际起始目录（O6d）——摘要不带 cwd，cwd_source = unknown', async () => {
  // O6 ③：模型带 workdir:"sub" 调 pwd，请求与不带 workdir 的逐字相同，首帧 rawInput.cwd 仍是会话目录。
  const { subject } = await requestFor(
    { toolCallId: 'call_00_vgepxx8m', title: 'bash', kind: 'execute', rawInput: { cwd: D } },
    { toolCallId: 'call_00_vgepxx8m', title: 'pwd', kind: 'execute', status: 'pending', locations: [], rawInput: { command: 'pwd' } },
  )
  assert.equal(subject?.cwd_source, 'unknown')
  assert.equal(subject !== undefined && 'cwd' in subject, false, '不填 cwd')
  assert.ok(!JSON.stringify(subject).includes(D), '会话目录不进摘要')
})

test('edit：paths 取 locations 的绝对路径（去重，相对路径不收）；rawInput 的 diff 不进摘要', async () => {
  const { subject } = await requestFor(
    { toolCallId: 'call_00_6a2s61ng', title: 'edit', kind: 'edit', rawInput: {} },
    {
      toolCallId: 'call_00_6a2s61ng',
      title: `${D}/b.txt`,
      kind: 'edit',
      locations: [{ path: `${D}/b.txt` }, { path: `${D}/b.txt` }, { path: 'rel/c.txt' }, {}],
      rawInput: { filepath: `${D}/b.txt`, diff: 'Index: b.txt' },
    },
  )
  assert.deepEqual(subject, { tool: 'edit', call_id: 'call_00_6a2s61ng', paths: [`${D}/b.txt`], cwd_source: 'unknown' })
})

test('没收到 tool_call 首帧：不给摘要（请求标题是命令文本，不冒充工具名），审批照常发出', async () => {
  const { subject } = await requestFor(undefined, { toolCallId: 'c-orphan', title: 'rm -rf build', kind: 'execute', status: 'pending', rawInput: { command: 'rm -rf build' } })
  assert.equal(subject, undefined)
})

test('只先到了 tool_call_update（标题是命令文本）：同样不给摘要', async () => {
  const h = await openRunning()
  h.proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 'c-upd', title: 'rm -rf build', kind: 'execute', status: 'pending' })
  void h.proc.request('session/request_permission', { sessionId: 's', toolCall: { toolCallId: 'c-upd', title: 'rm -rf build', kind: 'execute', rawInput: { command: 'rm -rf build' } }, options: PERMISSION_OPTIONS })
  const request = await h.until(e => e.kind === 'approval_request') as { subject?: Subject }
  assert.equal(request.subject, undefined)
})

test('后续更新把标题改成命令文本后，tool 仍取首帧标题', async () => {
  const h = await openRunning()
  h.proc.update({ sessionUpdate: 'tool_call', toolCallId: 'c-t', title: 'bash', kind: 'execute', status: 'pending', rawInput: {} })
  h.proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 'c-t', title: 'echo hi', status: 'pending' })
  void h.proc.request('session/request_permission', { sessionId: 's', toolCall: { toolCallId: 'c-t', title: 'echo hi', kind: 'execute', rawInput: { command: 'echo hi' } }, options: PERMISSION_OPTIONS })
  const request = await h.until(e => e.kind === 'approval_request') as { subject?: Subject }
  assert.equal(request.subject?.tool, 'bash')
})

test('rawInput 没有 command：不填 command（不拿请求标题补）', async () => {
  const { subject } = await requestFor(
    { toolCallId: 'c-f', title: 'webfetch', kind: 'fetch', rawInput: {} },
    { toolCallId: 'c-f', title: 'https://example.com', kind: 'fetch', rawInput: { url: 'https://example.com' } },
  )
  assert.deepEqual(subject, { tool: 'webfetch', call_id: 'c-f', cwd_source: 'unknown' })
})

test('F041 T011 补充：缺省（OpenCode 等）请求只带 toolCallId 时不拿首帧入参补命令、不给 cwd——口径不变', async () => {
  const { subject } = await requestFor(
    { toolCallId: 'c-d', title: 'bash', kind: 'other', rawInput: { description: 'x', command: 'npm test', cwd: D } },
    { toolCallId: 'c-d' },
  )
  assert.deepEqual(subject, { tool: 'bash', call_id: 'c-d', cwd_source: 'unknown' })
})

test('F041 T011 补充：拉起计划开了 approvalSubjectFromToolCall（dsh 原生）——请求自带入参时仍以请求为准；首帧 rawInput.cwd 不当 cwd，cwd = 会话目录', async () => {
  const h = await openRunning({ approvalSubjectFromToolCall: true })
  h.proc.update({ sessionUpdate: 'tool_call', toolCallId: 'c-r', title: 'bash', kind: 'other', status: 'pending', rawInput: { command: 'npm run lint', cwd: '/elsewhere' } })
  void h.proc.request('session/request_permission', { sessionId: 's', toolCall: { toolCallId: 'c-r', rawInput: { command: 'npm test' } }, options: PERMISSION_OPTIONS })
  const request = await h.until(e => e.kind === 'approval_request') as { subject?: Subject }
  assert.deepEqual(request.subject, { tool: 'bash', call_id: 'c-r', command: 'npm test', cwd: D, cwd_source: 'per_command' })
})

test('宿主工具（orkest_*）在审批层之前分流：不产生 approval_request', async () => {
  const calls: unknown[] = []
  const hostTools = {
    names: ['handoff'],
    preflight: Promise.resolve({ ok: true }),
    mcpServer: { name: 'orkest', command: '/usr/bin/node', args: ['/x/host-tools-mcp.mjs'], env: [] },
    onCall: async (call: unknown) => { calls.push(call); return { ok: true, text: '已记录' } },
  }
  const h = await openRunning({ hostTools, hostToolPrefix: 'orkest_' })
  h.proc.update({ sessionUpdate: 'tool_call', toolCallId: 'c-h', title: 'orkest_handoff', kind: 'other', status: 'pending', rawInput: {} })
  h.proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 'c-h', status: 'pending', rawInput: { summary: 's' } })
  const answer = await h.proc.request('session/request_permission', { sessionId: 's', toolCall: { toolCallId: 'c-h', title: 'orkest_handoff', kind: 'other', rawInput: {} }, options: PERMISSION_OPTIONS })
  await tick()
  assert.deepEqual(answer.result, { outcome: { outcome: 'selected', optionId: 'once' } })
  assert.equal(calls.length, 1)
  assert.equal(h.events.some(e => e.kind === 'approval_request'), false)
})
