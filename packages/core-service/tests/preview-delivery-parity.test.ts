/**
 * F016 R2 新增（UI 组核实）——预览与交付同口径：推荐草稿的装配预览（`previewContext` 带 `recommendationId`）与确认后交付装配的
 * 来源一致。「开发」fail 边回到实现的成员推荐：proposed 记录不带实例归属（确认时沿父派工的出边才定），交付时 `failEdgeOf` 按实例
 * 装配检视意见（`verdict`）；预览须按同一口径带上父派工与确认时会定的实例归属，否则草稿里看不到将随派工发出的检视意见。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { ContextRef } from '@qiaozhi/orkest-core-domain'

import type { ContextPreview } from '../src/logic.ts'
import { CODEX, DEFAULT_FACTS, dispatchHarness } from './support/dispatch-harness.ts'
import { answered, reload, reviewed } from './support/mode-harness.ts'

/** 任务材料的来源（role / kind / id）：本次指令与协作元信息的引用 id 在预览里是占位，不比。 */
const MATERIAL = new Set(['goal', 'plan', 'history', 'result', 'verdict', 'command_plan', 'finding_brief'])
const materialOf = (refs: readonly Pick<ContextRef, 'role' | 'kind' | 'id'>[]) => refs.filter(r => MATERIAL.has(r.role)).map(r => `${r.role}:${r.kind}:${r.id}`).sort()
const previewMaterialOf = (p: ContextPreview) => materialOf(p.groups.flatMap(g => g.items))

test('预览与交付同口径：fail 边验证意见（R2 新增）——回到实现的推荐草稿预览带检视意见，与确认后交付的装配来源一致', async () => {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  try {
    const impl = await answered(h, 'm-1', 'implement', '实现完成。', [CODEX.comboRef])
    const v = await reviewed(h, 'm-2', impl.dispatch_id, 'fail')
    await h.dispatch.idle()
    const rec = h.f.store.list('dispatches').find(d => d.parent_dispatch_id === v.dispatch_id && d.state === 'proposed')
    assert.ok(rec !== undefined, '检视不通过之后应有回到实现的推荐')
    assert.equal(rec.target_participant_id, impl.target_participant_id, '前提：回到原作者')
    const preview = await h.dispatch.previewContext({ roomId: h.room.room_id, target: { comboRef: CODEX.comboRef }, mode: 'implement', recommendationId: rec.dispatch_id })
    assert.ok(preview.ok, JSON.stringify(preview))
    assert.ok(previewMaterialOf(preview).includes(`verdict:answer:${v.dispatch_id}`), `预览缺检视意见：${JSON.stringify(previewMaterialOf(preview))}`)
    assert.equal(preview.failure, undefined)
    const confirmed = await h.dispatch.startProposed(rec.dispatch_id, { idempotencyKey: 'c-1' })
    assert.ok(!('ok' in confirmed), JSON.stringify(confirmed))
    await h.elapse()
    const d = reload(h, rec.dispatch_id)
    assert.equal(d.state, 'submitted', d.failure_code)
    assert.deepEqual(previewMaterialOf(preview), materialOf(d.context_refs ?? []), '预览与交付的任务材料来源一致')
  } finally { await h.f.close() }
})
