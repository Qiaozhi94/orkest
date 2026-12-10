/**
 * F009 T023 / FR-007 / AC-007 — 轨迹副栏模型：
 * - 对象：会话视图中选中的派工（缺省取最近一次已交付的）；它最近一次执行的 `executor_session_id` 即 dsh 会话 id；
 * - 轨迹组件缺失（`conversation.view` 里没有 trajectory）→ 说明文字；会话服务未就绪 → 说明文字；
 * - retain 对不在目录的会话同步抛错 → 说明文字，不崩；成功时返回引用，卸载时 release。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createRunRetainer, retainRun, trajectoryAvailable, trajectoryTargetOf, TRAJECTORY_COPY } from '../src/client/views/task/trajectory-model.ts'

const T = (m: number) => `2026-09-26T08:${String(m).padStart(2, '0')}:00.000Z`
const view = {
  dispatches: [
    { dispatch_id: 'D1', state: 'settled', created_at: T(1) },
    { dispatch_id: 'D2', state: 'submitted', created_at: T(3) },
    { dispatch_id: 'R1', state: 'proposed', created_at: T(5) },
  ],
  executions: [
    { execution_id: 'E1', dispatch_id: 'D1', sequence: 1, executor_session_id: 'S1' },
    { execution_id: 'E2a', dispatch_id: 'D2', sequence: 1, executor_session_id: 'S2-old' },
    { execution_id: 'E2b', dispatch_id: 'D2', sequence: 2, executor_session_id: 'S2' },
  ],
} as never

test('缺省对象 = 最近一次已交付的派工（推荐派工未交付，不算）；取其最近一次执行的会话', () => {
  assert.deepEqual(trajectoryTargetOf(view, undefined), { kind: 'ready', dispatchId: 'D2', sessionId: 'S2' })
})

test('指定派工：按它最近一次执行取会话；没有执行 → no_execution；没有任何已交付派工 → none', () => {
  assert.deepEqual(trajectoryTargetOf(view, 'D1'), { kind: 'ready', dispatchId: 'D1', sessionId: 'S1' })
  assert.deepEqual(trajectoryTargetOf(view, 'R1'), { kind: 'no_execution', dispatchId: 'R1' })
  assert.deepEqual(trajectoryTargetOf({ dispatches: [], executions: [] } as never, undefined), { kind: 'none' })
})

test('轨迹组件是否在：conversation.view 里有 id = trajectory 的条目', () => {
  assert.equal(trajectoryAvailable([{ options: { id: 'chat' } }, { options: { id: 'trajectory' } }] as never), true)
  assert.equal(trajectoryAvailable([{ options: { id: 'chat' } }] as never), false)
})

test('retain：会话服务缺席 / 同步抛错 → 说明文字；成功 → 引用（source = orkestRun）', () => {
  assert.deepEqual(retainRun(undefined, 'S1'), { error: TRAJECTORY_COPY.noSessions })
  const throwing = { retain: () => { throw new Error('sessions.retain: unknown session S9') } }
  assert.deepEqual(retainRun(throwing, 'S9'), { error: TRAJECTORY_COPY.unknownSession })
  const seen: unknown[] = []
  const ref = { release() {} }
  const ok = retainRun({ retain: (id: string, opts: unknown) => { seen.push([id, opts]); return ref } }, 'S1')
  assert.equal('ref' in ok ? ok.ref : undefined, ref)
  assert.deepEqual(seen, [['S1', { source: 'orkestRun' }]])
})

test('文案：还没有派工 / 轨迹组件未启用 / 会话不在目录', () => {
  // BUG-20260927005：副栏不再有派工选择器，没有派工时用基线空态文案（index.html data-owned-empty="trace"）。
  assert.equal(TRAJECTORY_COPY.pick, '还没有执行轨迹')
  assert.equal(TRAJECTORY_COPY.noTrajectory, '轨迹视图不可用：dsh 轨迹组件未启用')
  assert.equal(TRAJECTORY_COPY.unknownSession, '这次执行的会话不在 dsh 会话目录中')
})

test('F009-CODE-008：会话目录还没收到该 session 时 retain 同步抛错——订阅目录变化重试，收到后自愈；dispose 释放引用并退订', () => {
  const listeners = new Set<() => void>()
  let known = false
  let released = 0
  const sessions = {
    retain: (id: string) => { if (!known) throw new Error(`sessions.retain: unknown session ${id}`); return { release() { released++ } } },
    list: { subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } } },
  }
  let notified = 0
  const r = createRunRetainer(sessions, 'S1', () => { notified++ })
  assert.deepEqual(r.get(), { error: TRAJECTORY_COPY.unknownSession, waiting: true })
  assert.equal(listeners.size, 1, '失败后订阅会话目录')
  for (const l of listeners) l()
  assert.deepEqual(r.get(), { error: TRAJECTORY_COPY.unknownSession, waiting: true }, '目录变了但仍没有：继续等')
  known = true
  for (const l of listeners) l()
  assert.ok('ref' in (r.get() ?? {}))
  assert.equal(listeners.size, 0, '成功后退订')
  assert.ok(notified >= 1)
  r.dispose()
  assert.equal(released, 1)
})

test('F009-CODE-008：没有目录订阅面时退回一次性说明（不假装会自愈）', () => {
  const r = createRunRetainer({ retain: () => { throw new Error('unknown') } }, 'S1', () => {})
  assert.deepEqual(r.get(), { error: TRAJECTORY_COPY.unknownSession })
  r.dispose()
})

test('F009-CODE-020：宿主没有 conversation.content Factory（alpha.1 及以下）→ 说明文字；有 Factory（F033 T056 起锁定的 alpha.2）→ 嵌入态渲染', async () => {
  const { trajectoryContentOf } = await import('../src/client/views/task/trajectory-model.ts')
  assert.deepEqual(trajectoryContentOf(false), { kind: 'no_factory', text: '当前 dsh 版本不支持在工作面内嵌轨迹（需要 dsh 0.1.6-alpha.2 及以上）' })
  assert.deepEqual(trajectoryContentOf(true), { kind: 'factory', factory: 'conversation.content', props: { variant: 'embedded', phase: 'active', hero: false } })
})

test('F009-CODE-026（附带）：等待态下 dispose（切换派工 / 关副栏）→ 退订会话目录，之后目录变化不再重试 retain', () => {
  const listeners = new Set<() => void>()
  let tries = 0
  const sessions = {
    retain: () => { tries++; throw new Error('sessions.retain: unknown session S1') },
    list: { subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } } },
  }
  const r = createRunRetainer(sessions, 'S1', () => {})
  assert.equal(listeners.size, 1)
  r.dispose()
  assert.equal(listeners.size, 0, 'dispose 退订')
  const before = tries
  for (const l of listeners) l()
  assert.equal(tries, before)
})

test('F037 AC-007：选中交付结果不明（没有执行）的派工 → delivery_unknown 目标，文案不说「还没有交给执行器」', () => {
  const base = view as unknown as { dispatches: readonly object[]; executions: readonly object[] }
  const v = { ...base, dispatches: [...base.dispatches, { dispatch_id: 'U1', state: 'failed', failure_code: 'delivery_unknown', created_at: T(7) }] } as never
  assert.deepEqual(trajectoryTargetOf(v, 'U1'), { kind: 'delivery_unknown', dispatchId: 'U1' })
  assert.deepEqual(trajectoryTargetOf(v, 'R1'), { kind: 'no_execution', dispatchId: 'R1' }, '其它没有执行的派工仍是 no_execution')
  const copy = (TRAJECTORY_COPY as Record<string, string>)['deliveryUnknown']
  assert.equal(copy, '交付结果不明：没有执行记录，无法显示轨迹')
  for (const w of ['未交付', '没有交给执行器', '还没有交给']) assert.ok(!copy!.includes(w), w)
})
