/**
 * F016-CODE-027（`AC-009`, `AC-010`, `UX-004`, `UX-007`）——插件视图请 Core 导航（`TaskViewOwnerProps.navigate`）：
 * - `room`：切到会话页签、聚焦派工；轨迹副栏打开那次执行（给了 `executionId` 取那次，不是最近一次），并写明要回看的调用 `callId`；
 * - `view`：切到 viewKey 所在的插件页签并带 focus（与任务头动作同一机制）；未知 viewKey 不导航。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { TaskViewNavigation } from '@qiaozhi/orkest-contracts/client'

import { navigationOf, taskViewOwnerOf } from '../src/client/views/task/plugin-view-model.ts'
import { trajectoryCallHintOf, trajectoryTargetOf } from '../src/client/views/task/trajectory-model.ts'

const view = {
  dispatches: [{ dispatch_id: 'D1', state: 'settled', created_at: '2026-10-09T08:00:00.000Z' }],
  executions: [
    { execution_id: 'E1', dispatch_id: 'D1', sequence: 1, executor_session_id: 'S-old' },
    { execution_id: 'E2', dispatch_id: 'D1', sequence: 2, executor_session_id: 'S-new' },
  ],
} as never

test('room 导航：切到会话页签、聚焦派工，轨迹焦点带执行与调用', () => {
  assert.deepEqual(navigationOf({ kind: 'room', dispatchId: 'D1', executionId: 'E1', callId: 'call_a' }), { tab: 'room', trajectory: { dispatchId: 'D1', executionId: 'E1', callId: 'call_a' } })
  assert.deepEqual(navigationOf({ kind: 'room', dispatchId: 'D1' }), { tab: 'room', trajectory: { dispatchId: 'D1' } })
})

test('view 导航：切到插件页签并带 focus；未知 viewKey 不导航', () => {
  assert.deepEqual(navigationOf({ kind: 'view', viewKey: 'resources', focus: { kind: 'output', outputRefId: 'out_1' } }),
    { tab: 'resources', focus: { tab: 'resources', focus: { kind: 'output', outputRefId: 'out_1' } } })
  assert.deepEqual(navigationOf({ kind: 'view', viewKey: 'acceptance' }), { tab: 'acceptance' })
  assert.equal(navigationOf({ kind: 'view', viewKey: 'nope' }), undefined)
})

test('owner props：宿主给了导航就带上 navigate；不给时形状不变', () => {
  const calls: TaskViewNavigation[] = []
  const owner = taskViewOwnerOf('tsk_1', undefined, to => { calls.push(to) })
  owner.navigate?.({ kind: 'room', dispatchId: 'D1' })
  assert.deepEqual(calls, [{ kind: 'room', dispatchId: 'D1' }])
  assert.deepEqual(Object.keys(taskViewOwnerOf('tsk_1', undefined)), ['taskId'])
})

test('轨迹对象：给了执行 id 取那次执行的会话（不是最近一次）；执行不属于该派工 / 不存在 → 退回最近一次', () => {
  assert.deepEqual(trajectoryTargetOf(view, 'D1', 'E1'), { kind: 'ready', dispatchId: 'D1', sessionId: 'S-old' })
  assert.deepEqual(trajectoryTargetOf(view, 'D1', 'E9'), { kind: 'ready', dispatchId: 'D1', sessionId: 'S-new' })
  assert.deepEqual(trajectoryTargetOf(view, 'D1'), { kind: 'ready', dispatchId: 'D1', sessionId: 'S-new' })
})

test('轨迹副栏写明要回看的调用：只在副栏正显示该派工时', () => {
  const ready = { kind: 'ready' as const, dispatchId: 'D1', sessionId: 'S-old' }
  assert.match(trajectoryCallHintOf({ dispatchId: 'D1', callId: 'call_a' }, ready) ?? '', /call_a/u)
  assert.equal(trajectoryCallHintOf({ dispatchId: 'D2', callId: 'call_a' }, ready), undefined, '副栏换到别的派工：不再提示')
  assert.equal(trajectoryCallHintOf({ dispatchId: 'D1' }, ready), undefined, '没有调用：不提示')
  assert.equal(trajectoryCallHintOf(undefined, ready), undefined)
})
