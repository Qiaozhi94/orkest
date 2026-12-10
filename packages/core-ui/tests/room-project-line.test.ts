/**
 * F053 T011（`FR-006`、`IR-003`、`UX-003`、`AC-006`）—— 独立会话头的所属项目行与转成任务确认里的项目说明。
 *
 * 项目取会话列表行（与左栏同一来源，F053-DOC-004）；项目会话不显示工作目录行；任务会话的项目在任务头，这里不给。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { ROOM_PROJECT_COPY, roomProjectOf } from '../src/client/views/threads/room-project-model.ts'

test('roomProjectOf：独立会话带项目给模型；项目名读不到写「未知项目」；无项目或任务会话不给', () => {
  assert.deepEqual(roomProjectOf({ projectId: 'prj_a', projectTitle: '甲' }), { projectId: 'prj_a', title: '甲' })
  assert.deepEqual(roomProjectOf({ projectId: 'prj_gone' }), { projectId: 'prj_gone', title: ROOM_PROJECT_COPY.unknown })
  assert.equal(roomProjectOf({}), undefined)
  assert.equal(roomProjectOf({ taskId: 't1', projectId: 'prj_a', projectTitle: '甲' }), undefined, '任务会话的项目在任务头')
})

test('UX-003：转成任务确认写明新任务属于哪个项目', () => {
  assert.match(ROOM_PROJECT_COPY.convertNote('甲'), /新任务属于项目「甲」/u)
})

test('接线：会话头项目会话显示项目行、不显示工作目录行；无项目会话照旧；转成任务确认有项目说明；项目行可跳项目面', () => {
  const pane = readFileSync(new URL('../src/client/views/threads/orkest-room-pane.tsx', import.meta.url), 'utf8')
  assert.match(pane, /solo && \(roomProject === undefined \? <WorkspaceLine view=\{view\?\.workspace\} \/> : <RoomProjectLine model=\{roomProject\} \/>\)/u)
  assert.match(pane, /data-convert-project=\{project\.projectId\}/u)
  const line = readFileSync(new URL('../src/client/views/threads/room-project-line.tsx', import.meta.url), 'utf8')
  assert.match(line, /data-room-project-link=\{projectId\}/u)
  assert.match(line, /projectFocus\.set\(\{ projectId \}\); surfaceState\.set\('projects'\)/u)
  assert.doesNotMatch(line, /setTaskProject|ChipMenu/u, '没有更换入口')
})
