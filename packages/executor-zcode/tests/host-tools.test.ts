/**
 * F008 FR-008 / AC-006 —— `handoff` 经会话级 `mcpServers` 接入（固件取自门前探针 Q10 / Q10M）：
 * - `session/create` 之前以 `mcp/list` **连接模式**（不传 `mode`）预检：`connected` 且工具数相符才挂载；
 *   `failed` 或工具数不符 → 不挂载、可用性 `[]` + `stub_unavailable`，诊断带 `error` / `failureKind`；
 * - `session/create` 带 `mcpServers` 被 CLI 以错误应答拒绝 → 不带工具重试一次，可用性 `[]` + `cli_rejected`；
 * - 宿主工具调用（`mcp__orkest__handoff`）经 `interaction/requestPermission` 到达：交共享层判定、不产生审批卡；
 *   通过回「允许一次」的 `response` 原样，不通过回拒绝选项的 `response` 且 `reason` = 判定文本、其余字段原样；从不选「总是允许」。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { hostToolsAvailabilityOf } from '@qiaozhi/orkest-contracts'
import type { HostToolVerdict } from '@qiaozhi/orkest-contracts'

import { HOST_TOOLS_SERVER_NAME } from '../src/adapter.ts'
import { createResult, evidenceWire } from './support/fake-zcode.ts'
import { harness, openReady } from './support/harness.ts'
import type { AdapterHostToolCall } from '../src/types.ts'

const HANDOFF = { name: 'handoff', description: 'Record the next step', inputSchema: { type: 'object', properties: { summary: { type: 'string' } }, required: ['summary'], additionalProperties: false } }

/** Q10M 固件里 mcp/list 的 orkest 状态（连接模式；正常 / 写错的桩）。 */
function q10mStatus(variant: 'ok' | 'broken'): Record<string, unknown> {
  const text = readFileSync(new URL('./fixtures/evidence/gate-q10m-mcp-list.log', import.meta.url), 'utf8')
  const line = text.split('\n').find(l => l.includes('"probe":"mcp/list"') && l.includes(`"variant":"${variant}"`) && l.includes('"mode":"connect"'))
  const meta = JSON.parse(line ?? '{}') as { orkest?: Record<string, unknown> }
  assert.ok(meta.orkest !== undefined, `固件里没有 ${variant}`)
  return meta.orkest
}

function withTools(calls: AdapterHostToolCall[], verdict: HostToolVerdict = { ok: true, text: '已记录' }) {
  return { hostTools: [HANDOFF], onHostToolCall: async (call: AdapterHostToolCall) => { calls.push(call); return verdict } }
}

test('预检 connected（Q10M ok）：连接模式（不传 mode），create 带 orkest 挂载，可用性报 handoff', async () => {
  const h = harness()
  const status = q10mStatus('ok')
  h.runner.onSpawn = proc => { proc.handlers.set('mcp/list', () => ({ statuses: { orkest: status } })) }
  const { proc, session, seen } = await openReady(h, withTools([]))
  const [list] = proc.requests('mcp/list')
  assert.equal('mode' in (list?.params ?? {}), false, '连接模式：不传 mode（status 模式不重连）')
  const mcp = proc.requests('session/create')[0]?.params?.['mcpServers'] as { name: string; env: { name: string; value: string }[] }[]
  assert.equal(mcp?.[0]?.name, HOST_TOOLS_SERVER_NAME)
  assert.deepEqual(JSON.parse(mcp[0]?.env.find(e => e.name === 'ORKEST_HOST_TOOLS')?.value ?? '[]').map((t: { name: string }) => t.name), ['handoff'])
  assert.deepEqual(seen.events.map(hostToolsAvailabilityOf).filter(a => a !== undefined), [{ available: ['handoff'] }])
  assert.deepEqual(session.hostToolsDeclared, ['handoff'])
  await session.dispose()
})

test('预检 failed（Q10M broken）：不挂载、stub_unavailable，诊断带 error 与 failureKind；派工照常', async () => {
  const h = harness()
  const status = q10mStatus('broken')
  h.runner.onSpawn = proc => { proc.handlers.set('mcp/list', () => ({ statuses: { orkest: status } })) }
  const { proc, session, seen } = await openReady(h, withTools([]))
  assert.equal('mcpServers' in (proc.requests('session/create')[0]?.params ?? {}), false)
  assert.deepEqual(seen.events.map(hostToolsAvailabilityOf).filter(a => a !== undefined), [{ available: [], reason: 'stub_unavailable' }])
  const diag = seen.raw('orkest/host-tools-preflight')[0] as { payload: { error?: string; failureKind?: string } } | undefined
  assert.equal(diag?.payload.failureKind, 'process_start_failed')
  assert.match(diag?.payload.error ?? '', /ENOENT/u)
  assert.ok(seen.events.some(e => e.kind === 'status' && e.state === 'ready'))
  await session.dispose()
})

