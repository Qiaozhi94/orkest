/**
 * F007 T011 / FR-006 / AC-003 —— 引导：在飞时同会话再发一次 prompt，**只结算最先到的回执**，第二次丢弃；不开新轮次。
 * 固件：d-append（两个请求返回同一份结果，id 3 与 id 4 各一次）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { steerRejectionOf } from '@qiaozhi/orkest-contracts'

import { openRunning } from './support/harness.ts'
import { tick, waitFor } from './support/fake-agent.ts'

const RESULT = { stopReason: 'end_turn', usage: { inputTokens: 135, outputTokens: 11, totalTokens: 46226, cachedReadTokens: 46080 }, _meta: {} }

test('引导进入同一轮：两次回执只出一次 turn_completed，第二次进 raw（discarded）', async () => {
  const h = await openRunning()
  await h.session.steer('追加一句')
  await waitFor(() => h.proc.requests('session/prompt').length === 2)
  assert.deepEqual(h.proc.requests('session/prompt')[1]?.params?.['prompt'], [{ type: 'text', text: '追加一句' }])
  h.proc.respond('session/prompt', RESULT, 0)
  h.proc.respond('session/prompt', RESULT, 1)
  await h.until(e => e.kind === 'raw' && e.sourceType === 'orkest/discarded-prompt-response')
  assert.equal(h.events.filter(e => e.kind === 'turn_completed').length, 1)
  assert.equal(h.statuses().filter(s => s === 'running').length, 1, '引导不发第二个 running')
})

test('轮次已结束时引导被结构化拒绝（not_deliverable），不偷偷起新一轮', async () => {
  const h = await openRunning()
  h.proc.respond('session/prompt', RESULT)
  await h.until(e => e.kind === 'turn_completed')
  await assert.rejects(h.session.steer('晚了'), (error: { code?: string }) => error.code === 'not_deliverable')
  await tick(10)
  assert.equal(h.proc.requests('session/prompt').length, 1)
})

test('续派：在飞时 session_busy；结束后同会话再发 prompt；空提示 not_deliverable；晚到的旧回执不结算新轮', async () => {
  const h = await openRunning()
  await assert.rejects(h.session.continue('再来'), (error: { code?: string }) => error.code === 'session_busy')
  h.proc.respond('session/prompt', RESULT)
  await h.until(e => e.kind === 'turn_completed')
  await assert.rejects(h.session.continue(''), (error: { code?: string }) => error.code === 'not_deliverable')
  await h.session.continue('第二轮')
  assert.equal(h.proc.requests('session/prompt').length, 2)
  h.proc.respond('session/prompt', RESULT, 0)
  await tick(20)
  assert.equal(h.events.filter(e => e.kind === 'turn_completed').length, 1, '第一轮的回执重复到达不结算第二轮')
  h.proc.respond('session/prompt', RESULT, 1)
  await waitFor(() => h.events.filter(e => e.kind === 'turn_completed').length === 2)
})

test('按轮模型 / 深度：经 session/set_config_option 下发；不在清单里的值 unsupported', async () => {
  const h = await openRunning({ model: 'opencode-go/glm-5.3' })
  const sets = h.proc.requests('session/set_config_option').map(w => w.params)
  assert.deepEqual(sets, [{ sessionId: 'ses_f46e72734ffeLP7BOJrf3k6hgE', configId: 'model', value: 'opencode-go/glm-5.3' }], '启动时的模型在首轮之前下发')
  h.proc.respond('session/prompt', RESULT)
  await h.until(e => e.kind === 'turn_completed')
  await h.session.continue('第二轮', { effort: 'high' })
  assert.deepEqual(h.proc.requests('session/set_config_option').at(-1)?.params, { sessionId: 'ses_f46e72734ffeLP7BOJrf3k6hgE', configId: 'effort', value: 'high' })
  h.proc.respond('session/prompt', RESULT)
  await waitFor(() => h.events.filter(e => e.kind === 'turn_completed').length === 2)
  await assert.rejects(h.session.continue('第三轮', { model: 'nope/unknown' }), (error: { code?: string }) => error.code === 'unsupported')
})

test('F007-CODE-003：引导那次的 prompt 被 agent 拒绝 → 只进 raw，不结算本轮；主 prompt 随后的 end_turn 照常结算（有用量）', async () => {
  const h = await openRunning()
  await h.session.steer('追加一句')
  await waitFor(() => h.proc.requests('session/prompt').length === 2)
  const steerReq = h.proc.requests('session/prompt')[1]!
  h.proc.send({ jsonrpc: '2.0', id: steerReq.id, error: { code: -32000, message: 'busy' } })
  const rejected = await h.until(e => e.kind === 'raw' && e.sourceType === 'orkest/steer-rejected')
  assert.deepEqual(steerRejectionOf(rejected), { text: '追加一句', reason: 'busy' }, 'F007-CODE-020：带原文，Core 据此对回那条引导')
  assert.equal(h.events.some(e => e.kind === 'error'), false, '引导被拒不是本轮失败')
  h.proc.respond('session/prompt', RESULT, 0)
  const done = await h.until(e => e.kind === 'turn_completed')
  assert.deepEqual((done as { usage?: unknown }).usage, { inputTokens: 135, outputTokens: 11, totalTokens: 46226 })
  assert.deepEqual(h.statuses().slice(-1), ['idle'])
})

test('F007-CODE-010：停止之后、或本轮已以 protocol 失败（禁用工具）之后引导 → not_deliverable 且不发 prompt', async () => {
  const stopped = await openRunning()
  await stopped.session.stop()
  await assert.rejects(stopped.session.steer('停了还追加'), (error: { code?: string }) => error.code === 'not_deliverable')
  assert.equal(stopped.proc.requests('session/prompt').length, 1)

  const failed = await openRunning({ isForbiddenToolCall: t => (t.title === 'question' ? '禁用' : undefined) })
  failed.proc.update({ sessionUpdate: 'tool_call', toolCallId: 'q', title: 'question', kind: 'other', status: 'pending' })
  await failed.until(e => e.kind === 'error')
  await assert.rejects(failed.session.steer('失败了还追加'), (error: { code?: string }) => error.code === 'not_deliverable')
  assert.equal(failed.proc.requests('session/prompt').length, 1)
})
