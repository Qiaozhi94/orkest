/**
 * F008 FR-005 / UX-002 / AC-004 —— 审批（固件取自 zcode-c-approval / gate-q11 / gate-q1 的真实报文）：
 * - `interaction/requestPermission` → 带 `riskLevel` 与选项的 `approval_request`；只有「允许一次 / 拒绝」可点，持久授权类置灰；
 * - 应答回传**所选选项自带的 `response` 对象**（不是 optionId）；从不回传 `allow_always` 类；找不到对应选项回拒绝并报错；
 * - 形状陷阱：用户放行而 `permission.resolved` 为 deny → 立即报错、该轮以 protocol 结算（不结算为完成）；
 * - 同一 `requestId` 重发只出一张卡，应答回给最近一条报文的 wire id；
 * - 子 agent 的审批经同一通道到达并注明「子 agent：<description>」；
 * - 审批请求带 `subject`（`cwd_source: unknown`，不填 cwd）；释放时挂着的审批按拒绝作废。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { ExecutorServiceError } from '@qiaozhi/orkest-contracts'

import { PERSISTENT_APPROVAL_UNAVAILABLE } from '../src/capabilities.ts'
import { evidenceWire, permissionParams } from './support/fake-zcode.ts'
import type { Written } from './support/fake-zcode.ts'
import { harness, openReady } from './support/harness.ts'

/** 固件里的第一条权限请求（原样）。 */
function fixturePermission(name: string): Record<string, unknown> {
  const hit = evidenceWire(name).find(w => w.direction === 'in' && w.message.method === 'interaction/requestPermission')
  assert.ok(hit?.message.params !== undefined, `${name} 里没有权限请求`)
  return hit.message.params
}

async function pendingApproval(params: Record<string, unknown>) {
  const h = harness()
  const ctx = await openReady(h, { prompt: '写个文件' })
  const reply = ctx.proc.reverse('interaction/requestPermission', params)
  await ctx.seen.waitFor(events => events.some(e => e.kind === 'approval_request'))
  const request = ctx.seen.events.find(e => e.kind === 'approval_request')
  assert.ok(request?.kind === 'approval_request')
  return { ...ctx, reply, request }
}

test('真实请求（zcode-c-approval）→ approval_request：种类、选项（只有允许一次 / 拒绝可点）、riskLevel、subject、awaiting_approval', async () => {
  const params = fixturePermission('zcode-c-approval.log')
  const { request, seen, session } = await pendingApproval(params)
  assert.equal(request.requestId, params['requestId'])
  assert.equal(request.approvalKind, 'file_write')
  assert.deepEqual(request.options, [
    { id: 'allow_once', kind: 'allow_once', label: 'Allow once' },
    { id: 'allow_project', kind: 'allow_always', label: 'Always allow in this project', unavailable: PERSISTENT_APPROVAL_UNAVAILABLE },
    { id: 'deny', kind: 'deny', label: 'Deny' },
  ])
  const detail = request.detail as Record<string, unknown>
  assert.equal(detail['riskLevel'], 'medium')
  assert.equal(detail['tool_name'], 'Write')
  assert.deepEqual(request.subject, { tool: 'Write', call_id: 'call_d924436c24ef4bc0b80383dc', paths: ['/tmp/orkest-zcode-l2lRN3/probe-write.txt'], cwd_source: 'unknown' })
  assert.equal('cwd' in (request.subject ?? {}), false, 'Bash 工作目录跨调用保持：请求里推不出 cwd，不填')
  assert.ok(seen.events.some(e => e.kind === 'status' && e.state === 'awaiting_approval'))
  await session.dispose()
})

test('允许：回传 allow_once 选项自带的 response 对象（形状陷阱的正面），状态回 running', async () => {
  const { session, reply, request, seen } = await pendingApproval(permissionParams())
  await session.approve({ requestId: request.requestId, decision: 'allow' })
  const answered: Written = await reply
  assert.deepEqual(answered.result, { decision: 'allow', reason: 'Approved once' })
  assert.equal(typeof answered.result, 'object', '不是 optionId 字符串')
  assert.notDeepEqual(answered.result, { decision: 'allow_once' })
  await seen.waitFor(events => events.at(-1)?.kind === 'status' && (events.at(-1) as { state: string }).state === 'running')
  await session.dispose()
})

test('拒绝：回传 deny 选项的 response 原样；从不回传 allow_always 类', async () => {
  const { session, reply, request } = await pendingApproval(permissionParams())
  await session.approve({ requestId: request.requestId, decision: 'deny' })
  assert.deepEqual((await reply).result, { decision: 'deny', reason: 'Denied' })
  await session.dispose()
})

