/**
 * F016-CODE-074（design §4 `recordOutcome`、§5 推进机制 1）：执行结果的出边要落推荐，`propose` 却被拒（原作者的执行组合已不可识别 →
 * `unknown_target`）时，不只打日志：推荐记录不在 → Attention 派生 `verify_needs_user`、实例停在执行节点（`outcomeNeedsUser`，
 * 与路由判定 `outcomeLandingOf` 同一出边口径，不另存「落推荐失败」标记）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { BEHAVIOR_COMBO, executionIdOf } from '@qiaozhi/orkest-core-domain'
import type { Dispatch, ExecutionRef } from '@qiaozhi/orkest-core-domain'

import { ProjectionService } from '../src/logic.ts'
import { dispatchHarness } from './support/dispatch-harness.ts'

test('F016-CODE-074：test_error 的返工推荐被拒（原作者组合不可识别）→ 不落推荐，派生 verify_needs_user、实例停在执行节点', async () => {
  const h = await dispatchHarness()
  try {
    const ids = await h.dispatched()
    const { source_message_id: _group, ...real } = h.f.store.get('dispatches', ids.dispatchId)!
    // 结算晚于房间里任何提交（否则「之后已推进」不提醒）；不带消息 id（不成并行组）；执行可用 handoff（F005 口径下才派生提醒）。
    const settledAt = new Date(Date.parse(real.submitted_at ?? real.created_at) + 60_000).toISOString()
    const put = async (id: string, over: Partial<Dispatch>) => {
      await h.f.store.put('dispatches', { ...real, state: 'settled', submitted_at: real.created_at, settled_at: settledAt, origin: 'user', dispatch_id: id, idempotency_key: id, ...over })
      const e: ExecutionRef = {
        execution_id: executionIdOf(id), dispatch_id: id, sequence: 1, executor_id: 'codex', runtime_id: 'local', executor_session_id: `ses-${id}`, observed_state: 'completed',
        cold_start: true, last_observed_at: real.created_at, host_tools_available: ['handoff'],
      }
      await h.f.store.put('executions', e)
    }
    const inV = { behavior_combo_instance_id: 'bci:dsp_v1', behavior_combo_def_version: BEHAVIOR_COMBO.verify.version, track: 'test' as const }
    await put('dsp_v1', { mode: 'implement', behavior_node_id: 'impl', ...inV })
    await put('dsp_v3', { mode: 'execute', behavior_node_id: 'execute', ...inV })
    // 原作者的执行组合已不在目录里（执行器插件卸载）：propose → unknown_target。
    const member = h.f.store.get('participants', real.target_participant_id)!
    await h.f.store.put('participants', { ...member, combo_ref: 'gone/combo' })
    const r = await h.dispatch.capability.recordOutcome({ executionId: executionIdOf('dsp_v3'), outcome: 'test_error', checkRef: 'check:x' })
    assert.ok(!('ok' in r && r.ok === false), JSON.stringify(r))
    assert.deepEqual(h.f.store.list('dispatches').filter(d => d.parent_dispatch_id === 'dsp_v3'), [], '推荐没有落下')
    const projection = new ProjectionService({ store: h.f.store, readSessionEvents: async () => [] })
    const items = projection.attention(h.room.room_id).filter(i => i.ref.id === 'dsp_v3').map(i => i.code)
    assert.deepEqual(items, ['verify_needs_user'])
    const inst = projection.comboInstances(h.room.room_id).find(i => i.id === 'bci:dsp_v1')
    assert.deepEqual([inst?.nextNodeId, inst?.ended], ['execute', false], '停在执行节点，用户可再派一次执行')
    assert.equal(projection.defaultBehavior(h.room.room_id), 'implement', '停着等用户决定，不作默认行为')
  } finally { await h.f.close() }
})
