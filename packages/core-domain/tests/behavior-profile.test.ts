/**
 * F033 T038（`FR-014`, `AC-014`；ADR-0013 决策 2 / 3）：行为档案表是会话策略、必需来源、进采纳判定的单一实现点。
 *
 * - 档案覆盖存储枚举的全部六个值（旧值只用于显示与历史判定），新派工可选的只有讨论 / 实现 / 检视；
 * - `isFreshMode` 与「冷启动的行为」读原语，不再各处写 `verify || research`；
 * - 旧值映射：plan / rework → 实现；research → 出边上的检视或讨论（两者都在时取检视），没有出边时取检视。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  BEHAVIOR_PROFILE, SELECTABLE_BEHAVIORS, WORK_MODES, behaviorProfileIdOf, canonicalBehaviorOf, isFreshMode, isSelectableBehavior, mapLegacyMode,
  primitivesSnapshotOf,
} from '../src/index.ts'

// F016 T004：存储值追加 execute（DR-004）；「执行」进可选行为在 T017（与置灰规则一起），此前可选的仍只有讨论 / 实现 / 检视。
test('档案覆盖全部存储值（F016 追加执行）；新派工可选的是讨论 / 实现 / 检视 / 执行（执行 F016 T017 追加，只在验证组合内可用）', () => {
  assert.deepEqual(Object.keys(BEHAVIOR_PROFILE).sort(), [...WORK_MODES].sort())
  assert.deepEqual([...SELECTABLE_BEHAVIORS], ['discuss', 'implement', 'verify', 'execute'])
  assert.deepEqual(WORK_MODES.filter(isSelectableBehavior), ['discuss', 'implement', 'verify', 'execute'])
  assert.deepEqual(WORK_MODES.map(m => BEHAVIOR_PROFILE[m].label), ['讨论', '规划', '实现', '检视', '返工', '并行调研', '执行'])
})

test('原语：检视使用专职检视策略（reviewer）且必需「对象回答」；讨论续用且不进采纳；返工必需结果 + 检视意见', () => {
  assert.deepEqual(BEHAVIOR_PROFILE.verify.primitives, { session: 'reviewer', requiredRoles: ['result'], adoption: true })
  assert.deepEqual(BEHAVIOR_PROFILE.discuss.primitives, { session: 'continue', requiredRoles: [], adoption: false })
  assert.deepEqual(BEHAVIOR_PROFILE.implement.primitives, { session: 'continue', requiredRoles: [], adoption: true })
  assert.deepEqual(BEHAVIOR_PROFILE.rework.primitives, { session: 'continue', requiredRoles: ['result', 'verdict'], adoption: true })
  assert.equal(BEHAVIOR_PROFILE.research.primitives.session, 'fresh')
})

test('isFreshMode 读会话原语：与档案里 session = fresh 的行为一一对应', () => {
  assert.deepEqual(WORK_MODES.filter(isFreshMode), WORK_MODES.filter(m => BEHAVIOR_PROFILE[m].primitives.session === 'fresh'))
  assert.equal(isFreshMode(undefined), false)
})

test('每个行为都有交付时写进指令段标题的说明；检视写明只读与结论', () => {
  for (const m of WORK_MODES) assert.ok(BEHAVIOR_PROFILE[m].promptNote.length > 0, m)
  assert.match(BEHAVIOR_PROFILE.verify.promptNote, /只读/u)
  assert.match(BEHAVIOR_PROFILE.verify.promptNote, /通过 \/ 不通过/u)
})

test('派工记录的档案 id 与原语快照：由行为确定性推出', () => {
  assert.equal(behaviorProfileIdOf('verify'), 'builtin:verify')
  assert.deepEqual(primitivesSnapshotOf('verify'), { session: 'reviewer', required_roles: ['result'], adoption: true })
  assert.deepEqual(primitivesSnapshotOf('discuss'), { session: 'continue', required_roles: [], adoption: false })
})

test('行为归一：plan / rework → 实现，research 不归任何内置行为组合', () => {
  // F016 T017：execute 进可选行为，归一为自身。
  assert.deepEqual(WORK_MODES.map(canonicalBehaviorOf), ['discuss', 'implement', 'implement', 'verify', 'implement', undefined, 'execute'])
})

test('旧值映射（ADR-0013 决策 3）：plan / rework → 实现；research 按出边判为检视或讨论，并留下原值', () => {
  assert.deepEqual(mapLegacyMode('plan'), { mode: 'implement', mappedFrom: 'plan' })
  assert.deepEqual(mapLegacyMode('rework'), { mode: 'implement', mappedFrom: 'rework' })
  assert.deepEqual(mapLegacyMode('research', ['verify', 'discuss']), { mode: 'verify', mappedFrom: 'research' }, '两者都在出边上取检视')
  assert.deepEqual(mapLegacyMode('research', ['discuss', 'implement']), { mode: 'discuss', mappedFrom: 'research' })
  assert.deepEqual(mapLegacyMode('research'), { mode: 'verify', mappedFrom: 'research' }, '没有出边时取检视（同为冷启动）')
  assert.deepEqual(mapLegacyMode('verify'), { mode: 'verify' }, '新值不映射、不留痕')
  assert.deepEqual(mapLegacyMode(undefined), { mode: undefined })
})

test('F033-CODE-048：行为说明只讲这个行为做什么，不引导成员自己交给下一位（不写「交给 / 移交 / handoff」）', () => {
  for (const [mode, profile] of Object.entries(BEHAVIOR_PROFILE)) {
    assert.doesNotMatch(profile.promptNote, /交给|移交|handoff/u, `${mode}：${profile.promptNote}`)
  }
})
