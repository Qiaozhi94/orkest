/**
 * F047 —— 禁用工具的处置可选「结束进程」（`AcpLaunchPlan.forbiddenEndsProcess`）：agy 的子代理 / 定时任务在本轮之外异步运行
 * （T014），只取消本轮挡不住它们；给出该位时命中禁用工具即以 protocol 结算本轮并结束进程（同逐次审批闸的 `#abort`）。
 * 不给时行为不变：protocol + `session/cancel`，等回执结算（OpenCode 的提问工具，F007 FR-010）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { waitFor } from './support/fake-agent.ts'
import { openRunning } from './support/harness.ts'

const forbid = (call: { readonly title?: string }): string | undefined => (call.title === 'Run invoke_subagent' ? '禁用子代理' : undefined)
const CALL = { sessionUpdate: 'tool_call', toolCallId: 's1', title: 'Run invoke_subagent', kind: 'other', status: 'pending' }

test('forbiddenEndsProcess：命中禁用工具 → protocol 一次、本轮结算、结束进程（不等 cancel 回执）', async () => {
  const h = await openRunning({ isForbiddenToolCall: forbid, forbiddenEndsProcess: true })
  h.proc.update(CALL)
  await waitFor(() => h.proc.terminated > 0)
  const errors = h.events.filter(e => e.kind === 'error') as { code: string; message: string }[]
  assert.deepEqual(errors.map(e => e.code), ['protocol'])
  assert.match(errors[0]?.message ?? '', /禁用子代理/u)
  assert.equal(h.proc.requests('session/cancel').length, 0, '直接结束进程，不先取消')
})

test('不给 forbiddenEndsProcess：照旧 protocol + session/cancel，等回执结算、不结束进程', async () => {
  const h = await openRunning({ isForbiddenToolCall: forbid })
  h.proc.update(CALL)
  await waitFor(() => h.proc.written.some(m => m.method === 'session/cancel'))
  h.proc.respond('session/prompt', { stopReason: 'cancelled' })
  await h.until(e => e.kind === 'turn_completed' || (e.kind === 'status' && e.state === 'idle'))
  assert.equal(h.proc.terminated, 0)
})

// 代码检视 F047-CODE-012：子代理 / 定时任务本就在本轮之外异步运行——本轮已结束（或已失败、正等取消回执）时到达的禁用工具调用同样结束进程
test('F047-CODE-012：本轮已结束后才到达的禁用工具调用 → 照样结束进程（不因不在轮次中而被忽略）', async () => {
  const h = await openRunning({ isForbiddenToolCall: forbid, forbiddenEndsProcess: true })
  h.proc.respond('session/prompt', { stopReason: 'end_turn' })
  await h.until(e => e.kind === 'turn_completed')
  h.proc.update(CALL)
  await waitFor(() => h.proc.terminated > 0)
  assert.equal(h.proc.terminated > 0, true)
  // F047-CODE-018：轮次已结算，原因以 raw 事件留痕（不是一条本轮错误）
  const raw = h.events.filter(e => e.kind === 'raw' && (e as { sourceType?: string }).sourceType === 'orkest/forbidden-out-of-turn') as { payload: { message: string } }[]
  assert.equal(raw.length, 1)
  assert.match(raw[0]?.payload.message ?? '', /禁用子代理/u)
  assert.equal(h.events.filter(e => e.kind === 'error').length, 0, '不在轮次中：不补本轮错误')
})
