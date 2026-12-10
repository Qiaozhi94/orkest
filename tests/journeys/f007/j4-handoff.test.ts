/**
 * F007 T104 [TEST] 旅程 J4（US-004、AC-006 / AC-012）：OpenCode 成员的 handoff 与协调载体。
 *
 * 步骤断言：宿主工具桩预检通过 → 挂上 `orkest`、执行记录 `host_tools_available = [handoff]`；成员调用 `orkest_handoff` 经权限回调
 * 交给 Core（不产生 approval_request）：不通过回 `reject_once` 且原因落库、通过回 `allow_once`、派工结束时推荐落 `proposed`；
 * 从未收到权限请求就完成的调用按 `observed` 落库；桩预检失败 → `stub_unavailable` 退化、提醒写明「本次执行未能挂上 handoff 工具」；
 * 协调载体清单不含 OpenCode（派工目标仍含），Room 覆盖设为 OpenCode 组合被 `unknown_carrier` 拒绝。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { PERMISSION_OPTIONS, SESSION_ID, createF007Harness, dispatchTo, executionOf, openRoom, waitFor } from './harness.ts'
import type { F007Harness } from './harness.ts'

/** 该派工的 handoff 调用记录（按调用序）。 */
function listSuggestions(h: F007Harness, dispatchId: string) {
  return h.store.list('handoff_suggestions').filter(s => s.dispatch_id === dispatchId).sort((a, b) => a.call_seq - b.call_seq)
}

/** 成员调用一次 `orkest_handoff`：入参随 in_progress 更新先到，权限请求里 rawInput 为空（P5S 实录形状）。 */
async function callHandoff(h: F007Harness, callId: string, args: Record<string, unknown>) {
  const proc = h.proc()
  proc.update({ sessionUpdate: 'tool_call', toolCallId: callId, title: 'orkest_handoff', kind: 'other', status: 'pending', rawInput: {} })
  proc.update({ sessionUpdate: 'tool_call_update', toolCallId: callId, status: 'in_progress', kind: 'other', title: 'orkest_handoff', locations: [], rawInput: args })
  const answer = await proc.request('session/request_permission', { sessionId: SESSION_ID, toolCall: { toolCallId: callId, title: 'orkest_handoff', kind: 'other', status: 'pending', locations: [], rawInput: {} }, options: PERMISSION_OPTIONS })
  proc.update({ sessionUpdate: 'tool_call_update', toolCallId: callId, status: 'completed', content: [{ type: 'content', content: { type: 'text', text: '已提交，等宿主判定' } }] })
  return answer.result
}

async function settleTurn(h: F007Harness, dispatchId: string, text = '做完了。'): Promise<void> {
  const proc = h.proc()
  proc.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
  proc.respond('session/prompt', { stopReason: 'end_turn', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } })
  await waitFor(() => h.core.projection.executionsOf(dispatchId).at(-1)?.observed_state === 'completed')
  await h.settle()
}

test('J4 handoff 经权限回调：不通过回 reject_once 且原因落库，通过回 allow_once；不产生审批；派工结束落推荐', async () => {
  const h = await createF007Harness()
  try {
    const { roomId } = await openRoom(h)
    const d1 = await dispatchTo(h, roomId, 'm-1', 'implement')
    const exec = executionOf(h, d1)
    const proc = h.proc()
    await waitFor(() => proc.requests('session/prompt').length === 1)
    const servers = proc.requests('session/new')[0]!.params!['mcpServers'] as { name: string }[]
    assert.deepEqual(servers.map(s => s.name), ['orkest'], '预检通过 → 挂上宿主工具桩')
    await waitFor(() => h.core.projection.executionsOf(d1).at(-1)?.host_tools_available?.includes('handoff') === true)
    const events = h.eventsOf(exec.executor_session_id)

    const rejected = await callHandoff(h, 'call_bad', { action: 'next_member', instruction: '给下一位成员的信息', combo_ref: 'nope/x/y/z', mode: 'verify', reason: '随便' })
    assert.deepEqual(rejected, { outcome: { outcome: 'selected', optionId: 'reject' } }, 'Core 判不通过 → reject_once')
    const accepted = await callHandoff(h, 'call_ok', { action: 'next_member', instruction: '给下一位成员的信息', combo_ref: h.codexRef, mode: 'verify', reason: '需要独立验证' })
    assert.deepEqual(accepted, { outcome: { outcome: 'selected', optionId: 'once' } }, 'Core 判通过 → allow_once')
    assert.equal(events.some(e => e.kind === 'approval_request'), false, '宿主工具不进用户审批面')

    const suggestions = listSuggestions(h, d1)
    assert.deepEqual(suggestions.map(s => [s.verdict, s.observed_via]), [['rejected', 'callback'], ['accepted', 'callback']])
    assert.ok(suggestions[0]!.reasons.length > 0, '不通过的原因落库（ACP 应答没有原因字段，回不到模型）')

    await settleTurn(h, d1)
    const recommended = h.core.projection.dispatchesOf(roomId).filter(d => (d as { parent_dispatch_id?: string }).parent_dispatch_id === d1)
    assert.equal(recommended.length, 1)
    assert.deepEqual([recommended[0]!.state, recommended[0]!.mode], ['proposed', 'verify'])
  } finally {
    await h.close()
  }
})

