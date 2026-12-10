/**
 * F016 T008（`IR-001`, `FR-008`, `AC-008`；design §4 `orkestPolicies`）——`dispatch.policy` 在成员建议与确认两个调用点的判定。
 *
 * - policy 的输入只含两点都存在的事实（调用点、行为、执行组合、由它解析的执行器、任务）；输出只能放行或拒绝（原因进规则码文案）。
 * - policy 抛错 → 按拒绝处理（fail closed，子码 `policy_error`）；`done` 不派工，不调用 policy。
 * - 行为当前不可用（「执行」需要 Evidence）→ `behavior_unavailable`，先于 policy。
 * - 「执行不得是实现方」不由 policy 判：执行冷启动锁定（DOC-001）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { validateConfirm, validateSuggestion } from '../src/index.ts'
import type { DispatchPolicyCheck, SuggestionFacts } from '../src/index.ts'

const A = 'codex/cli-login/gpt-5-codex/medium'
const B = 'claude-code/cli-login/claude-sonnet-4-5/high'
const NOW = 1_790_000_000_000

/** Evidence 那条规则的样子：执行只派给命令证据白名单内的执行器。 */
const evidencePolicy: DispatchPolicyCheck = input => (input.behavior === 'execute' && input.executorId === 'codex'
  ? { ok: false, code: 'executor_no_command_evidence', text: '该执行器的命令结果暂不能取证，不能用于「执行」' }
  : { ok: true })

function facts(overrides: Partial<SuggestionFacts> = {}): SuggestionFacts {
  return {
    combos: [{ comboRef: A, available: true, rateLimits: false }, { comboRef: B, available: true, rateLimits: false }],
    tiers: new Map(), suggesterComboRef: B, policy: evidencePolicy, behaviorAvailable: () => true, ...overrides,
  }
}

test('成员建议：执行派给白名单外执行器 → policy_denied，文案取 policy 给的原因；白名单内放行', () => {
  const denied = validateSuggestion({ action: 'next_member', combo_ref: A, mode: 'execute', reason: 'r', instruction: 'i' }, facts())
  assert.equal(denied.ok, false)
  assert.ok(!denied.ok && denied.reasons.some(r => r.code === 'policy_denied' && /不能用于「执行」/u.test(r.text)))
  assert.equal(validateSuggestion({ action: 'next_member', combo_ref: B, mode: 'execute', reason: 'r', instruction: 'i' }, facts()).ok, true)
})

test('policy 只看事实：收到的输入是调用点、行为、执行组合、执行器、任务', () => {
  const seen: unknown[] = []
  validateSuggestion({ action: 'next_member', combo_ref: B, mode: 'implement', reason: 'r', instruction: 'i' }, facts({ policy: input => { seen.push(input); return { ok: true } }, taskId: 'task' }))
  assert.deepEqual(seen, [{ point: 'suggestion', behavior: 'implement', comboRef: B, executorId: 'claude-code', taskId: 'task' }])
})

test('done 不派工、不调用 policy；policy 抛错按拒绝（policy_error）', () => {
  let called = false
  assert.equal(validateSuggestion({ action: 'done', reason: 'r' }, facts({ policy: () => { called = true; return { ok: true } } })).ok, true)
  assert.equal(called, false)
  const thrown = validateSuggestion({ action: 'next_member', combo_ref: B, mode: 'implement', reason: 'r', instruction: 'i' }, facts({ policy: () => { throw new Error('boom') } }))
  assert.ok(!thrown.ok && thrown.reasons.some(r => r.code === 'policy_denied' && /policy_error/u.test(r.text)))
})

test('行为不可用（Evidence 未装时的「执行」）→ behavior_unavailable，不再问 policy', () => {
  let called = false
  const r = validateSuggestion({ action: 'next_member', combo_ref: B, mode: 'execute', reason: 'r', instruction: 'i' }, facts({ behaviorAvailable: m => m !== 'execute', policy: () => { called = true; return { ok: true } } }))
  assert.ok(!r.ok && r.reasons.some(x => x.code === 'behavior_unavailable'))
  assert.equal(called, false)
})

test('确认：policy 拒绝 → policy_denied；行为不可用 → behavior_unavailable；没有 policy 时照旧放行', () => {
  assert.deepEqual(validateConfirm({ comboRef: A, mode: 'execute' }, facts(), { now: NOW }), { ok: false, rule: 'policy_denied', detail: '该执行器的命令结果暂不能取证，不能用于「执行」' })
  assert.deepEqual(validateConfirm({ comboRef: B, mode: 'execute' }, facts({ behaviorAvailable: () => false }), { now: NOW }), { ok: false, rule: 'behavior_unavailable' })
  const { policy: _p, ...plain } = facts()
  assert.deepEqual(validateConfirm({ comboRef: A, mode: 'execute' }, plain, { now: NOW }), { ok: true })
})
