/**
 * F033 T038（`FR-014`, `AC-014`；spec §8 Q-006 / DOC-003）：检视结果按 handoff 动作约定映射，不改 handoff 工具 schema。
 *
 * 取检视派工被采纳（accepted，按 call_seq 取最后一条）的建议：`done` = 通过；`next_member` 且映射后行为为实现 = 不通过；
 * 无建议或被拒 = 结果未定；`pause_until_quota` / `suggest_downgrade` 不产生结果。派生值，不落盘；Codex 旧会话同样适用。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { verdictOf } from '../src/index.ts'
import type { HandoffSuggestion } from '../src/index.ts'

const s = (seq: number, verdict: HandoffSuggestion['verdict'], args: Record<string, unknown>) => ({ call_seq: seq, verdict, args: { reason: 'r', ...args } })
const verify = { mode: 'verify' as const, state: 'settled' as const }

test('done = 通过；next_member + 实现 = 不通过；旧值 plan / rework 同样算实现', () => {
  assert.equal(verdictOf(verify, [s(1, 'accepted', { action: 'done' })]), 'pass')
  for (const mode of ['implement', 'plan', 'rework']) assert.equal(verdictOf(verify, [s(1, 'accepted', { action: 'next_member', combo_ref: 'c', mode })]), 'fail', mode)
})

test('无建议、只有被拒 / 失效 / 被取代的建议 = 结果未定', () => {
  assert.equal(verdictOf(verify, []), 'undetermined')
  assert.equal(verdictOf(verify, [s(1, 'rejected', { action: 'done' }), s(2, 'lapsed', { action: 'next_member', mode: 'implement' })]), 'undetermined')
})

test('以最后一条 accepted 为准（按 call_seq）', () => {
  assert.equal(verdictOf(verify, [s(2, 'accepted', { action: 'done' }), s(1, 'superseded', { action: 'next_member', mode: 'implement' })]), 'pass')
  assert.equal(verdictOf(verify, [s(1, 'accepted', { action: 'done' }), s(3, 'accepted', { action: 'next_member', mode: 'implement' })]), 'fail')
})

test('pause_until_quota / suggest_downgrade 与交给别的行为都不产生通过 / 不通过', () => {
  assert.equal(verdictOf(verify, [s(1, 'accepted', { action: 'pause_until_quota', combo_ref: 'c', mode: 'implement' })]), 'no_result')
  assert.equal(verdictOf(verify, [s(1, 'accepted', { action: 'suggest_downgrade', combo_ref: 'c', mode: 'implement' })]), 'no_result')
  assert.equal(verdictOf(verify, [s(1, 'accepted', { action: 'next_member', combo_ref: 'c', mode: 'discuss' })]), 'no_result')
})

test('只对已结算的检视派工给结果：非检视、未结算 → 不判定', () => {
  assert.equal(verdictOf({ mode: 'implement', state: 'settled' }, [s(1, 'accepted', { action: 'done' })]), undefined)
  assert.equal(verdictOf({ mode: 'verify', state: 'submitted' }, []), undefined)
  assert.equal(verdictOf({ mode: undefined, state: 'settled' }, []), undefined)
})
