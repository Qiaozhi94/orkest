/**
 * F016-CODE-066 — 「看原文」设下的轨迹焦点只对设下时的画面有效：之后经 onNavigate 以外的路径换了聚焦派工（时间线 / 任务列表），
 * 或该派工有了新执行，焦点作废，副栏回到聚焦派工的最近一次执行、不再写旧调用提示。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { pinTrajectoryFocus, trajectoryFocusAfter } from '../src/client/views/task/plugin-view-model.ts'
import { trajectoryCallHintOf, trajectoryTargetOf } from '../src/client/views/task/trajectory-model.ts'

const exec = (id: string, sequence: number, dispatchId = 'D1') => ({ execution_id: id, dispatch_id: dispatchId, sequence, executor_session_id: `S-${id}` })
const roomOf = (executions: ReturnType<typeof exec>[]) => ({
  dispatches: [
    { dispatch_id: 'D1', state: 'settled', created_at: '2026-10-09T08:00:00.000Z' },
    { dispatch_id: 'D2', state: 'settled', created_at: '2026-10-09T08:01:00.000Z' },
  ],
  executions,
})
const targetOf = (view: ReturnType<typeof roomOf>, executionId: string | undefined) => trajectoryTargetOf(view as never, 'D1', executionId)

test('聚焦派工不变、没有新执行：焦点保持（同一引用，不触发重渲染），副栏仍在那次执行并写调用提示', () => {
  const view = roomOf([exec('E1', 1), exec('E2', 2)])
  const pinned = pinTrajectoryFocus({ dispatchId: 'D1', executionId: 'E1', callId: 'call_a' }, view)
  assert.equal(pinned.latestAtPin, 'E2')
  const after = trajectoryFocusAfter(pinned, 'D1', roomOf([exec('E1', 1), exec('E2', 2)]))
  assert.equal(after, pinned)
  const target = targetOf(view, after?.executionId)
  assert.deepEqual([target.kind === 'ready' ? target.sessionId : target.kind, trajectoryCallHintOf(after, target) !== undefined], ['S-E1', true])
})

test('经 onNavigate 以外的路径换了聚焦派工 → 焦点作废；再聚焦回原派工也不复活旧调用提示', () => {
  const view = roomOf([exec('E1', 1), exec('E2', 2), exec('F1', 1, 'D2')])
  const pinned = pinTrajectoryFocus({ dispatchId: 'D1', executionId: 'E1', callId: 'call_a' }, view)
  assert.equal(trajectoryFocusAfter(pinned, 'D2', view), undefined)
  assert.equal(trajectoryFocusAfter(pinned, undefined, view), undefined, '聚焦被清掉也作废')
  // 作废后状态已是 undefined：再聚焦回 D1 时没有焦点可复活。
  assert.equal(trajectoryFocusAfter(undefined, 'D1', view), undefined)
  const target = targetOf(view, undefined)
  assert.deepEqual([target.kind === 'ready' ? target.sessionId : target.kind, trajectoryCallHintOf(undefined, target)], ['S-E2', undefined])
})

test('该派工有了新执行 → 焦点作废，副栏回到最近一次执行；别的派工有新执行不影响', () => {
  const pinned = pinTrajectoryFocus({ dispatchId: 'D1', executionId: 'E2', callId: 'call_b' }, roomOf([exec('E1', 1), exec('E2', 2)]))
  assert.equal(trajectoryFocusAfter(pinned, 'D1', roomOf([exec('E1', 1), exec('E2', 2), exec('F1', 1, 'D2')])), pinned)
  assert.equal(trajectoryFocusAfter(pinned, 'D1', roomOf([exec('E1', 1), exec('E2', 2), exec('E3', 3)])), undefined)
})

test('设下时还没有 Room 投影：首次读到时补记基线，之后照常判新执行；设下时没有执行（null）也算基线', () => {
  const pinned = pinTrajectoryFocus({ dispatchId: 'D1', callId: 'call_c' }, undefined)
  assert.equal(pinned.latestAtPin, undefined)
  assert.equal(trajectoryFocusAfter(pinned, 'D1', undefined), pinned, '投影仍未到：保持')
  const based = trajectoryFocusAfter(pinned, 'D1', roomOf([exec('E1', 1)]))
  assert.equal(based?.latestAtPin, 'E1')
  assert.equal(trajectoryFocusAfter(based, 'D1', roomOf([exec('E1', 1), exec('E2', 2)])), undefined)
  const none = pinTrajectoryFocus({ dispatchId: 'D1' }, roomOf([]))
  assert.equal(none.latestAtPin, null)
  assert.equal(trajectoryFocusAfter(none, 'D1', roomOf([exec('E1', 1)])), undefined)
})

test('接线（结构）：工作面在聚焦派工 / Room 投影变化时经 trajectoryFocusAfter 重判焦点，导航时经 pinTrajectoryFocus 设下', () => {
  const wb = readFileSync(new URL('../src/client/workbench.tsx', import.meta.url), 'utf8')
  assert.match(wb, /useEffect\(\(\) => \{ setTrajectoryFocus\(f => trajectoryFocusAfter\(f, selected\?\.focusDispatchId, view\)\) \}, \[selected\?\.focusDispatchId, view\]\)/u)
  assert.match(wb, /setTrajectoryFocus\(pinTrajectoryFocus\(plan\.trajectory, view\)\)/u)
  assert.doesNotMatch(wb, /setTrajectoryFocus\(plan\.trajectory\)/u, '不得绕过 pin 直接设焦点（没有基线就判不出新执行）')
})
