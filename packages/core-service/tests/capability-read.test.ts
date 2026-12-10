/**
 * F016 T040（`IR-007`, `TR-004`；design §4「Core 读接口」）——能力只读的派工视图（contracts `CapabilityDispatchView`）。
 *
 * 字段从持久记录现算：目标与标签、对象 / 来源派工、冷启动与独立性、检视结果、所带 Finding、行为组合归属与轨道、执行结果、最新执行；
 * 历史派工没有的字段缺省（不回填）；产出引用在 F015 合入前为空。按任务列出时按创建时刻。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { CLAUDE, DEFAULT_FACTS, dispatchHarness } from './support/dispatch-harness.ts'

test('派工视图：基础字段、所带 Finding、归属与轨道、最新执行；按任务列出', async () => {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  const impl = await h.dispatched('m-1', '@claude 实现', [CLAUDE.comboRef])
  const v = h.dispatch.capability.proposeForCapability({ capabilityId: 'evidence', requestId: 'r', roomId: h.room.room_id, comboRef: CLAUDE.comboRef, behavior: 'implement', instruction: 'i', findingBrief: { ids: ['fnd_1'], text: 'fnd_1 x' }, subjectDispatchId: impl.dispatchId })
  const rec = await v
  assert.ok(!('ok' in rec))
  const { ProjectionService } = await import('../src/logic.ts')
  const p = new ProjectionService({ store: h.f.store, readSessionEvents: async () => [] })
  const implView = p.capabilityDispatchView(impl.dispatchId)
  assert.equal(implView?.dispatchId, impl.dispatchId)
  assert.equal(implView?.mode, 'implement')
  assert.equal(implView?.latestExecutionId, impl.executionId)
  assert.deepEqual(implView?.outputRefs, [], '还没有产出')
  await h.f.store.put('outputs', { id: 'out_1', task_id: h.task.task_id, dispatch_id: impl.dispatchId, kind: 'artifact', target_ref: 'artifact:art_a@1', title: 'a.ts', owner_capability: 'artifact', created_at: '2026-10-09T08:00:00.000Z', source_path: 'src/a.ts' })
  assert.deepEqual(p.capabilityDispatchView(impl.dispatchId)?.outputRefs, [{ id: 'out_1', targetRef: 'artifact:art_a@1', title: 'a.ts', sourcePath: 'src/a.ts' }], 'F015 合入后产出引用取 OutputRef')
  const recView = p.capabilityDispatchView(rec.dispatch_id)
  assert.deepEqual([recView?.state, recView?.origin, recView?.findingIds, recView?.parentDispatchId], ['proposed', 'capability_recommended', ['fnd_1'], impl.dispatchId])
  assert.equal(recView?.track, undefined, '历史 / 无轨道的派工不带轨道')
  // 夹具时钟不走：同一时刻创建的按 id 排序，这里只比对成员。
  assert.deepEqual(p.capabilityDispatchesOf(h.task.task_id).map(x => x.dispatchId).sort(), [impl.dispatchId, rec.dispatch_id].sort())
  assert.equal(p.capabilityDispatchView('dsp_nope'), undefined)
})

test('派工迁移通知：进入 submitted 与终态各一条（统一载荷，插件据此写 sent、排命令核对）', async () => {
  const h = await dispatchHarness()
  const seen: { dispatch_id: string; to: string }[] = []
  const off = h.dispatch.capability.onTransition(e => { seen.push({ dispatch_id: e.dispatch_id, to: e.to }) })
  const ids = await h.dispatched('m-1', '@codex 干活')
  await h.emit(ids.sessionId, { kind: 'turn_completed', at: 0, elapsedMs: 0 })
  await h.elapse()
  off()
  assert.deepEqual(seen.filter(e => e.dispatch_id === ids.dispatchId).map(e => e.to), ['submitted', 'settled'])
})
