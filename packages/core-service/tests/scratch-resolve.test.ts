/**
 * F043 T005 / T010（`FR-001`、`FR-009`、`IR-001`、`AC-001`、`AC-002`、`AC-007`、`AC-012`）—— 作用域工作目录的只读解析。
 *
 * 五态：项目 → 已记录草稿 → 旧工作（全局）→ 待创建 → 不可用；项目优先于留在任务上的草稿记录（F043-DOC-011）；
 * 旧工作只看越过 `pending_start` 的派工（正在交付的不算，F043-DOC-001）。视图四态；规则面板入口与交付同口径。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { pastPendingStart } from '@qiaozhi/orkest-core-domain'
import type { Dispatch } from '@qiaozhi/orkest-core-domain'

import { workspaceOfTask } from '../src/dispatch-workspace.ts'
import { expectedPathOf, resolveScopeWorkspace, workspaceViewOf } from '../src/scratch-workspace.ts'
import { dispatchHarness } from './support/dispatch-harness.ts'
import { fakeScratch } from './support/fake-scratch.ts'

type H = Awaited<ReturnType<typeof dispatchHarness>>
const depsOf = (h: H, root: string | null = '/scratch') => ({ store: h.f.store, scratch: fakeScratch(root), fallbackWorkspace: '/repo' })
/** 造一条该任务 Room 上的派工（只为判定用，不经交付）。 */
const putDispatch = async (h: H, id: string, fields: Partial<Dispatch>): Promise<void> => {
  const template = { dispatch_id: id, room_id: h.room.room_id, origin: 'user', target_participant_id: 'p', combo_snapshot: {}, instruction: 'x', context_sources: [], adoption: 'pending', state: 'pending_start', idempotency_key: id, created_at: h.f.now() } as const
  await h.f.store.put('dispatches', { ...template, ...fields } as Dispatch)
}

test('pastPendingStart：已交付或交付结果不明才算；pending_start / 交付前失败都不算', () => {
  assert.equal(pastPendingStart({ state: 'pending_start' }), false)
  assert.equal(pastPendingStart({ state: 'submitted', submitted_at: 't' }), true)
  assert.equal(pastPendingStart({ state: 'failed', failure_code: 'delivery_unknown' }), true)
  assert.equal(pastPendingStart({ state: 'failed', failure_code: 'start_interrupted' }), false)
})

test('新任务：待创建（根/task-<id>）；没有可用的根即不可用（scratch_unavailable）', async () => {
  const h = await dispatchHarness()
  try {
    assert.deepEqual(resolveScopeWorkspace(depsOf(h), h.room), { kind: 'scratch_pending', path: `/scratch/task-${h.task.task_id}`, scope: { kind: 'task', id: h.task.task_id } })
    const w = resolveScopeWorkspace(depsOf(h, null), h.room)
    assert.equal(w.kind === 'unavailable' ? w.code : w.kind, 'scratch_unavailable')
  } finally { await h.f.close() }
})

test('正在交付的 pending_start 派工不让新任务变成旧工作（F043-DOC-001）', async () => {
  const h = await dispatchHarness()
  try {
    await putDispatch(h, 'd-pending', { state: 'pending_start' })
    assert.equal(resolveScopeWorkspace(depsOf(h), h.room).kind, 'scratch_pending')
  } finally { await h.f.close() }
})

test('旧工作：有越过 pending_start 的派工、没有草稿记录 → 全局目录；有记录则用记录', async () => {
  const h = await dispatchHarness()
  try {
    await putDispatch(h, 'd-old', { state: 'settled', submitted_at: h.f.now() })
    assert.deepEqual(resolveScopeWorkspace(depsOf(h), h.room), { kind: 'legacy', path: '/repo' })
    assert.equal(expectedPathOf(depsOf(h), h.room), undefined, '旧工作不比较')
    await h.f.store.put('tasks', { ...h.f.store.get('tasks', h.task.task_id)!, scratch_path: '/s/x' })
    assert.deepEqual(resolveScopeWorkspace(depsOf(h), h.room), { kind: 'scratch', path: '/s/x', scope: { kind: 'task', id: h.task.task_id } })
    assert.equal(expectedPathOf(depsOf(h), h.room), '/s/x')
  } finally { await h.f.close() }
})

