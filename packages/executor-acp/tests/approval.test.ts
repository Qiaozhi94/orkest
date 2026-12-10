/**
 * F007 T013 / FR-004 / AC-004 —— 审批两选：选项驱动、持久授权置灰且从不回传、scope 一律按一次、找不到对应 kind 回 cancelled。
 * 固件：gate-p3 的真实选项（once / always / reject）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { PERSISTENT, openRunning } from './support/harness.ts'
import { PERMISSION_OPTIONS } from './support/fake-agent.ts'

const TOOL_CALL = { toolCallId: 'call_00_deny', title: 'echo ORKEST_P15_DENY', kind: 'execute', status: 'pending', rawInput: {} }

async function ask(options = PERMISSION_OPTIONS) {
  const h = await openRunning()
  h.proc.update({ sessionUpdate: 'tool_call', toolCallId: TOOL_CALL.toolCallId, title: 'bash', kind: 'execute', status: 'pending' })
  const answer = h.proc.request('session/request_permission', { sessionId: 's', toolCall: TOOL_CALL, options })
  const request = await h.until(e => e.kind === 'approval_request') as { requestId: string; approvalKind: string; options?: { id: string; kind: string; unavailable?: string }[] }
  return { h, answer, request }
}

test('approval_request 带执行器选项：allow_always 置灰并写明原因；状态 awaiting_approval；种类取 toolCall.kind', async () => {
  const { h, request } = await ask()
  assert.equal(request.approvalKind, 'command_execution')
  assert.deepEqual(request.options, [
    { id: 'once', kind: 'allow_once', label: 'Allow once' },
    { id: 'always', kind: 'allow_always', label: 'Always allow', unavailable: PERSISTENT },
    { id: 'reject', kind: 'reject_once', label: 'Reject' },
  ])
  assert.deepEqual(h.statuses().slice(-1), ['awaiting_approval'])
})

test('允许 → allow_once（scope: session 也按一次），从不回 always', async () => {
  const { h, answer, request } = await ask()
  await h.session.approve({ requestId: request.requestId, decision: 'allow', scope: 'session' })
  assert.deepEqual((await answer).result, { outcome: { outcome: 'selected', optionId: 'once' } })
  assert.deepEqual(h.statuses().slice(-1), ['running'])
})

test('拒绝 → reject_once', async () => {
  const { h, answer, request } = await ask()
  await h.session.approve({ requestId: request.requestId, decision: 'deny', reason: 'no' })
  assert.deepEqual((await answer).result, { outcome: { outcome: 'selected', optionId: 'reject' } })
})

test('没有 reject_once 选项时拒绝 → cancelled + error，绝不退而选别的选项', async () => {
  const { h, answer, request } = await ask([PERMISSION_OPTIONS[0]!, PERMISSION_OPTIONS[1]!])
  await h.session.approve({ requestId: request.requestId, decision: 'deny' })
  assert.deepEqual((await answer).result, { outcome: { outcome: 'cancelled' } })
  assert.ok(h.events.some(e => e.kind === 'error' && e.code === 'protocol'))
})

test('未知 requestId → not_deliverable；同一请求只结算一次', async () => {
  const { h, request } = await ask()
  await assert.rejects(h.session.approve({ requestId: 'nope', decision: 'allow' }), (error: { code?: string }) => error.code === 'not_deliverable')
  await h.session.approve({ requestId: request.requestId, decision: 'allow' })
  await assert.rejects(h.session.approve({ requestId: request.requestId, decision: 'allow' }), (error: { code?: string }) => error.code === 'not_deliverable')
})

test('停止时待应答的审批以 cancelled 结算（每个反向请求都有应答）', async () => {
  const { h, answer } = await ask()
  await h.session.stop()
  assert.deepEqual((await answer).result, { outcome: { outcome: 'cancelled' } })
})

test('F007-CODE-002：两个并发审批，答其中一个 → 仍是 awaiting_approval（不发 running，另一张卡不被 UI 判成已应答）；全答完才 running', async () => {
  const h = await openRunning()
  const call = (id: string) => ({ toolCallId: id, title: `echo ${id}`, kind: 'execute', status: 'pending', rawInput: {} })
  const a = h.proc.request('session/request_permission', { sessionId: 's', toolCall: call('c-a'), options: PERMISSION_OPTIONS })
  const b = h.proc.request('session/request_permission', { sessionId: 's', toolCall: call('c-b'), options: PERMISSION_OPTIONS })
  await h.until(e => e.kind === 'approval_request' && (e as { requestId: string }).requestId === 'permission-2')
  await h.session.approve({ requestId: 'permission-1', decision: 'allow' })
  await a
  assert.deepEqual(h.statuses().slice(-1), ['awaiting_approval'], '另一条审批仍待应答')
  await h.session.approve({ requestId: 'permission-2', decision: 'deny' })
  await b
  assert.deepEqual(h.statuses().slice(-1), ['running'])
})

test('F007-CODE-004：审批详情规整成界面认的形状——工具名取首帧标题（bash），命令完整给出，不截断', async () => {
  const h = await openRunning()
  const long = `rm -rf /tmp/orkest-${'x'.repeat(240)}`
  h.proc.update({ sessionUpdate: 'tool_call', toolCallId: 'c-long', title: 'bash', kind: 'execute', status: 'pending', rawInput: {} })
  void h.proc.request('session/request_permission', { sessionId: 's', toolCall: { toolCallId: 'c-long', title: long, kind: 'execute', status: 'pending', rawInput: {} }, options: PERMISSION_OPTIONS })
  const request = await h.until(e => e.kind === 'approval_request') as { detail: { display_name?: string; tool_name?: string; input?: { command?: string } } }
  assert.equal(request.detail.display_name, 'bash')
  assert.equal(request.detail.input?.command, long, '命令原文完整（尾部的危险参数看得见）')
})

test('F007-CODE-004：写文件审批 → input.file_path 取 locations 或标题', async () => {
  const h = await openRunning()
  h.proc.update({ sessionUpdate: 'tool_call', toolCallId: 'c-w', title: 'write', kind: 'edit', status: 'pending', rawInput: {} })
  void h.proc.request('session/request_permission', { sessionId: 's', toolCall: { toolCallId: 'c-w', title: '/tmp/probe.txt', kind: 'edit', status: 'pending', locations: [{ path: '/tmp/probe.txt' }], rawInput: {} }, options: PERMISSION_OPTIONS })
  const request = await h.until(e => e.kind === 'approval_request') as { detail: { display_name?: string; input?: { file_path?: string } } }
  assert.deepEqual([request.detail.display_name, request.detail.input?.file_path], ['write', '/tmp/probe.txt'])
})