test('预检 connected 但工具数不符：同样不挂载、stub_unavailable', async () => {
  const h = harness()
  h.runner.onSpawn = proc => { proc.handlers.set('mcp/list', () => ({ statuses: { orkest: { status: 'connected', toolCount: 0 } } })) }
  const { session, seen } = await openReady(h, withTools([]))
  assert.deepEqual(seen.events.map(hostToolsAvailabilityOf).filter(a => a !== undefined), [{ available: [], reason: 'stub_unavailable' }])
  await session.dispose()
})

test('create 因 mcpServers 被 CLI 拒（错误应答）→ 不带工具重试一次，cli_rejected；派工照常', async () => {
  const h = harness()
  h.runner.onSpawn = proc => {
    proc.handlers.set('mcp/list', () => ({ statuses: { orkest: { status: 'connected', toolCount: 1 } } }))
    proc.handlers.set('session/create', m => ('mcpServers' in (m.params ?? {}) ? { error: { code: -32602, message: 'unknown field mcpServers' } } : createResult()))
  }
  const { proc, session, seen } = await openReady(h, withTools([]))
  const creates = proc.requests('session/create')
  assert.deepEqual(creates.map(c => 'mcpServers' in (c.params ?? {})), [true, false])
  assert.deepEqual(seen.events.map(hostToolsAvailabilityOf).filter(a => a !== undefined), [{ available: [], reason: 'cli_rejected' }])
  assert.ok(seen.events.some(e => e.kind === 'status' && e.state === 'ready'))
  await session.dispose()
})

test('F008-CODE-007：create 带 mcpServers 失败但不是参数类错误（-32022 偏好应答超时）→ 不去掉工具重试、不报 cli_rejected，照常按启动失败结算', async () => {
  const h = harness()
  h.runner.onSpawn = proc => {
    proc.handlers.set('mcp/list', () => ({ statuses: { orkest: { status: 'connected', toolCount: 1 } } }))
    proc.handlers.set('session/create', () => ({ error: { code: -32022, message: 'runtime preferences timed out' } }))
  }
  const { proc, session, seen } = await openReady(h, withTools([]))
  assert.equal(proc.requests('session/create').length, 1, '不重试')
  assert.equal(seen.events.some(e => hostToolsAvailabilityOf(e)?.reason === 'cli_rejected'), false)
  const error = seen.events.find(e => e.kind === 'error')
  assert.ok(error?.kind === 'error' && /-32022/u.test(error.message), JSON.stringify(error))
  await session.dispose()
})

test('宿主工具调用（Q10 accept 固件）：交共享层判定、不出审批卡；通过回 allow_once 的 response 原样', async () => {
  const params = evidenceWire('gate-q10-host-tool-accept.log').find(w => w.message.method === 'interaction/requestPermission')?.message.params
  assert.ok(params !== undefined)
  const calls: AdapterHostToolCall[] = []
  const h = harness()
  h.runner.onSpawn = proc => { proc.handlers.set('mcp/list', () => ({ statuses: { orkest: { status: 'connected', toolCount: 1 } } })) }
  const { proc, session, seen } = await openReady(h, withTools(calls))
  const reply = await proc.reverse('interaction/requestPermission', params)
  assert.deepEqual(calls, [{ toolName: 'handoff', args: { summary: 'probe done', next: 'none' }, via: 'callback' }])
  assert.deepEqual(reply.result, { decision: 'allow', reason: 'Approved once' })
  assert.equal(seen.events.some(e => e.kind === 'approval_request'), false, '宿主工具不进用户审批面')
  await session.dispose()
})

test('宿主工具判定不通过：回拒绝选项的 response，reason 换成判定文本、其余字段原样；从不选「总是允许」', async () => {
  const params = evidenceWire('gate-q10-host-tool-deny.log').find(w => w.message.method === 'interaction/requestPermission')?.message.params
  assert.ok(params !== undefined)
  const h = harness()
  h.runner.onSpawn = proc => { proc.handlers.set('mcp/list', () => ({ statuses: { orkest: { status: 'connected', toolCount: 1 } } })) }
  const { proc, session } = await openReady(h, withTools([], { ok: false, text: '校验未通过：缺少必填字段（combo_ref / mode / reason）' }))
  const reply = await proc.reverse('interaction/requestPermission', params)
  assert.deepEqual(reply.result, { decision: 'deny', reason: '校验未通过：缺少必填字段（combo_ref / mode / reason）' })
  assert.equal('permissionUpdates' in (reply.result as object), false)
  await session.dispose()
})
