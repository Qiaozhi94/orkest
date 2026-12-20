/**
 * F005 T009 / FR-012 / F062 — 推荐派工的目标成员（design §5「目标成员解析」、DQ-011）：与 F003/F062 身份规则同一函数。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { defaultMemberIdOf, numberedMemberIdOf, resolveTarget, reviewerMemberIdOf } from '../src/index.ts'

const ROOM = 'room-1'
const A = 'codex/cli-login/gpt-5-codex/medium'

test('验证 / 并行调研 / 执行以外 → 该组合的默认成员', () => {
  for (const mode of ['discuss', 'plan', 'implement', 'rework'] as const) {
    assert.equal(resolveTarget({ roomId: ROOM, comboRef: A, mode, recommendationDispatchId: 'rec-1' }), defaultMemberIdOf(ROOM, A), mode)
  }
})

test('F062：开发轨验证 → 复用同组合专职检视成员；测试轨验证 / 并行调研 / 执行 → 以推荐派工为来源的编号成员', () => {
  assert.equal(resolveTarget({ roomId: ROOM, comboRef: A, mode: 'verify', recommendationDispatchId: 'rec-1' }), reviewerMemberIdOf(ROOM, A))
  assert.equal(
    resolveTarget({ roomId: ROOM, comboRef: A, mode: 'verify', recommendationDispatchId: 'rec-1' }),
    resolveTarget({ roomId: ROOM, comboRef: A, mode: 'verify', recommendationDispatchId: 'rec-2' }),
    '开发轨多轮验证推荐复用同一专职检视成员',
  )
  assert.equal(resolveTarget({ roomId: ROOM, comboRef: A, mode: 'verify', track: 'test', recommendationDispatchId: 'rec-1' }), numberedMemberIdOf(ROOM, A, 'rec-1'))
  assert.notEqual(
    resolveTarget({ roomId: ROOM, comboRef: A, mode: 'verify', track: 'test', recommendationDispatchId: 'rec-1' }),
    resolveTarget({ roomId: ROOM, comboRef: A, mode: 'verify', track: 'test', recommendationDispatchId: 'rec-2' }),
    '测试轨验证推荐仍各新建编号成员',
  )
  for (const mode of ['research', 'execute'] as const) {
    assert.equal(resolveTarget({ roomId: ROOM, comboRef: A, mode, recommendationDispatchId: 'rec-1' }), numberedMemberIdOf(ROOM, A, 'rec-1'), mode)
  }
})
