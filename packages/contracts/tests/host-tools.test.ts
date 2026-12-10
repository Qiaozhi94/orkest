/**
 * F005 T004 / IR-001 / AC-001 — 宿主工具契约（design §4「宿主工具契约」、DQ-024）。
 *
 * 锁住三件事：可用性事件的 payload 只认封闭形状；Claude 的宿主工具名前缀只在契约层剥一次；
 * 受理回执与执行请求**不变**——可用性走事件，不进回执（DOC-070）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  HOST_TOOLS_SOURCE_TYPE,
  acceptedExecution,
  hostToolNameOf,
  hostToolsAvailabilityEvent,
  hostToolsAvailabilityOf,
} from '../src/index.ts'
import type { ContinueExecutionRequest, ExecutorEvent, StartExecutionRequest } from '../src/index.ts'

test('DOC-070：受理回执仍只有 sessionId / executionId 两个键', () => {
  assert.deepEqual(Object.keys(acceptedExecution('s', 'e')).sort(), ['executionId', 'sessionId'])
})

test('DOC-069：执行请求不带宿主工具——工具是服务级登记，不是请求入参', () => {
  const start: StartExecutionRequest = {
    executorId: 'claude-code', workspace: '/w', prompt: 'p',
    // @ts-expect-error 宿主工具不随执行请求携带（setHostTools 服务级登记）
    hostTools: [],
  }
  const cont: ContinueExecutionRequest = {
    sessionId: 's', prompt: 'p',
    // @ts-expect-error 同上：续派也不带
    onHostToolCall: async () => ({ ok: true, text: '' }),
  }
  assert.ok(start && cont)
})

test('可用性事件：构造与解析互逆，sourceType 固定', () => {
  const draft = hostToolsAvailabilityEvent({ available: ['handoff'] })
  assert.equal(draft.kind, 'raw')
  assert.equal(draft.sourceType, HOST_TOOLS_SOURCE_TYPE)
  assert.equal(HOST_TOOLS_SOURCE_TYPE, 'orkest/host-tools')
  const event = { ...draft, at: 1, elapsedMs: 0 } as ExecutorEvent
  assert.deepEqual(hostToolsAvailabilityOf(event), { available: ['handoff'] })

  const rejected = hostToolsAvailabilityEvent({ available: [], reason: 'cli_rejected' })
  assert.deepEqual(hostToolsAvailabilityOf({ ...rejected, at: 1, elapsedMs: 0 } as ExecutorEvent), { available: [], reason: 'cli_rejected' })
})

test('F007 IR-003：可用性原因接受 stub_unavailable（桩预检失败）', () => {
  const stub = hostToolsAvailabilityEvent({ available: [], reason: 'stub_unavailable' })
  assert.deepEqual(hostToolsAvailabilityOf({ ...stub, at: 1, elapsedMs: 0 } as ExecutorEvent), { available: [], reason: 'stub_unavailable' })
})

test('可用性事件：别的 raw、形状不对的 payload 一律不认（不猜）', () => {
  const raw = (sourceType: string, payload: unknown) => ({ kind: 'raw', sourceType, payload, at: 1, elapsedMs: 0 }) as ExecutorEvent
  assert.equal(hostToolsAvailabilityOf(raw('orkest/replay-gap', { available: ['handoff'] })), undefined)
  assert.equal(hostToolsAvailabilityOf(raw(HOST_TOOLS_SOURCE_TYPE, null)), undefined)
  assert.equal(hostToolsAvailabilityOf(raw(HOST_TOOLS_SOURCE_TYPE, { available: 'handoff' })), undefined)
  assert.equal(hostToolsAvailabilityOf(raw(HOST_TOOLS_SOURCE_TYPE, { available: [1] })), undefined)
  assert.equal(hostToolsAvailabilityOf(raw(HOST_TOOLS_SOURCE_TYPE, { available: [], reason: 'session_predates' })), undefined,
    'session_predates 是 Core 继承时的判断，执行器不会报它')
  assert.equal(hostToolsAvailabilityOf(raw(HOST_TOOLS_SOURCE_TYPE, { available: [], extra: 1 })), undefined)
  assert.equal(hostToolsAvailabilityOf({ kind: 'turn_completed', at: 1, elapsedMs: 0 } as ExecutorEvent), undefined)
})

test('可用性 payload 是冻结的副本：改调用方的数组不影响已发出的事件', () => {
  const available = ['handoff']
  const draft = hostToolsAvailabilityEvent({ available })
  available.push('recommend')
  assert.deepEqual((draft.payload as { available: string[] }).available, ['handoff'])
  assert.ok(Object.isFrozen((draft.payload as { available: string[] }).available))
})

test('Claude 的宿主工具名：只剥 mcp__orkest__ 前缀，其它 MCP 工具不是宿主工具', () => {
  assert.equal(hostToolNameOf('mcp__orkest__handoff'), 'handoff')
  assert.equal(hostToolNameOf('mcp__other__handoff'), undefined)
  assert.equal(hostToolNameOf('handoff'), undefined)
  assert.equal(hostToolNameOf('mcp__orkest__'), undefined)
})
