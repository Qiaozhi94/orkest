/**
 * F007 T102 [TEST] 旅程 J2（US-003、AC-004 / AC-011）：审批两选。
 *
 * 步骤断言：审批卡按执行器选项渲染（经 Core 的执行事件流 → core-ui 的 `approvalChoicesOf`），「总是允许」置灰且写明原因；
 * 允许 → 回给 agent 的只可能是 `allow_once`（从不回 always）；拒绝 → `reject_once`，成员同轮继续答复、`end_turn` 不判停止；
 * `approvals_active = false`（带插件的规则表，注入压不住）时出现「本机不经审批」说明并写明未生效的注入项。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { ExecutionStreamItem } from '../../../packages/core-service/src/types.ts'
import { approvalChoicesOf } from '../../../packages/core-ui/src/client/approval-model.ts'
import { approvalsNoteOf } from '../../../packages/core-ui/src/client/inflight-model.ts'
import { fixture } from '../../../packages/executor-opencode/tests/support/fake-runner.ts'
import { PERMISSION_OPTIONS, createF007Harness, dispatchTo, executionOf, waitFor } from './harness.ts'
import type { F007Harness } from './harness.ts'

const TOOL = { toolCallId: 'call_00_deny', title: 'echo ORKEST_P15_DENY', kind: 'execute', status: 'pending', locations: [], rawInput: { command: 'echo ORKEST_P15_DENY' } }

/**
 * F018：`echo` 属预置只读包，标准档下会被自动放行、不出卡；本旅程验的是审批卡与回给 agent 的选项，任务用严格档（必弹卡）。
 */
async function strictRoom(h: F007Harness): Promise<{ roomId: string }> {
  const { room } = await h.core.tasks.createTask({ goal: 'OpenCode 审批旅程', idempotencyKey: 'create-approval-strict', approvalTier: 'strict' })
  return { roomId: room.room_id }
}

/** 派工并让成员请求一次 bash 审批；返回 agent 侧拿到的应答（Promise）与 Core 执行流里的审批条目。 */
async function askApproval(h: F007Harness, roomId: string, id: string) {
  const dispatchId = await dispatchTo(h, roomId, id, 'discuss')
  const exec = executionOf(h, dispatchId)
  const items: ExecutionStreamItem[] = []
  void (async () => { for await (const item of h.core.executionEvents(exec.execution_id)) items.push(item) })()
  const proc = h.proc()
  await waitFor(() => proc.requests('session/prompt').length > 0)
  proc.update({ sessionUpdate: 'tool_call', toolCallId: TOOL.toolCallId, title: 'bash', kind: 'execute', status: 'pending', rawInput: {} })
  const answer = proc.request('session/request_permission', { sessionId: 'ses_f46e72734ffeLP7BOJrf3k6hgE', toolCall: TOOL, options: PERMISSION_OPTIONS })
  await waitFor(() => items.some(i => i.kind === 'approval_request'))
  await waitFor(() => h.core.projection.executionsOf(dispatchId).at(-1)?.observed_state === 'waiting_approval')
  return { dispatchId, exec, proc, answer, item: items.find(i => i.kind === 'approval_request')!, items }
}

test('J2 允许：两选渲染、总是允许置灰、回给 agent 的是 allow_once', async () => {
  const h = await createF007Harness()
  try {
    const { roomId } = await strictRoom(h)
    const { exec, item, answer } = await askApproval(h, roomId, 'm-1')
    const choices = approvalChoicesOf(item.optionsJson, 'OpenCode')
    assert.deepEqual(choices.map(c => [c.label, 'decision' in c ? c.decision : undefined]), [['允许一次', 'allow'], ['始终允许', undefined], ['拒绝', 'deny']])
    const always = choices.find(c => c.label === '始终允许') as { unavailable?: string }
    // F018 FR-005 取代 F007 裁决 #1 的提示：持久允许改由 Orkest 记住（基线稿 VS-15「由 Orkest 记住」）
    assert.equal(always.unavailable, 'OpenCode 的「始终允许」记在 CLI 内部、之后的调用不再经过 Orkest：由 Orkest 记住——用下面的「记住此规则（本项目）」', 'UX-002 原文')
    await h.core.dispatch.answerApproval({ executionId: exec.execution_id, requestId: item.requestId!, decision: 'allow' })
    assert.deepEqual((await answer).result, { outcome: { outcome: 'selected', optionId: 'once' } }, '从不回传 always')
  } finally {
    await h.close()
  }
})

test('J2 拒绝：回 reject_once，成员同轮继续答复，end_turn 不判停止', async () => {
  const h = await createF007Harness()
  try {
    const { roomId } = await strictRoom(h)
    const { dispatchId, exec, proc, item, answer } = await askApproval(h, roomId, 'm-1')
    await h.core.dispatch.answerApproval({ executionId: exec.execution_id, requestId: item.requestId!, decision: 'deny' })
    assert.deepEqual((await answer).result, { outcome: { outcome: 'selected', optionId: 'reject' } })
    proc.update({ sessionUpdate: 'tool_call_update', toolCallId: TOOL.toolCallId, status: 'failed', rawOutput: { error: 'The user rejected permission to use this specific tool call.' } })
    proc.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'REJECTED_OK' } })
    proc.respond('session/prompt', { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 3, totalTokens: 13 } })
    await waitFor(() => h.core.projection.executionsOf(dispatchId).at(-1)?.observed_state === 'completed')
    const answerText = await h.core.projection.executionAnswer(exec.execution_id)
    assert.equal(answerText.kind, 'complete', '拒绝后的 end_turn 结算为完成而不是停止')
    assert.match(answerText.kind === 'complete' ? answerText.text : '', /REJECTED_OK/u)
  } finally {
    await h.close()
  }
})

test('J2 本机注入未生效（带插件规则表）：approvals_active = false，出现「本机不经审批」说明并写明未生效的注入项', async () => {
  const h = await createF007Harness({
    configure: runner => {
      const base = runner.agentList
      runner.agentList = call => call.env?.['OPENCODE_CONFIG_CONTENT'] === undefined ? base(call) : { code: 0, lines: fixture('agent-list-plugged-injected.txt').split('\n'), stderr: '', timedOut: false, truncated: false }
    },
  })
  try {
    const opencode = (await h.core.executors()).find(e => e.executorId === 'opencode')!
    assert.equal(opencode.capabilities.approvals, true)
    assert.equal(opencode.capabilities.approvals_active, false)
    const note = approvalsNoteOf(opencode)
    assert.match(note ?? '', /^本机不经审批：/u)
    assert.match(note ?? '', /未生效/u)
    assert.match(note ?? '', /task/u, '写明是哪一项注入没压住')
  } finally {
    await h.close()
  }
})

test('J2 对照：--pure 下注入全部生效 → approvals_active = true，不出现说明（Claude / Codex 的行为不受影响）', async () => {
  const h = await createF007Harness()
  try {
    const statuses = await h.core.executors()
    const opencode = statuses.find(e => e.executorId === 'opencode')!
    assert.equal(opencode.capabilities.approvals_active, true)
    assert.equal(approvalsNoteOf(opencode), undefined)
  } finally {
    await h.close()
  }
})
