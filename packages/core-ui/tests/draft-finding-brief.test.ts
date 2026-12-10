/**
 * F016 T044（`UX-008`, `AC-007`）——推荐草稿上的「附 N 条 Finding」与缺省目标提示：实时读投影里 proposed 记录的 `finding_brief`
 * （补附后立刻变化），不进正文；`target_defaulted` 的推荐提示「系统选了缺省组合，请核对」。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { Dispatch, RoomView } from '@qiaozhi/orkest-core-service/types'

import { DRAFT_TARGET_DEFAULTED, draftOf } from '../src/client/draft-model.ts'

const rec = (over: Partial<Dispatch> = {}): Dispatch => ({
  dispatch_id: 'dsp_rec', room_id: 'rom', origin: 'capability_recommended', target_participant_id: 'p', combo_snapshot: { combo_ref: 'claude-code/x/y/z', combo_label: 'Claude' },
  instruction: '按下列 Finding 返工', context_sources: [], adoption: 'pending', state: 'proposed', idempotency_key: 'k', created_at: '2026-10-09T08:00:00.000Z', mode: 'implement',
  ...over,
} as Dispatch)
const view = (d: Dispatch): Pick<RoomView, 'dispatches' | 'participants'> => ({ dispatches: [d], participants: [] })

test('草稿带「附 N 条 Finding」：取投影里的 finding_brief（补附后变化），不进正文', () => {
  assert.equal(draftOf(view(rec()), Date.now())?.findingCount, undefined)
  const d = draftOf(view(rec({ finding_brief: { ids: ['fnd_1', 'fnd_2'], text: 'fnd_1 x\nfnd_2 y' } })), Date.now())
  assert.equal(d?.findingCount, 2)
  assert.equal(d?.body, '按下列 Finding 返工')
})

test('缺省目标的推荐：草稿提示核对', () => {
  assert.equal(draftOf(view(rec({ target_defaulted: true })), Date.now())?.targetHint, DRAFT_TARGET_DEFAULTED)
  assert.equal(draftOf(view(rec()), Date.now())?.targetHint, undefined)
})
