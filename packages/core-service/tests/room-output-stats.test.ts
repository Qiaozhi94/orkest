/**
 * BUG-20261215007：Room 产出文件的工作区变更行数投影（`outputStatsOfOutputs`）。
 * 验证正常文本增删改、二进制文件、无快照/无 source_path/snapshotIncomplete 时不伪造 0、以及按 dispatch_id 回退匹配。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { OutputRef, WorkspaceChangedFile } from '@qiaozhi/orkest-contracts'

import { outputStatsOfOutputs } from '../src/room-outputs.ts'

const out = (over: Partial<OutputRef> & Pick<OutputRef, 'id' | 'title'>): OutputRef => ({
  task_id: 'tsk_1',
  dispatch_id: 'dsp_1',
  execution_id: 'exe_1',
  kind: 'artifact',
  target_ref: `artifact:${over.id}@1`,
  owner_capability: 'artifact',
  created_at: '2026-12-23T00:00:00.000Z',
  ...over,
})

test('按 source_path 关联单次执行的增删行数与二进制标记，并按 execution_id 去重读取', async () => {
  const calls: string[] = []
  const store = { list: () => [] } as never
  const workspace = {
    async changedFilesOfExecution(executionId: string): Promise<readonly WorkspaceChangedFile[] | undefined> {
      calls.push(executionId)
      if (executionId !== 'exe_1') return undefined
      return [
        { path: 'docs/plan.md', status: 'added', added: 42, deleted: 0 },
        { path: 'src/app.ts', status: 'modified', added: 18, deleted: 7 },
        { path: 'assets/logo.png', status: 'added', added: 0, deleted: 0, binary: true },
      ]
    },
  }
  const outputs: readonly OutputRef[] = [
    out({ id: 'o1', title: 'plan.md', source_path: 'docs/plan.md' }),
    out({ id: 'o2', title: 'app.ts', source_path: './src/app.ts' }),
    out({ id: 'o3', title: 'logo.png', source_path: 'assets/logo.png' }),
    out({ id: 'o4', title: '未改动.md', source_path: 'docs/other.md' }),
    out({ id: 'o5', title: '无路径说明' }),
  ]

  const stats = await outputStatsOfOutputs(store, workspace, outputs)
  assert.deepEqual(calls, ['exe_1'], '同一执行只查一次变更清单')
  assert.deepEqual(stats, {
    o1: { status: 'added', added: 42, deleted: 0 },
    o2: { status: 'modified', added: 18, deleted: 7 },
    o3: { status: 'added', added: 0, deleted: 0, binary: true },
  })
})

test('无快照差异或 snapshotIncomplete 时省略条目，绝不伪造 0', async () => {
  const store = { list: () => [] } as never
  const workspace = {
    async changedFilesOfExecution(): Promise<readonly WorkspaceChangedFile[] | undefined> {
      return [
        { path: 'docs/gc.md', status: 'modified', added: 0, deleted: 0, snapshotIncomplete: true } as WorkspaceChangedFile,
      ]
    },
  }
  const outputs: readonly OutputRef[] = [
    out({ id: 'o1', title: 'gc.md', source_path: 'docs/gc.md' }),
  ]
  const stats = await outputStatsOfOutputs(store, workspace, outputs)
  assert.equal(stats, undefined)
})

test('旧 OutputRef 缺少 execution_id 时，可按 dispatch_id 回退定位快照行', async () => {
  const store = {
    list: () => [
      { execution_id: 'exe_old', dispatch_id: 'dsp_2', window_start: '2026-12-23T00:00:00.000Z' },
      { execution_id: 'exe_new', dispatch_id: 'dsp_2', window_start: '2026-12-23T00:05:00.000Z' },
    ],
  } as never
  const workspace = {
    async changedFilesOfExecution(executionId: string): Promise<readonly WorkspaceChangedFile[] | undefined> {
      if (executionId === 'exe_new') return [{ path: 'README.md', status: 'modified', added: 5, deleted: 2 }]
      return undefined
    },
  }
  const legacy: OutputRef = {
    id: 'o_legacy', task_id: 'tsk_1', dispatch_id: 'dsp_2', kind: 'artifact',
    target_ref: 'artifact:art_1@1', title: 'README.md', source_path: 'README.md',
    owner_capability: 'artifact', created_at: '2026-12-23T00:06:00.000Z',
  }
  const stats = await outputStatsOfOutputs(store, workspace, [legacy])
  assert.deepEqual(stats, { o_legacy: { status: 'modified', added: 5, deleted: 2 } })
})
