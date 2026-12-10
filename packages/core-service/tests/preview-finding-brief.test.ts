/**
 * F016 R2 新增（UI 组发现；#35，design §4「确认时的 `finding_brief`」）：推荐草稿的装配预览与交付装配同口径——推荐记录上有
 * `finding_brief` 时，预览带「随派工的 Finding」一组（装配引用 `{ kind: 'finding_brief', role: 'finding_brief' }`，id 与交付一致 = 推荐派工 id），
 * 固定角色、范围里去不掉（与 F016-CODE-018 一致）；以预览那一刻记录上的 brief 为准（补附晚于草稿也看得到）；不关联推荐 / 推荐不带 brief → 没有这一组。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { ContextPreview } from '../src/logic.ts'
import { CLAUDE, DEFAULT_FACTS, dispatchHarness } from './support/dispatch-harness.ts'
import { answered } from './support/mode-harness.ts'

const brief = { ids: ['fnd_1', 'fnd_2'], text: 'fnd_1 [阻断] src/a.ts:3-5 并发下计数丢失\nfnd_2 [建议] 缺少回归测试' }
const groupOf = (p: ContextPreview) => p.groups.find(g => g.role === 'finding_brief')

test('预览带 finding_brief（R2 新增）：推荐草稿的预览出现「随派工的 Finding」组，id 与交付一致、去不掉；补附晚于草稿也看得到；F016-CODE-083 移除只读条（dropFindingBrief）后不带', async () => {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  try {
    const impl = await answered(h, 'm-1', 'implement', '实现完成。', [CLAUDE.comboRef])
    const rec = await h.dispatch.capability.proposeForCapability({
      capabilityId: 'evidence', requestId: 'r1', roomId: h.room.room_id, comboRef: CLAUDE.comboRef, behavior: 'implement', instruction: '按下列 Finding 返工',
      subjectDispatchId: impl.dispatch_id,
    })
    assert.ok(!('ok' in rec), JSON.stringify(rec))
    const preview = async (over: { recommendationId?: string; removed?: readonly { kind: string; id: string }[]; dropFindingBrief?: boolean } = {}) => {
      const r = await h.dispatch.previewContext({
        roomId: h.room.room_id, target: { comboRef: CLAUDE.comboRef }, mode: 'implement',
        ...(over.recommendationId === undefined ? {} : { recommendationId: over.recommendationId }),
        ...(over.dropFindingBrief === undefined ? {} : { dropFindingBrief: over.dropFindingBrief }),
        ...(over.removed === undefined ? {} : { override: { removed: over.removed as never } }),
      })
      assert.ok(r.ok, JSON.stringify(r))
      return r
    }
    assert.equal(groupOf(await preview({ recommendationId: rec.dispatch_id })), undefined, '推荐还没有 brief：没有这一组')
    await h.dispatch.capability.amendProposed({ taskId: h.task.task_id, dispatchId: rec.dispatch_id, findingBrief: brief })
    const linked = await preview({ recommendationId: rec.dispatch_id })
    const group = groupOf(linked)
    assert.ok(group !== undefined, JSON.stringify(linked.groups.map(g => g.role)))
    assert.equal(group.title, '随派工的 Finding')
    assert.deepEqual(group.items.map(i => [i.kind, i.id]), [['finding_brief', rec.dispatch_id]], '与交付装配同一引用')
    assert.match(group.items[0]!.label, /2 条 Finding/u)
    const removed = await preview({ recommendationId: rec.dispatch_id, removed: [{ kind: 'finding_brief', id: rec.dispatch_id }] })
    assert.deepEqual(groupOf(removed)?.items.map(i => i.id), [rec.dispatch_id], '固定角色：范围里去不掉')
    // F016-CODE-083：草稿上移除了只读条（发送带 dropFindingBrief）→ 预览与确认同口径，不再有这一组。
    assert.equal(groupOf(await preview({ recommendationId: rec.dispatch_id, dropFindingBrief: true })), undefined, '移除只读条后预览不含该组')
    assert.ok(groupOf(await preview({ recommendationId: rec.dispatch_id, dropFindingBrief: false })) !== undefined, '未移除照带')
    assert.equal(groupOf(await preview()), undefined, '不关联推荐：没有这一组')
  } finally { await h.f.close() }
})
