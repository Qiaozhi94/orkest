/**
 * F053 T005（`FR-002`、`IR-002`、`AC-005`）—— 会话列表行的项目：独立会话取会话自己的项目，任务会话取任务的项目
 * （任务会话即使留有 `Room.project_id` 也不读）；项目记录读不到时只有 id。左栏「独立」档能不能出项目分节只靠这一字段。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { Task } from '@qiaozhi/orkest-core-domain'

import { roomListOf } from '../src/room-list.ts'
import { lifecycleHarness } from './support/lifecycle-harness.ts'

test('会话列表行：独立会话带会话的项目；任务会话按任务；项目记录读不到只有 id', async () => {
  const x = await lifecycleHarness()
  try {
    const { store } = x.h.f
    const at = x.h.f.now()
    await store.put('projects', { project_id: 'prj_a', title: '甲', state: 'active', created_at: at, updated_at: at })
    await store.put('tasks', { ...(store.get('tasks', x.h.task.task_id) as Task), project_id: 'prj_a' })
    await x.addRoom('solo-a', { project_id: 'prj_a' }, true)
    await x.addRoom('solo-gone', { project_id: 'prj_gone' }, true)
    await x.addRoom('solo-plain', {}, true)
    await x.addRoom('in-task-stale', { project_id: 'prj_gone' })
    const rows = new Map(roomListOf(store).map(r => [r.roomId, r]))
    assert.deepEqual([rows.get('solo-a')?.projectId, rows.get('solo-a')?.projectTitle], ['prj_a', '甲'])
    assert.deepEqual([rows.get('solo-gone')?.projectId, rows.get('solo-gone')?.projectTitle], ['prj_gone', undefined])
    assert.equal(rows.get('solo-plain')?.projectId, undefined)
    assert.deepEqual([rows.get('in-task-stale')?.projectId, rows.get('in-task-stale')?.projectTitle], ['prj_a', '甲'], '任务会话按任务的项目，不读 Room.project_id')
  } finally { await x.h.f.close() }
})
