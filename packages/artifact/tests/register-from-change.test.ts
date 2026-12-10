/**
 * F015 T022（FR-006 / US-004 / AC-008）：用户从变更清单「登记为产出」。
 *
 * - 内容只取自该执行的**后快照树**（`orkestWorkspace.readFile`），不读工作区；回执 `source = user_registered`、
 *   `content_origin = snapshot`，质量按变更集的 `late` / 重叠派生后冻结；
 * - path 必须属于该执行的变更清单且不是删除项（Core 的 `readFile` 另按后快照树普通文件把关，拒绝原样返回）；
 *   执行必须属于给定任务；
 * - 与成员声明同一队列、同一幂等键 `<execution_id>:<path>`：重复登记返回同一 revision，成员已声明过的直接返回那条；
 * - 用户登记被拒不写「未登记」记录（那是成员声明的确定性失败台账）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { WorkspaceChangeSet } from '@qiaozhi/orkest-contracts'

import { registerFromChange } from '../src/register-change.ts'
import { onOutputsDeclared } from '../src/revisions.ts'
import { artifactIdOf } from '../src/schema.ts'
import { bytesOf } from './support/fakes.ts'
import type { FakeWorkspace } from './support/fakes.ts'
import { declare, harness } from './support/harness.ts'

const FILE = 'src/a.ts'
const ART = artifactIdOf('tsk_1', FILE)

function changeSet(ws: FakeWorkspace, over: Partial<WorkspaceChangeSet> = {}): void {
  ws.write('exe_1', FILE, 'export const a = 1\n')
  ws.write('exe_1', 'src/linked.ts', 'x')
  ws.afterTrees.get('exe_1')?.delete('src/linked.ts') // 在变更清单里，但后快照树里不是普通文件（Core 的 readFile 拒绝）
  ws.worktree.set(FILE, bytesOf('之后工作区里的改动'))
  // CODE-015：该执行没有成员声明（手工登记的常见情形）——listDeclaredOutputs 里没有它，树 id 只在变更集上。
  ws.changeSets.set('tsk_1', [{
    execution_id: 'exe_1', dispatch_id: 'dsp_1', state: 'ok', late: false, overlaps: [], total: 3, before_tree: 'tree-before', after_tree: 'tree-after',
    files: [
      { path: FILE, status: 'modified', added: 1, deleted: 0 },
      { path: 'src/linked.ts', status: 'added', added: 1, deleted: 0 },
      { path: 'src/gone.ts', status: 'deleted', added: 0, deleted: 3 },
    ],
    ...over,
  }])
}

test('登记为产出：内容取自后快照树（不是工作区），回执标 user_registered，建 OutputRef 与计数；重复登记返回同一条', async () => {
  const h = await harness()
  try {
    changeSet(h.ws)
    const result = await registerFromChange(h.rt, 'exe_1', FILE, { taskId: 'tsk_1', title: '入口模块' })
    assert.equal(result.ok, true)
    assert.equal(result.ok && result.created, true)
    const rev = h.store.revision(ART, 1)
    assert.deepEqual(
      [rev?.source, rev?.content_origin, rev?.snapshot_quality, rev?.execution_id, rev?.dispatch_id, rev?.title, rev?.before_tree, rev?.after_tree, rev?.idempotency_key],
      ['user_registered', 'snapshot', 'ok', 'exe_1', 'dsp_1', '入口模块', 'tree-before', 'tree-after', `exe_1:${FILE}`],
    )
    assert.deepEqual(await h.att.read(rev!.attachment_ref), bytesOf('export const a = 1\n'))
    assert.ok(h.outputs.records.has(`artifact:${ART}@1`))
    assert.equal(h.facets.records.get('task:tsk_1:artifact.count')?.summary, '产出 1')
    const saves = h.att.saves()
    const again = await registerFromChange(h.rt, 'exe_1', FILE, { taskId: 'tsk_1' })
    assert.equal(again.ok && again.created, false)
    assert.deepEqual(again.ok && again.revision, rev)
    assert.equal(h.att.saves(), saves)
  } finally { await h.close() }
})

test('拒绝：不在变更清单 / 删除项 / 后快照树里不是普通文件 → path_not_in_change_set；执行不属于该任务 → execution_not_found；都不留记录', async () => {
  const h = await harness()
  try {
    changeSet(h.ws)
    const reads = (): number => h.ws.count('readFile')
    const notListed = await registerFromChange(h.rt, 'exe_1', 'src/other.ts', { taskId: 'tsk_1' })
    const deleted = await registerFromChange(h.rt, 'exe_1', 'src/gone.ts', { taskId: 'tsk_1' })
    assert.equal(notListed.ok === false && notListed.code, 'path_not_in_change_set')
    assert.equal(deleted.ok === false && deleted.code, 'path_not_in_change_set')
    assert.equal(reads(), 0, '清单外的路径不进 readFile')
    const linked = await registerFromChange(h.rt, 'exe_1', 'src/linked.ts', { taskId: 'tsk_1' })
    assert.equal(linked.ok === false && linked.code, 'path_not_in_change_set')
    const foreign = await registerFromChange(h.rt, 'exe_9', FILE, { taskId: 'tsk_1' })
    const otherTask = await registerFromChange(h.rt, 'exe_1', FILE, { taskId: 'tsk_2' })
    assert.equal(foreign.ok === false && foreign.code, 'execution_not_found')
    assert.equal(otherTask.ok === false && otherTask.code, 'execution_not_found')
    assert.equal(h.store.revisions().length, 0)
    assert.equal(h.store.artifacts().length, 0)
    assert.equal(h.store.unregistered().length, 0)
  } finally { await h.close() }
})

test('质量冻结：变更集为后快照补拍 → late；与其它派工窗口重叠 → overlap', async () => {
  const late = await harness()
  try {
    changeSet(late.ws, { state: 'late', late: true })
    await registerFromChange(late.rt, 'exe_1', FILE, { taskId: 'tsk_1' })
    assert.equal(late.store.revision(ART, 1)?.snapshot_quality, 'late')
  } finally { await late.close() }
  const overlap = await harness()
  try {
    changeSet(overlap.ws, { overlaps: ['dsp_other'] })
    await registerFromChange(overlap.rt, 'exe_1', FILE, { taskId: 'tsk_1' })
    assert.equal(overlap.store.revision(ART, 1)?.snapshot_quality, 'overlap')
  } finally { await overlap.close() }
})

test('成员已声明同一（执行, 路径）：返回那条 member_declared revision，不另建', async () => {
  const h = await harness()
  try {
    await onOutputsDeclared(h.rt, declare(h.ws, { exec: 'exe_2', dispatch: 'dsp_2', files: [{ path: FILE, text: 'member' }] }))
    h.ws.changeSets.set('tsk_1', [{
      execution_id: 'exe_2', dispatch_id: 'dsp_2', state: 'ok', late: false, overlaps: [], total: 1, files: [{ path: FILE, status: 'added', added: 1, deleted: 0 }],
    }])
    const result = await registerFromChange(h.rt, 'exe_2', FILE, { taskId: 'tsk_1' })
    assert.equal(result.ok && result.created, false)
    assert.equal(result.ok && result.revision.source, 'member_declared')
    assert.equal(h.store.revisions().length, 1)
  } finally { await h.close() }
})

test('Core 暂不可用：返回 unavailable，不建记录；恢复后可再登记', async () => {
  const h = await harness()
  try {
    changeSet(h.ws)
    h.ws.readFileRejects = 'unavailable'
    const down = await registerFromChange(h.rt, 'exe_1', FILE, { taskId: 'tsk_1' })
    assert.equal(down.ok === false && down.code, 'unavailable')
    assert.equal(h.store.unregistered().length, 0)
    h.ws.readFileRejects = undefined
    const up = await registerFromChange(h.rt, 'exe_1', FILE, { taskId: 'tsk_1' })
    assert.equal(up.ok, true)
  } finally { await h.close() }
})

test('CODE-002 工作区是仓库子目录：清单路径相对工作区——登记按工作区相对路径定身份 / 幂等键 / OutputRef.source_path，与成员声明同一 Artifact；工作区外（../ 开头或带 outsideWorkspace）的行拒绝 outside_workspace、不进 readFile', async () => {
  const h = await harness()
  try {
    // 工作区 = 仓库的 pkg/ 子目录；Core 给出的清单与读接口都相对工作区，工作区外的改动以 ../ 开头。
    await onOutputsDeclared(h.rt, declare(h.ws, { exec: 'exe_0', dispatch: 'dsp_0', files: [{ path: 'a.md', text: 'v1' }] }))
    h.ws.write('exe_1', 'a.md', 'v2')
    h.ws.write('exe_1', '../other.md', 'outside') // 替身照样给字节：拒绝必须由插件按清单标记做出，而不是靠 Core 读不到
    h.ws.write('exe_1', '../flagless.md', 'outside')
    h.ws.changeSets.set('tsk_1', [{
      execution_id: 'exe_1', dispatch_id: 'dsp_1', state: 'ok', late: false, overlaps: [], total: 3,
      files: [
        { path: 'a.md', status: 'modified', added: 1, deleted: 1 },
        { path: '../other.md', status: 'modified', added: 1, deleted: 0, outsideWorkspace: true },
        { path: '../flagless.md', status: 'added', added: 1, deleted: 0 },
      ],
    }])
    const ok = await registerFromChange(h.rt, 'exe_1', 'a.md', { taskId: 'tsk_1' })
    assert.equal(ok.ok, true)
    const art = artifactIdOf('tsk_1', 'a.md')
    const rev = h.store.revision(art, 2)
    assert.deepEqual([rev?.path, rev?.idempotency_key, rev?.source], ['a.md', 'exe_1:a.md', 'user_registered'])
    assert.equal(h.store.artifacts().length, 1, '与成员声明的 a.md 是同一个 Artifact，不裂成两个')
    assert.equal(h.outputs.records.get(`artifact:${art}@2`)?.source_path, 'a.md')
    const reads = h.ws.count('readFile')
    for (const path of ['../other.md', '../flagless.md']) {
      const out = await registerFromChange(h.rt, 'exe_1', path, { taskId: 'tsk_1' })
      assert.equal(out.ok === false && out.code, 'outside_workspace', `${path} 不能登记为产出`)
      assert.match(out.ok === false ? out.message : '', /工作区外的文件不登记为产出/)
    }
    assert.equal(h.ws.count('readFile'), reads, '工作区外的路径不进 readFile')
    assert.equal(h.store.revisions().length, 2)
    assert.equal(h.store.unregistered().length, 0)
  } finally { await h.close() }
})
