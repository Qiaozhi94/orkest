/**
 * BUG-20261023001 —— 组合事实里的能力限制原样进协作元信息快照（`collab-meta-source` 的事实装配），没有限制的组合不带该字段。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { writeCollabMetaSnapshot } from '../src/collab-meta-source.ts'
import { CLAUDE, CODEX, DEFAULT_FACTS, dispatchHarness } from './support/dispatch-harness.ts'

test('BUG-20261023001：组合事实带 limits → 快照对应组合项带 limits；其它组合不带', async () => {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  try {
    const combos = DEFAULT_FACTS.map(c => c.comboRef === CLAUDE.comboRef ? { ...c, limits: ['no_user_mcp', 'no_steer'] as const } : c)
    const snap = await writeCollabMetaSnapshot(h.f, { roomId: h.room.room_id }, combos)
    assert.deepEqual(snap.content.combos.find(c => c.combo_ref === CLAUDE.comboRef)?.limits, ['no_user_mcp', 'no_steer'])
    const codex = snap.content.combos.find(c => c.combo_ref === CODEX.comboRef)
    assert.equal(codex !== undefined && Object.hasOwn(codex, 'limits'), false)
  } finally { await h.f.close() }
})