test('没有 allow_once 选项：按拒绝应答并报错，绝不退而选「总是允许」', async () => {
  const params = permissionParams({ options: [permissionParams().options && (permissionParams().options as unknown[])[1], (permissionParams().options as unknown[])[2]] })
  const { session, reply, request, seen, proc } = await pendingApproval(params)
  await session.approve({ requestId: request.requestId, decision: 'allow' })
  const answered = await reply
  assert.equal((answered.result as { decision?: string }).decision, 'deny')
  assert.equal('permissionUpdates' in (answered.result as object), false)
  // F008-CODE-003：轮中途不报 error（Core 会提前结算，之后的事件落进孤儿轮）——只记诊断，轮末唯一一条 error。
  await seen.waitFor(events => events.some(e => e.kind === 'raw' && e.sourceType === 'orkest/turn-failure'))
  assert.equal(seen.events.some(e => e.kind === 'error'), false, '轮中途不发 error')
  proc.event('turn.completed', {})
  await seen.waitFor(events => events.some(e => e.kind === 'status' && e.state === 'idle'))
  const errors = seen.events.filter(e => e.kind === 'error')
  assert.equal(errors.length, 1)
  assert.match((errors[0] as { message: string }).message, /本轮按协议错误结算：.*没有 allow_once 选项/u)
  assert.equal(seen.events.some(e => e.kind === 'turn_completed'), false)
  await session.dispose()
})

test('形状陷阱的反面：用户放行而 permission.resolved 为 deny → 轮中只记诊断，轮末唯一一条 protocol error（不发 turn_completed，F008-CODE-003）', async () => {
  const { session, reply, request, seen, proc } = await pendingApproval(permissionParams())
  await session.approve({ requestId: request.requestId, decision: 'allow' })
  await reply
  proc.event('permission.resolved', { requestId: request.requestId, decision: 'deny', reason: 'invalid response' })
  await seen.waitFor(events => events.some(e => e.kind === 'raw' && e.sourceType === 'orkest/turn-failure'))
  // 该轮其后的事件仍属于这一轮（Core 不会因轮中途的 error 提前结算）。
  proc.event('model.streaming', { kind: 'text_delta', delta: '仍在同一轮' })
  assert.equal(seen.events.some(e => e.kind === 'error'), false, '轮中途不发 error')
  proc.event('turn.completed', {})
  await seen.waitFor(events => events.some(e => e.kind === 'status' && e.state === 'idle'))
  assert.equal(seen.events.some(e => e.kind === 'turn_completed'), false, '形状被拒的一轮不按完成结算')
  const errors = seen.events.filter(e => e.kind === 'error')
  assert.equal(errors.length, 1, '整轮只有一条 error')
  assert.match((errors[0] as { message: string }).message, /本轮按协议错误结算：审批应答形状被拒/u)
  await session.dispose()
})

test('同一 requestId 重发（新 wire id）：只出一张卡，应答回给最近一条报文', async () => {
  const h = harness()
  const { proc, session, seen } = await openReady(h, { prompt: 'x' })
  const params = permissionParams()
  void proc.reverse('interaction/requestPermission', params, 'server-10')
  void proc.reverse('interaction/requestPermission', params, 'server-11')
  const last = proc.reverse('interaction/requestPermission', params, 'server-12')
  await seen.waitFor(events => events.some(e => e.kind === 'approval_request'))
  await new Promise(r => setTimeout(r, 20))
  assert.equal(seen.events.filter(e => e.kind === 'approval_request').length, 1)
  await session.approve({ requestId: String(params['requestId']), decision: 'allow' })
  assert.deepEqual((await last).result, { decision: 'allow', reason: 'Approved once' })
  assert.deepEqual(proc.written.filter(m => m.method === undefined && ['server-10', 'server-11', 'server-12'].includes(String(m.id))).map(m => m.id), ['server-12'])
  await session.dispose()
})

test('子 agent 的审批（gate-q11）：同一通道到达，详情带「子 agent」来源；放行照常', async () => {
  const params = fixturePermission('gate-q11-subagent-approval.log')
  const { request, session, reply } = await pendingApproval(params)
  const detail = request.detail as Record<string, unknown>
  assert.equal(detail['subagent'], 'Write probe file via subagent')
  assert.equal((detail['origin'] as { kind?: string }).kind, 'subagent')
  await session.approve({ requestId: request.requestId, decision: 'allow' })
  assert.deepEqual((await reply).result, { decision: 'allow', reason: 'Approved once' })
  await session.dispose()
})

test('应答一个不在待答里的请求：结构化 not_deliverable；释放时挂着的审批按拒绝作废', async () => {
  const { session, reply } = await pendingApproval(permissionParams())
  await assert.rejects(session.approve({ requestId: 'perm_nope', decision: 'allow' }), (e: unknown) => e instanceof ExecutorServiceError && e.code === 'not_deliverable')
  await session.dispose()
  const answered = await reply
  assert.equal((answered.result as { decision?: string }).decision, 'deny')
  assert.match(String((answered.result as { reason?: string }).reason), /执行器关闭，审批作废/u)
})
