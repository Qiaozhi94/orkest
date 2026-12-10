/**
 * F011 T021（FR-001，AC-001）——竖栏「会话」进入 Orkest 会话面（同一 `orkest-workbench` 面板的第二个工作面），不再切回 dsh 会话页；
 * 「任务」回到任务面。工作面状态在竖栏与工作台之间共享，不持久化（启动仍落在任务面，BUG-20261006002）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { RAIL_ITEMS, railActive, railTarget } from '../src/client/rail-model.ts'
import { ORKEST_PANEL_KEY } from '../src/client/panel-key.ts'
import { createSurfaceState } from '../src/client/surface-state.ts'

const item = (key: string) => {
  const found = RAIL_ITEMS.find(i => i.key === key)
  assert.ok(found !== undefined)
  return found
}

test('任务 / 会话都进 Orkest 工作台面板，分别切任务面 / 会话面；没有条目再切回 dsh 会话页', () => {
  assert.deepEqual(railTarget(item('task')), { panel: ORKEST_PANEL_KEY, surface: 'tasks' })
  assert.deepEqual(railTarget(item('session')), { panel: ORKEST_PANEL_KEY, surface: 'threads' })
  assert.equal(RAIL_ITEMS.some(i => (i.kind as string) === 'conversation'), false)
  assert.deepEqual([item('task').title, item('session').title], ['任务', '会话'], 'BUG-20261017008：悬停提示不再附说明')
})

test('激活态：面板是工作台且工作面一致才算激活；dsh 会话页（null）下两者都不激活', () => {
  assert.equal(railActive(item('session'), ORKEST_PANEL_KEY, 'threads'), true)
  assert.equal(railActive(item('task'), ORKEST_PANEL_KEY, 'threads'), false)
  assert.equal(railActive(item('task'), ORKEST_PANEL_KEY, 'tasks'), true)
  assert.equal(railActive(item('session'), null, 'threads'), false)
})

test('工作面状态：缺省任务面；set 通知订阅者；同值不重复通知', () => {
  const s = createSurfaceState()
  assert.equal(s.get(), 'tasks')
  let n = 0
  const off = s.subscribe(() => { n += 1 })
  s.set('threads'); s.set('threads')
  assert.equal(s.get(), 'threads')
  assert.equal(n, 1)
  off(); s.set('tasks')
  assert.equal(n, 1)
})
