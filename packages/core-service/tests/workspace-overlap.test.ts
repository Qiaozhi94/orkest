/**
 * F012 T012（`FR-007`、`AC-006`；文档检视 F012-DOC-008）—— 回执的重叠判定：多目录之后不能只比 `repo_key`，否则别的项目的执行被算成重叠，
 * 回执质量误报。同一工作树的不同子目录仍算：变更清单本来就含工作区外的改动。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { ExecutionRef, WorkspaceSnapshotRecord } from '@qiaozhi/orkest-core-domain'

import { overlapsOf, qualityOf } from '../src/workspace-overlap.ts'

const AT = (m: number) => `2026-11-05T10:${String(m).padStart(2, '0')}:00.000Z`
const row = (id: string, over: Partial<WorkspaceSnapshotRecord>): WorkspaceSnapshotRecord => ({
  execution_id: id, dispatch_id: `d-${id}`, state: 'ok', window_start: AT(0), after_at: AT(10), ...over,
})
const exec = (id: string): ExecutionRef => ({
  execution_id: id, dispatch_id: `d-${id}`, sequence: 1, executor_id: 'c', runtime_id: 'l', executor_session_id: 's', observed_state: 'completed', cold_start: true, last_observed_at: AT(10),
})
const dirs: Record<string, string> = { 'd-a': '/p/a', 'd-b': '/p/b', 'd-c': '/p/a' }
const dirOf = (r: WorkspaceSnapshotRecord): string => dirs[r.dispatch_id] ?? '/start'
const overlaps = (self: WorkspaceSnapshotRecord, other: WorkspaceSnapshotRecord) => overlapsOf([self, other], [exec(self.execution_id), exec(other.execution_id)], self, AT(0), AT(10), dirOf)

test('同仓库同工作树：算重叠（子目录不同也算）', () => {
  const self = row('a', { repo_key: 'k', worktree_root: '/r', workdir_rel: 'x' })
  assert.deepEqual(overlaps(self, row('b', { repo_key: 'k', worktree_root: '/r', workdir_rel: 'y' })), ['d-b'])
})

test('同仓库不同 worktree：不算重叠', () => {
  assert.deepEqual(overlaps(row('a', { repo_key: 'k', worktree_root: '/r1' }), row('b', { repo_key: 'k', worktree_root: '/r2' })), [])
})

test('不同仓库：不算', () => {
  assert.deepEqual(overlaps(row('a', { repo_key: 'k1', worktree_root: '/r' }), row('b', { repo_key: 'k2', worktree_root: '/r' })), [])
})

test('历史行没有 worktree_root：只比 repo_key，保持现状', () => {
  assert.deepEqual(overlaps(row('a', { repo_key: 'k' }), row('b', { repo_key: 'k', worktree_root: '/r2' })), ['d-b'])
  assert.deepEqual(overlaps(row('a', { repo_key: 'k' }), row('b', { repo_key: 'k' })), ['d-b'])
})

test('都不是 git 仓库：比派工的工作目录，不同项目不算重叠，同目录算', () => {
  assert.deepEqual(overlaps(row('a', {}), row('b', {})), [], '两个不同的非 git 项目（repo_key 都是 undefined）')
  assert.deepEqual(overlaps(row('a', {}), row('c', {})), ['d-c'])
})

test('一个有仓库一个没有：不算', () => {
  assert.deepEqual(overlaps(row('a', { repo_key: 'k', worktree_root: '/r' }), row('b', {})), [])
})

// ---------------------------------------------------------------- F015：回执快照质量（基线 VS-42：failed =「后快照失败」、none =「无快照」）

const qualityRow = (over: Record<string, unknown>) => ({ execution_id: 'e', dispatch_id: 'd', state: 'ok', ...over }) as never

test('优先级：重叠 > 补拍 > 后快照失败 > 无快照 > 正常', () => {
  assert.equal(qualityOf(qualityRow({ state: 'late' }), true), 'overlap')
  assert.equal(qualityOf(qualityRow({ state: 'late' }), false), 'late')
  assert.equal(qualityOf(qualityRow({ state: 'failed', failure: { phase: 'after', code: 'git_failed' } }), false), 'failed')
  assert.equal(qualityOf(qualityRow({ state: 'skipped_not_git' }), false), 'none')
  assert.equal(qualityOf(qualityRow({ state: 'ok' }), false), 'ok')
})

test('前快照失败的行：none（没有快照），不是「后快照失败」', () => {
  assert.equal(qualityOf(qualityRow({ state: 'failed', failure: { phase: 'before', code: 'timeout' } }), false), 'none')
})