test('J4 放行旁路：从未收到权限请求就完成的 orkest_handoff → observed 落库', async () => {
  const h = await createF007Harness()
  try {
    const { roomId } = await openRoom(h)
    // F033：讨论节点的出边允许 done（实现节点只允许交给检视）。
    const d1 = await dispatchTo(h, roomId, 'm-1', 'discuss')
    const proc = h.proc()
    await waitFor(() => proc.requests('session/prompt').length === 1)
    proc.update({ sessionUpdate: 'tool_call', toolCallId: 'call_obs', title: 'orkest_handoff', kind: 'other', status: 'pending', rawInput: {} })
    proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 'call_obs', status: 'in_progress', title: 'orkest_handoff', rawInput: { action: 'done', reason: '已完成' } })
    proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 'call_obs', status: 'completed' })
    await waitFor(() => listSuggestions(h, d1).length === 1)
    assert.deepEqual(listSuggestions(h, d1).map(s => [s.verdict, s.observed_via]), [['accepted', 'observed']])
    await settleTurn(h, d1)
  } finally {
    await h.close()
  }
})

test('J4 桩预检失败：不挂载、执行记 stub_unavailable、派工照常；无建议时提醒写明「本次执行未能挂上 handoff 工具」', async () => {
  const h = await createF007Harness({ configure: runner => { runner.onSpawn = proc => { proc.handlers.set('tools/list', () => ({ tools: [] })) } } })
  try {
    const { roomId } = await openRoom(h)
    const d1 = await dispatchTo(h, roomId, 'm-1', 'implement')
    const proc = h.proc()
    await waitFor(() => proc.requests('session/prompt').length === 1)
    assert.deepEqual(proc.requests('session/new')[0]!.params!['mcpServers'], [], '预检失败 → 不挂载')
    await waitFor(() => h.core.projection.executionsOf(d1).at(-1)?.host_tools_unavailable_reason === 'stub_unavailable')
    assert.deepEqual(h.core.projection.executionsOf(d1).at(-1)?.host_tools_available, [])
    await settleTurn(h, d1)
    const attention = h.core.projection.attention(roomId)
    const item = attention.find(a => a.code === 'member_done_no_suggestion')
    assert.ok(item, `应有「未给建议」提醒：${JSON.stringify(attention.map(a => a.code))}`)
    assert.match(item.summary, /本次执行未能挂上 handoff 工具/u)
  } finally {
    await h.close()
  }
})

test('J4 协调载体：清单不含 OpenCode 组合（含可封闭的 Codex），派工目标仍含；Room 覆盖设为 OpenCode 被 unknown_carrier 拒绝', async () => {
  const h = await createF007Harness()
  try {
    const { roomId } = await openRoom(h)
    const carriers = await h.core.coordinator.carriers()
    assert.ok(carriers.includes(h.codexRef), '可封闭的组合在载体清单里')
    assert.equal(carriers.includes(h.comboRef), false, 'OpenCode 组合不当协调载体')
    assert.ok((await h.core.combos()).some(c => c.comboRef === h.comboRef), '派工目标仍含 OpenCode')
    const set = await h.core.coordinator.setRoomCarrier(roomId, h.comboRef)
    assert.equal((set as { code?: string }).code, 'unknown_carrier')
    assert.equal(h.runner.spawns.length, 0, '判定不拉起任何进程')
  } finally {
    await h.close()
  }
})
