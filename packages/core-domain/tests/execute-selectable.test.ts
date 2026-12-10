/**
 * F016 T017：「执行」进可新派行为（`canonicalBehaviorOf('execute') === 'execute'`，系统出边落执行推荐时的归属依赖它，T043）；
 * 但不开任何实例（`comboEntryFor` 不映射），也不出现在「讨论」组合按行为放开的出边里——执行只在「验证」组合内使用。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { BEHAVIOR_COMBO, SELECTABLE_BEHAVIORS, canonicalBehaviorOf, comboEntryFor, edgeModesOf, nextEdgesOf, validateSuggestion } from '../src/index.ts'

test('执行可新派、规范行为为自身；不开实例', () => {
  assert.ok((SELECTABLE_BEHAVIORS as readonly string[]).includes('execute'))
  assert.equal(canonicalBehaviorOf('execute'), 'execute')
  assert.equal(comboEntryFor('execute'), undefined)
})

test('讨论组合按行为放开的出边不含执行；讨论实例里成员建议执行被出边拒绝', () => {
  const discuss = BEHAVIOR_COMBO.discuss
  const modes = discuss.edges.flatMap(e => edgeModesOf(discuss, e))
  assert.ok(!modes.includes('execute'), JSON.stringify(modes))
  // 讨论实例里的成员建议「执行」：不在出边上（edge_not_allowed）。
  const r = validateSuggestion({ action: 'next_member', combo_ref: 'claude-code/cli-login/haiku/high', mode: 'execute', reason: 'r', instruction: 'i' }, {
    combos: [{ comboRef: 'claude-code/cli-login/haiku/high', available: true, rateLimits: false }], tiers: new Map(), suggesterComboRef: 'claude-code/cli-login/haiku/high',
    nextEdges: nextEdgesOf(discuss.version, 'discuss'),
  })
  assert.ok(!r.ok && r.reasons.some(x => x.code === 'edge_not_allowed'), JSON.stringify(r))
})