test('项目优先：任务上留着草稿记录也按项目判（交付前段失败后改挂项目，F043-DOC-011）；项目记录读不到 → workspace_unavailable', async () => {
  const h = await dispatchHarness()
  try {
    await h.f.store.put('tasks', { ...h.f.store.get('tasks', h.task.task_id)!, scratch_path: '/s/x', project_id: 'prj_gone' })
    const w = resolveScopeWorkspace(depsOf(h), h.room)
    assert.equal(w.kind === 'unavailable' ? w.code : w.kind, 'workspace_unavailable')
    assert.equal(workspaceViewOf(depsOf(h), { kind: 'task', id: h.task.task_id }), undefined, '项目任务不给工作目录视图')
  } finally { await h.f.close() }
})

test('视图四态：草稿 / 待创建 / 不可用（带原因）/ 全局', async () => {
  const h = await dispatchHarness()
  try {
    const scope = { kind: 'task', id: h.task.task_id } as const
    assert.deepEqual(workspaceViewOf(depsOf(h), scope), { kind: 'scratch_pending', path: `/scratch/task-${h.task.task_id}` })
    assert.equal(workspaceViewOf(depsOf(h, null), scope)?.kind, 'scratch_unavailable')
    assert.ok(workspaceViewOf(depsOf(h, null), scope)?.reason)
    await putDispatch(h, 'd-old', { state: 'settled', submitted_at: h.f.now() })
    assert.deepEqual(workspaceViewOf(depsOf(h), scope), { kind: 'global', path: '/repo' })
    await h.f.store.put('tasks', { ...h.f.store.get('tasks', h.task.task_id)!, scratch_path: '/s/x' })
    assert.deepEqual(workspaceViewOf(depsOf(h), scope), { kind: 'scratch', path: '/s/x' })
  } finally { await h.f.close() }
})

test('规则面板入口 workspaceOfTask（FR-009）：不传任务 → 全局；待创建 → undefined（列表为空）；旧工作 → 全局；草稿 → 记录', async () => {
  const h = await dispatchHarness()
  try {
    const deps = { store: h.f.store, fallbackWorkspace: '/repo' }
    assert.equal(workspaceOfTask(deps, undefined), '/repo')
    assert.equal(workspaceOfTask(deps, h.task.task_id), undefined)
    await putDispatch(h, 'd-old', { state: 'settled', submitted_at: h.f.now() })
    assert.equal(workspaceOfTask(deps, h.task.task_id), '/repo')
    await h.f.store.put('tasks', { ...h.f.store.get('tasks', h.task.task_id)!, scratch_path: '/s/x' })
    assert.equal(workspaceOfTask(deps, h.task.task_id), '/s/x')
  } finally { await h.f.close() }
})

test('视图：待创建的作用域最近一次派工以 scratch_unavailable 结算 → 显示不可用与原因（草稿根在仓库内 / 建不出，F043-CODE-008）；之后有派工成功即恢复', async () => {
  const h = await dispatchHarness()
  try {
    const scope = { kind: 'task', id: h.task.task_id } as const
    await putDispatch(h, 'd-failed', { state: 'failed', failure_code: 'scratch_unavailable', failure_detail: '草稿目录位于 git 仓库 /repo 内：/repo/s/task-x' })
    const view = workspaceViewOf(depsOf(h), scope)
    assert.equal(view?.kind, 'scratch_unavailable')
    assert.match(view?.reason ?? '', /最近一次派工：草稿目录位于 git 仓库/u)
    await putDispatch(h, 'd-later', { state: 'pending_start', created_at: '9999-01-01T00:00:00.000Z' })
    assert.equal(workspaceViewOf(depsOf(h), scope)?.kind, 'scratch_pending', '最近一次不是失败即回到待创建')
  } finally { await h.f.close() }
})
