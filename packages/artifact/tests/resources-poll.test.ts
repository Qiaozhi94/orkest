/**
 * F015-CODE-006 —— 资源视图的轮询判定（模型层）。
 *
 * Core 的顺序是：后快照落 `ok` → 交付件结算（`declared_settled_at`）→ 插件异步登记 revision。所以「快照行不再是
 * pending_before / before_ok」不等于「可以停了」：
 * - 变更集还没结算（缺 `declared_settled_at`，未交付的除外）→ 继续轮询；前快照失败 / 无仓库的执行在跑时同样缺它；
 * - 已结算、有未被拒的声明结果，但产出区还看不到对应的 revision 或「未登记」记录 → 继续轮询（结算后一段宽限内）；
 * - Room 里有在跑的派工（`pending_start` / `submitted`）→ 继续轮询，即使它还没有变更集（视图打开时任务还没有派工）；
 * - 都没有 → 空闲：只低频重读派工标签，新派工出现时转回轮询。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { DeclaredResult, WorkspaceChangeSet } from '@qiaozhi/orkest-contracts'

import { pollPlanOf, SETTLE_GRACE_MS } from '../src/client/poll-model.ts'
import type { ArtifactListView, RevisionView } from '../src/types.ts'

const NOW = new Date('2026-10-09T12:00:00.000Z')
const ago = (ms: number): string => new Date(NOW.getTime() - ms).toISOString()

function set(over: Partial<WorkspaceChangeSet> = {}): WorkspaceChangeSet {
  return { execution_id: 'exe_1', dispatch_id: 'dsp_1', state: 'ok', late: false, overlaps: [], files: [], total: 0, ...over }
}

const declared: DeclaredResult = { path: 'docs/plan.md', origin: 'snapshot', blob: 'b'.repeat(40), quality: 'ok' }

function revision(executionId: string, path: string): RevisionView {
  return {
    artifactId: 'art_00000000000000000001', rev: 1, ref: 'artifact:art_00000000000000000001@1', outputRefId: 'out_1', title: 'plan.md', path,
    createdAt: NOW.toISOString(), source: 'member_declared', contentOrigin: 'snapshot', snapshotQuality: 'ok', sha256: 'a'.repeat(64), bytes: 1,
    executionId, dispatchId: 'dsp_1',
  }
}

const EMPTY: ArtifactListView = { artifacts: [], unregistered: [] }
const withRevision = (executionId: string, path: string): ArtifactListView => ({
  artifacts: [{ id: 'art_00000000000000000001', title: 'plan.md', path, state: 'active', currentRevision: 1, revisions: [revision(executionId, path)] }],
  unregistered: [],
})

const plan = (sets: readonly WorkspaceChangeSet[], outputs: ArtifactListView = EMPTY, dispatches?: readonly { dispatch_id: string; state?: string }[]) =>
  pollPlanOf({ changes: { status: 'ready', value: sets }, outputs: { status: 'ready', value: outputs }, now: NOW, ...(dispatches === undefined ? {} : { dispatches }) })

test('快照窗口未闭合（pending_before / before_ok）→ 轮询', () => {
  assert.equal(plan([set({ state: 'pending_before' })]), 'active')
  assert.equal(plan([set({ state: 'before_ok' })]), 'active')
})

test('后快照已落 ok / late，但交付件还没结算（缺 declared_settled_at）→ 继续轮询；结算且无声明 → 空闲', () => {
  assert.equal(plan([set({ state: 'ok' })]), 'active')
  assert.equal(plan([set({ state: 'late', late: true })]), 'active')
  assert.equal(plan([set({ state: 'ok', declared_settled_at: ago(1000) })]), 'idle')
})

test('前快照失败 / 无仓库的执行：在跑时（未结算）轮询；结算后停', () => {
  assert.equal(plan([set({ state: 'failed', failure: { phase: 'before', code: 'timeout' } })]), 'active')
  assert.equal(plan([set({ state: 'skipped_not_git', skip_reason: 'no_repo' })]), 'active')
  assert.equal(plan([set({ state: 'failed', failure: { phase: 'before', code: 'timeout' }, declared_settled_at: ago(1000) })]), 'idle')
  assert.equal(plan([set({ state: 'skipped_not_git', skip_reason: 'no_repo', declared_settled_at: ago(1000) })]), 'idle')
})

test('未交付的执行不会结算：不因它轮询', () => {
  assert.equal(plan([set({ state: 'not_delivered', failure: { phase: 'before', code: 'start_rejected' } })]), 'idle')
})

test('已结算、有未被拒的声明结果：产出区还没出现对应 revision / 未登记记录 → 轮询；出现后停；被拒的结果不等', () => {
  const settled = set({ declared_settled_at: ago(1000), declared_results: [declared] })
  assert.equal(plan([settled]), 'active')
  assert.equal(plan([settled], withRevision('exe_1', 'docs/plan.md')), 'idle')
  assert.equal(plan([settled], withRevision('exe_other', 'docs/plan.md')), 'active', '别的执行的同路径 revision 不算')
  assert.equal(plan([settled], {
    artifacts: [], unregistered: [{ path: 'docs/plan.md', reason: 'not_readable', executionId: 'exe_1', dispatchId: 'dsp_1', createdAt: NOW.toISOString() }],
  }), 'idle')
  const rejected = set({ declared_settled_at: ago(1000), declared_results: [{ path: 'x.md', rejected: 'not_found' }] })
  assert.equal(plan([rejected]), 'idle')
})

test('等产出有宽限上限：结算早于宽限仍看不到（插件暂时登记不了，等下次启动对账）→ 不再为它轮询', () => {
  assert.equal(plan([set({ declared_settled_at: ago(SETTLE_GRACE_MS + 1000), declared_results: [declared] })]), 'idle')
})

test('Room 里有在跑的派工（还没有变更集，或快照行已失败）→ 轮询；派工都已结束 → 空闲', () => {
  assert.equal(plan([], EMPTY, [{ dispatch_id: 'dsp_new', state: 'submitted' }]), 'active', '视图打开时没有派工，新派工出现后要开始轮询')
  assert.equal(plan([], EMPTY, [{ dispatch_id: 'dsp_new', state: 'pending_start' }]), 'active')
  assert.equal(plan([], EMPTY, [{ dispatch_id: 'dsp_old', state: 'settled' }, { dispatch_id: 'dsp_p', state: 'proposed' }]), 'idle')
  assert.equal(plan([]), 'idle')
})

test('产出还没读到（读取中 / 出错）时不按产出判定；变更集没读到时只看派工', () => {
  const settled = set({ declared_settled_at: ago(1000), declared_results: [declared] })
  assert.equal(pollPlanOf({ changes: { status: 'ready', value: [settled] }, outputs: { status: 'loading' }, now: NOW }), 'idle')
  assert.equal(pollPlanOf({ changes: { status: 'loading' }, outputs: { status: 'ready', value: EMPTY }, now: NOW }), 'idle')
  assert.equal(pollPlanOf({ changes: { status: 'error', message: 'x' }, outputs: { status: 'ready', value: EMPTY }, now: NOW, dispatches: [{ dispatch_id: 'd', state: 'submitted' }] }), 'active')
})

test('F015-CODE-023：结算「待重试」（Core 已写结果、含 store_unavailable、故意不定案）→ 不为它轮询；结果还没写的未结算照常轮询', () => {
  const pending: DeclaredResult = { path: 'dist/x.bin', rejected: 'store_unavailable' }
  assert.equal(plan([set({ state: 'ok', declared_results: [pending] })]), 'idle', '等的是下次启动对账，轮询看不到变化')
  assert.equal(plan([set({ state: 'ok', declared_results: [declared, pending] })]), 'idle')
  assert.equal(plan([set({ state: 'ok', declared_results: [declared] })]), 'active', '没有 store_unavailable 的未结算：仍在结算途中')
})
