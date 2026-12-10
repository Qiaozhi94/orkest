/**
 * F016 T011（`FR-004`, `IR-004`, `AC-004`；spec §8 Q-002 与落实细则 DOC-011；design §5「采纳判定接入」）。
 *
 * 「验收通过」覆盖的派工判 `adopted`，**先于**按事件推断的规则（覆盖它）；覆盖集合由调用方给出（全部 accepted 上报的并集，粘滞）。
 * 不进采纳判定的行为（讨论、执行）不受覆盖；未结算的派工不判定；不在覆盖集合里的照旧按事件规则。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { judgeAdoption } from '../src/index.ts'
import type { AdoptionFacts, WorkMode } from '../src/index.ts'

const T = (s: number) => new Date(Date.UTC(2026, 9, 9, 10, 0, s)).toISOString()
const d = (id: string, mode: WorkMode, submitted: number, patch: Partial<AdoptionFacts> = {}): AdoptionFacts => ({
  purpose: undefined, dispatch_id: id, room_id: 'rom_1', task_id: 'tsk_1', mode, target_participant_id: 'par_a', source_message_id: `msg_${id}`,
  state: 'settled', stopped: false, submitted_at: T(submitted), settled_at: T(submitted + 1), ...patch,
})

test('验收通过覆盖：本会被事件判为 reworked 的实现，在覆盖集合里 → adopted', () => {
  const D = d('D', 'implement', 1)
  const E = d('E', 'rework', 5, { result_dispatch_id: 'D' })
  assert.equal(judgeAdoption(D, [D, E]), 'reworked', '没有覆盖时照旧')
  assert.equal(judgeAdoption(D, [D, E], new Set(['D'])), 'adopted')
})

test('覆盖只对进采纳判定且已结算的派工生效；不在集合里照旧按事件', () => {
  assert.equal(judgeAdoption(d('X', 'discuss', 1), [], new Set(['X'])), 'pending', '讨论不进采纳')
  assert.equal(judgeAdoption(d('Y', 'execute', 1), [], new Set(['Y'])), 'pending', '执行不进采纳')
  assert.equal(judgeAdoption(d('Z', 'implement', 1, { state: 'submitted', settled_at: undefined }), [], new Set(['Z'])), 'pending', '未结算不判定')
  const D = d('D', 'implement', 1)
  assert.equal(judgeAdoption(D, [D], new Set(['other'])), 'pending')
})
