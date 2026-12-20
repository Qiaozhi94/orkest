/**
 * F016 T004（`DR-004`, `FR-009`, `FR-010`；design §3「词表追加」「行为组合定义的扩展」）。
 *
 * 词表只追加、不改名、不重排：旧值是存储枚举的一部分，前缀必须逐项不变（静默失效清单 #2——旧记录过不了新 schema
 * 就会被 backup-and-skip）。新增的行为、来源、具名结果、失败码与提醒码只在末尾追加。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { COMMAND_EVIDENCE_EXECUTORS, CONTEXT_REF_KINDS, CONTEXT_ROLES, WORK_MODES } from '@qiaozhi/orkest-contracts'

import {
  ATTENTION_CODES, BEHAVIOR_COMBO, BEHAVIOR_PROFILE, CORE_FAILURE_CODES, DISPATCH_FAILURE_CODES, EDGE_OUTCOMES, edgeModesOf, isFreshMode,
} from '../src/index.ts'
import type { BehaviorComboDef, ComboEdge } from '../src/index.ts'

/** F016 之前的取值（逐项、按序）。 */
const BEFORE = {
  workModes: ['discuss', 'plan', 'implement', 'verify', 'rework', 'research'],
  refKinds: ['task', 'message', 'answer', 'collab_meta', 'instruction', 'file'],
  roles: ['goal', 'plan', 'history', 'result', 'verdict', 'instruction', 'collab_meta'],
  outcomes: ['done', 'pass', 'fail', 'handoff'],
  coreFailures: ['start_interrupted', 'interrupted', 'unreachable', 'missing_source', 'unreadable_source', 'verify_session_reuse', 'delivery_unknown'],
  attention: [
    'waiting_approval', 'unknown', 'failed',
    'schedule_due', 'recommendation_pending', 'suggestions_conflict', 'coordinator_failed',
    'member_done_no_suggestion', 'member_done_nothing_next', 'coordinator_nothing_next', 'schedule_postponed',
    'member_done_discussion', 'verify_no_verdict',
    // F008 UX-003（先于 F016 合入 main）。
    'waiting_input',
  ],
} as const

function assertAppended(actual: readonly string[], before: readonly string[], added: readonly string[], label: string): void {
  assert.deepEqual(actual.slice(0, before.length), [...before], `${label}：旧值前缀不得改动`)
  assert.deepEqual(actual.slice(before.length), [...added], `${label}：只在末尾追加`)
}

test('T004：行为、装配来源与角色、具名结果只追加', () => {
  assertAppended(WORK_MODES, BEFORE.workModes, ['execute'], 'WORK_MODES')
  // F012 其后再追加 reference_repos（项目参考仓）。
  assertAppended(CONTEXT_REF_KINDS, BEFORE.refKinds, ['command_plan', 'finding_brief', 'reference_repos'], 'CONTEXT_REF_KINDS')
  // F014 其后再追加 session_summary（带摘要换会话的固定角色）。
  assertAppended(CONTEXT_ROLES, BEFORE.roles, ['command_plan', 'finding_brief', 'session_summary', 'reference_repos'], 'CONTEXT_ROLES')
  assertAppended(EDGE_OUTCOMES, BEFORE.outcomes, ['impl_error', 'test_error', 'env_error', 'design_defect', 'evidence_incomplete'], 'EDGE_OUTCOMES')
})

test('T004：Core 失败码与派工失败码追加 track_violation / policy_denied（F011 其后再追加 scope_closing，F012 再追加 workspace_unavailable，F014 再追加 session_unavailable，F043 再追加 scratch_unavailable，F052 再追加 tier_unsupported），提醒码追加两种', () => {
  assertAppended(CORE_FAILURE_CODES, BEFORE.coreFailures, ['track_violation', 'policy_denied', 'scope_closing', 'session_unavailable', 'workspace_unavailable', 'scratch_unavailable', 'tier_unsupported'], 'CORE_FAILURE_CODES')
  assert.deepEqual(DISPATCH_FAILURE_CODES.slice(-7), ['track_violation', 'policy_denied', 'scope_closing', 'session_unavailable', 'workspace_unavailable', 'scratch_unavailable', 'tier_unsupported'], 'DISPATCH_FAILURE_CODES 末尾追加')
  assertAppended(ATTENTION_CODES, BEFORE.attention, ['execute_awaiting_check', 'verify_needs_user'], 'ATTENTION_CODES')
})

test('T004：执行档案——冷启动、必需命令清单、不进采纳；「不得是实现方」由冷启动兑现', () => {
  assert.deepEqual(BEHAVIOR_PROFILE.execute.primitives, { session: 'fresh', requiredRoles: ['command_plan'], adoption: false })
  assert.equal(BEHAVIOR_PROFILE.execute.label, '执行')
  assert.equal(isFreshMode('execute'), true, '执行派工的目标在提交时映射为新编号成员、交付新建会话')
})

test('T004 / T038：命令证据白名单取 DQ-001 结论，Codex 在 T038 真实派工补跑后追加', () => {
  assert.deepEqual([...COMMAND_EVIDENCE_EXECUTORS], ['claude-code', 'opencode', 'zcode', 'codex', 'dsh-native'])
})

test('T004 / F062：开发@2 追加 implement-done 且保留 @1，`finding_brief` 角色不进任何必需来源', () => {
  assert.deepEqual(BEHAVIOR_COMBO.develop.edges.map(e => `${e.from}-${e.outcome}`), ['implement-handoff', 'implement-done', 'verify-pass', 'verify-fail'])
  for (const profile of Object.values(BEHAVIOR_PROFILE)) assert.ok(!profile.primitives.requiredRoles.includes('finding_brief'))
})

test('T004：edgeModesOf 对 `to` 的五种形态穷尽分支，未知形态抛错（DOC-025）', () => {
  const def: BehaviorComboDef = {
    id: 't', label: 't', version: 'test:t@1', entries: ['a'],
    nodes: [{ id: 'a', behavior: 'implement' }, { id: 'b', behavior: 'verify' }],
    edges: [],
  }
  const edge = (to: ComboEdge['to']): ComboEdge => ({ from: 'a', outcome: 'handoff', to, target: 'fresh' })
  assert.deepEqual(edgeModesOf(def, edge('b')), ['verify'], '节点 id → 该节点的行为')
  assert.deepEqual(edgeModesOf(def, edge('end')), [undefined], 'end → 不带行为')
  assert.deepEqual(edgeModesOf(def, edge('user')), [undefined], 'user → 不带行为（交给用户）')
  assert.deepEqual(edgeModesOf(def, edge({ combo: 'by_behavior' })).length > 0, true, 'by_behavior → 全部可选行为')
  assert.deepEqual(edgeModesOf(def, edge({ bound: 'implement' })), ['implement'], 'bound → 绑定开发实例里该节点的行为')
  assert.throws(() => edgeModesOf(def, edge('nowhere')), /未知/, '指向不存在的节点：抛错，不当作 end')
  assert.throws(() => edgeModesOf(def, edge({ weird: 1 } as unknown as ComboEdge['to'])), /未知/, '未知形态：抛错')
})
