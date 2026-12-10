/**
 * F043 T011（`FR-006`、`IR-001`、`UX-001`、`UX-003`、`AC-007`）—— 工作目录行四态、项目任务没有这一行；同路径换会话的原因由
 * 执行的 `rotation_reason` 写明（草稿目录不会因「路径不同」误报成「项目主目录改过」）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { FAILURE_COPY } from '../src/client/copy.ts'
import { SCRATCH_REBUILT_TEXT, WORKSPACE_ROTATED_TEXT, workspaceRotationNoteOf } from '../src/client/views/session-note-model.ts'
import { WORKSPACE_LINE_COPY, workspaceLineOf } from '../src/client/views/workspace-line-model.ts'

test('四态：草稿（路径可复制）/ 待创建（不给可复制的路径）/ 不可用（原因 + 改配置的提示）/ 全局（路径 + 旧工作说明）', () => {
  assert.deepEqual(workspaceLineOf({ kind: 'scratch', path: '/s/task-1' }), { kind: 'scratch', label: WORKSPACE_LINE_COPY.scratch, path: '/s/task-1' })
  const pending = workspaceLineOf({ kind: 'scratch_pending', path: '/s/task-2' })
  assert.equal(pending?.label, WORKSPACE_LINE_COPY.pending)
  assert.equal(pending?.path, undefined, '还不存在的路径不当成已建的显示')
  const down = workspaceLineOf({ kind: 'scratch_unavailable', reason: '没有可用的草稿根' })
  assert.deepEqual([down?.label, down?.reason, down?.path], [WORKSPACE_LINE_COPY.unavailable, '没有可用的草稿根', undefined])
  assert.match(down?.title ?? '', /scratchRoot/u)
  const global = workspaceLineOf({ kind: 'global', path: '/repo' })
  assert.deepEqual([global?.label, global?.path, global?.title], [WORKSPACE_LINE_COPY.global, '/repo', WORKSPACE_LINE_COPY.globalHint])
})

test('项目任务（视图缺省）没有这一行', () => {
  assert.equal(workspaceLineOf(undefined), undefined)
})

test('同路径换会话：按 rotation_reason 写明草稿目录被重建；不误报「项目主目录改过」（UX-003）', () => {
  const dispatches = [{ dispatch_id: 'a', workspace_path: '/s/task-1' }, { dispatch_id: 'b', workspace_path: '/s/task-1' }]
  const executions = [{ dispatch_id: 'a', executor_session_id: 's-a' }, { dispatch_id: 'b', executor_session_id: 's-b' }]
  const rebuilt = workspaceRotationNoteOf(dispatches[1]!, { rotated_from_session_id: 's-a', rotation_reason: 'scratch_rebuilt' }, dispatches, executions)
  assert.equal(rebuilt, SCRATCH_REBUILT_TEXT)
  const plain = workspaceRotationNoteOf(dispatches[1]!, { rotated_from_session_id: 's-a' }, dispatches, executions)
  assert.equal(plain, undefined, '同路径、没有原因：不出「主目录改过」')
  assert.notEqual(SCRATCH_REBUILT_TEXT, WORKSPACE_ROTATED_TEXT)
})

test('scratch_unavailable 的失败文案写明「没有交给执行器」与去哪里改（UX-002）', () => {
  assert.match(FAILURE_COPY.scratch_unavailable ?? '', /没有交给执行器/u)
  assert.match(FAILURE_COPY.scratch_unavailable ?? '', /scratchRoot/u)
})
