/**
 * F012 T022（`FR-006`、`AC-005`）—— 时间线常驻事件行「项目主目录改过，这次换了新会话」：只由派工事实派生。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { WORKSPACE_ROTATED_TEXT, workspaceRotationNoteOf } from '../src/client/views/session-note-model.ts'

const dispatches = [
  { dispatch_id: 'old', workspace_path: '/repo/old' },
  { dispatch_id: 'same', workspace_path: '/repo/new' },
  { dispatch_id: 'new', workspace_path: '/repo/new' },
  { dispatch_id: 'later', workspace_path: '/repo/new' },
  { dispatch_id: 'legacy' },
]
const executions = [
  { dispatch_id: 'old', executor_session_id: 's-old' },
  { dispatch_id: 'same', executor_session_id: 's-same' },
  { dispatch_id: 'new', executor_session_id: 's-new' },
  { dispatch_id: 'later', executor_session_id: 's-new' },
  { dispatch_id: 'legacy', executor_session_id: 's-legacy' },
]
const note = (id: string, rotated: string | undefined) => workspaceRotationNoteOf(
  dispatches.find(d => d.dispatch_id === id) as never,
  rotated === undefined ? {} : { rotated_from_session_id: rotated },
  dispatches as never,
  executions,
)

test('被换掉的会话工作在另一个目录：写明原因', () => {
  assert.equal(note('new', 's-old'), WORKSPACE_ROTATED_TEXT)
})

test('同目录换会话（用户主动换、原会话不可用）：没有这一行', () => {
  assert.equal(note('new', 's-same'), undefined)
})

test('没换会话：没有这一行；同一会话的后续派工也不重复', () => {
  assert.equal(note('later', undefined), undefined)
})

test('后续派工之后仍在：判定不看这条是不是该成员最新一条', () => {
  // `later` 已是更新的派工，`new` 这条的事件行仍由它自己的事实得出。
  assert.equal(note('new', 's-old'), WORKSPACE_ROTATED_TEXT)
})

test('历史派工没有目录记录：不回填、不猜', () => {
  assert.equal(note('new', 's-legacy'), undefined)
  assert.equal(note('legacy', 's-old'), undefined)
})

test('被换掉的会话查不到：不猜', () => {
  assert.equal(note('new', 's-unknown'), undefined)
})

test('没有执行记录：没有这一行', () => {
  assert.equal(workspaceRotationNoteOf({ workspace_path: '/repo/new' }, undefined, dispatches as never, executions), undefined)
})
