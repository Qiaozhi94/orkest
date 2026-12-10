/**
 * F011 T011（`FR-010`、`AC-010`；design §5「关闭事件与采纳」，DOC-012）——任务关闭是一个决定性事件：
 * 只作用于「无决定性事件」的已结算派工（`closedAt > settled_at` 时判 adopted）；规则 6 的同成员续作取代保持**永久** pending；
 * 主动停止、不进采纳的行为（讨论、执行、无 mode）不受影响；已判定的值不由本函数改写（服务层只重判 pending 的）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { judgeAdoption } from '../src/index.ts'
import type { AdoptionFacts, WorkMode } from '../src/index.ts'

const T = (s: number) => new Date(Date.UTC(2026, 9, 12, 10, 0, s)).toISOString()

function d(id: string, mode: WorkMode | undefined, submitted: number, patch: Partial<AdoptionFacts> = {}): AdoptionFacts {
  return {
    purpose: undefined, dispatch_id: id, room_id: 'rom_1', task_id: 'tsk_1', mode, target_participant_id: 'par_a', source_message_id: `msg_${id}`,
    state: 'settled', stopped: false, submitted_at: T(submitted), settled_at: T(submitted + 1), ...patch,
  }
}

test('无决定性事件的已结算实现：关闭（晚于结算）→ adopted；未关闭仍 pending；关闭早于结算不算', () => {
  const D = d('D', 'implement', 1)
  assert.equal(judgeAdoption(D, [D]), 'pending')
  assert.equal(judgeAdoption(D, [D], undefined, T(10)), 'adopted')
  assert.equal(judgeAdoption(D, [D], undefined, T(1)), 'pending', '关闭不晚于结算')
})

test('D1 → 同成员续作 D2 → 关闭：D1 被续作取代，永久 pending；D2 无后续 → adopted', () => {
  const D1 = d('D1', 'implement', 1)
  const D2 = d('D2', 'implement', 5)
  assert.equal(judgeAdoption(D1, [D1, D2], undefined, T(20)), 'pending')
  assert.equal(judgeAdoption(D2, [D1, D2], undefined, T(20)), 'adopted')
})

test('只有非决定性事件（第 4 / 7 行 continue）时，关闭定值为 adopted', () => {
  const D = d('D', 'implement', 1)
  const verify = d('V', 'verify', 5, { target_participant_id: 'par_v', subject_dispatch_id: 'D' })
  assert.equal(judgeAdoption(D, [D, verify], undefined, T(20)), 'adopted', '实现后只有检视（第 7 行跳过）')
})

test('主动停止、讨论、执行、无 mode：关闭也不判', () => {
  for (const D of [d('S', 'implement', 1, { stopped: true }), d('Q', 'discuss', 1), d('X', 'execute', 1), d('N', undefined, 1)]) {
    assert.equal(judgeAdoption(D, [D], undefined, T(20)), 'pending', D.dispatch_id)
  }
})

test('已有决定性事件的照旧按事件定值（关闭不覆盖 reworked / redirected）', () => {
  const D = d('D', 'implement', 1)
  assert.equal(judgeAdoption(D, [D, d('R', 'rework', 5, { result_dispatch_id: 'D' })], undefined, T(20)), 'reworked')
  assert.equal(judgeAdoption(D, [D, d('E', 'implement', 5, { target_participant_id: 'par_b' })], undefined, T(20)), 'redirected')
})
