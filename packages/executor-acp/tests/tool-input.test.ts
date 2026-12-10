/**
 * F018 T019 / IR-005 / FR-008 / AC-006 —— 工具入参补充 `tool_input` 与结果终态保真。
 * 固件取自探针 O3（read / grep 首帧 `rawInput: {}`、`in_progress` 才带完整入参）与 O6c（bash 首帧只有会话目录，
 * 应答后的 `in_progress` 带 `command` + `workdir`）。
 *
 * 锁住：首次拿到与 `tool_use` 不同的完整入参时发一条 `tool_input`，每个 callId 至多一次、排在同帧的结果之前；
 * 只补给已声明的调用；入参与声明相同不发；终态 `completed` / `failed` / `cancelled` 原样进 `tool_result.status`。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { ExecutorEvent } from '@qiaozhi/orkest-contracts'

import { openRunning } from './support/harness.ts'
import { tick, waitFor } from './support/fake-agent.ts'

const D = '/work/space'
const inputs = (events: readonly ExecutorEvent[]) => events.filter(e => e.kind === 'tool_input') as { callId: string; input: unknown }[]
const results = (events: readonly ExecutorEvent[]) => events.filter(e => e.kind === 'tool_result') as { callId: string; status?: string }[]

test('read（O3）：首帧入参为空 → in_progress 带完整入参时发一条 tool_input；后续更新不再发', async () => {
  const h = await openRunning()
  h.proc.update({ sessionUpdate: 'tool_call', toolCallId: 'c-read', title: 'read', kind: 'read', status: 'pending', rawInput: {} })
  h.proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 'c-read', title: 'read', kind: 'read', status: 'in_progress', rawInput: { filePath: `${D}/a.txt` } })
  h.proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 'c-read', status: 'in_progress', rawInput: { filePath: `${D}/a.txt`, offset: 10 } })
  h.proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 'c-read', title: 'a.txt', status: 'completed', rawInput: { filePath: `${D}/b.txt` }, rawOutput: { output: 'x' } })
  await h.until(e => e.kind === 'tool_result')
  assert.deepEqual(inputs(h.events).map(e => [e.callId, e.input]), [['c-read', { filePath: `${D}/a.txt` }]])
  const use = h.events.find(e => e.kind === 'tool_use') as { input: unknown }
  assert.deepEqual(use.input, {}, '已发的 tool_use 不改写')
})

test('bash（O6c）：首帧只有会话目录 → 应答后带 command + workdir 的更新发 tool_input；顺序在 tool_use 之后', async () => {
  const h = await openRunning()
  h.proc.update({ sessionUpdate: 'tool_call', toolCallId: 'c-pwd', title: 'bash', kind: 'execute', status: 'pending', rawInput: { cwd: D } })
  h.proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 'c-pwd', status: 'in_progress', rawInput: { command: 'pwd', workdir: 'sub' }, locations: [{ path: `${D}/sub` }] })
  h.proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 'c-pwd', status: 'completed', rawOutput: { output: `${D}/sub` } })
  await h.until(e => e.kind === 'tool_result')
  assert.deepEqual(inputs(h.events).map(e => [e.callId, e.input]), [['c-pwd', { command: 'pwd', workdir: 'sub' }]])
  const kinds = h.events.filter(e => e.kind === 'tool_use' || e.kind === 'tool_input' || e.kind === 'tool_result').map(e => e.kind)
  assert.deepEqual(kinds, ['tool_use', 'tool_input', 'tool_result'])
})

test('终态帧首次带入参：tool_input 排在同帧的 tool_result 之前', async () => {
  const h = await openRunning()
  h.proc.update({ sessionUpdate: 'tool_call', toolCallId: 'c-g', title: 'grep', kind: 'search', status: 'pending', rawInput: {} })
  h.proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 'c-g', status: 'completed', rawInput: { pattern: 'foo' }, rawOutput: { output: '' } })
  await h.until(e => e.kind === 'tool_result')
  const kinds = h.events.filter(e => e.kind === 'tool_input' || e.kind === 'tool_result').map(e => e.kind)
  assert.deepEqual(kinds, ['tool_input', 'tool_result'])
})

test('入参与 tool_use 已带的相同 → 不发 tool_input', async () => {
  const h = await openRunning()
  h.proc.update({ sessionUpdate: 'tool_call', toolCallId: 'c-same', title: 'bash', kind: 'execute', status: 'pending', rawInput: { command: 'ls' } })
  h.proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 'c-same', status: 'in_progress', rawInput: { command: 'ls' } })
  h.proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 'c-same', status: 'completed', rawOutput: { output: '' } })
  await h.until(e => e.kind === 'tool_result')
  assert.deepEqual(inputs(h.events), [])
})

test('没有 tool_call 首帧（未声明的调用）→ 不发 tool_input（补充只指向已发出的 tool_use）', async () => {
  const h = await openRunning()
  h.proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 'c-ghost', status: 'in_progress', rawInput: { command: 'ls' } })
  await h.until(e => e.kind === 'raw' && e.sourceType === 'tool_call_update')
  await tick()
  assert.deepEqual(inputs(h.events), [])
})

test('两个调用各自至多一次', async () => {
  const h = await openRunning()
  for (const id of ['c-1', 'c-2']) h.proc.update({ sessionUpdate: 'tool_call', toolCallId: id, title: 'glob', kind: 'search', status: 'pending', rawInput: {} })
  for (const id of ['c-1', 'c-2', 'c-1', 'c-2']) h.proc.update({ sessionUpdate: 'tool_call_update', toolCallId: id, status: 'in_progress', rawInput: { pattern: `${id}/*` } })
  await waitFor(() => h.events.filter(e => e.kind === 'raw' && e.sourceType === 'tool_call_update').length === 4)
  assert.deepEqual(inputs(h.events).map(e => e.callId), ['c-1', 'c-2'])
})

test('终态照原样进 status：completed / failed 取 ACP 原状态，停止后未到终态的记 cancelled', async () => {
  const h = await openRunning()
  h.proc.update({ sessionUpdate: 'tool_call', toolCallId: 'c-ok', title: 'bash', kind: 'execute', status: 'pending', rawInput: {} })
  h.proc.update({ sessionUpdate: 'tool_call', toolCallId: 'c-bad', title: 'bash', kind: 'execute', status: 'pending', rawInput: {} })
  h.proc.update({ sessionUpdate: 'tool_call', toolCallId: 'c-stop', title: 'bash', kind: 'execute', status: 'pending', rawInput: {} })
  // 同一 rawOutput、不同终态：落盘后靠 status 区分（design §4「结果状态保真」）。
  h.proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 'c-ok', status: 'completed', rawOutput: { output: 'same' } })
  h.proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 'c-bad', status: 'failed', rawOutput: { output: 'same' } })
  await waitFor(() => results(h.events).length === 2)
  await h.session.stop()
  await waitFor(() => h.proc.requests('session/cancel').length === 1)
  h.proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 'c-stop', status: 'completed', rawOutput: { output: 'late' } })
  h.proc.respond('session/prompt', { stopReason: 'cancelled' })
  await h.until(e => e.kind === 'turn_completed')
  assert.deepEqual(results(h.events).map(r => [r.callId, r.status]), [['c-ok', 'completed'], ['c-bad', 'failed'], ['c-stop', 'cancelled']])
})
