/**
 * F009 T018 / FR-005 / UX-003 / AC-005 — 协调入口：
 * - 协调形态卡头的载体选择：候选取 `carriers()`（协调载体清单），显示名同推荐卡；标出当前生效的载体（Room 覆盖优先）；
 *   有 Room 覆盖时提供「恢复默认」（清除覆盖，comboRef = null）；选择即 set_carrier 动作；
 * - 提醒行给出的「请协调者分析」动作 reason / about 与提醒码一一对应（数据侧见 attention-rows，这里只核对入口集合）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { carrierChoicesOf } from '../src/client/views/task/carrier-model.ts'
import { attentionRowOf } from '../src/client/views/task/attention-rows.ts'
import { carrierOptionsOf, collabValuesOf } from '../src/client/settings/collab-model.ts'

// F041 DQ-006：服务端 `carriers()` 出新形态（`dsh-native//<provider>%2F<model>/`）；F005 旧形态只会出现在已落盘的覆盖 / 设置里。
const NATIVE = 'dsh-native//deepseek%2Fdeepseek-v4/'
const LEGACY_NATIVE = 'dsh-native/deepseek/deepseek-v4/'
const CARRIERS = ['codex/cli-login/gpt-5-codex/medium', NATIVE]
const COMBOS = [{ comboRef: 'codex/cli-login/gpt-5-codex/medium', comboLabel: 'Codex · gpt-5-codex medium', executorId: 'codex', model: 'gpt-5-codex' }] as never

test('载体候选：显示名、当前生效者标记；没有 Room 覆盖时不提供「恢复默认」', () => {
  const c = carrierChoicesOf('r', CARRIERS, COMBOS, undefined)
  assert.deepEqual(c.options.map(o => [o.label, o.current]), [['Codex · gpt-5-codex medium', false], ['dsh · deepseek · deepseek-v4', false]])
  assert.deepEqual(c.options[1]!.action, { kind: 'set_carrier', roomId: 'r', comboRef: NATIVE })
  assert.equal(c.clear, undefined)
})

test('有 Room 覆盖：标出当前载体，并提供「恢复默认」（清除覆盖）', () => {
  const c = carrierChoicesOf('r', CARRIERS, COMBOS, NATIVE)
  assert.deepEqual(c.options.map(o => o.current), [false, true])
  assert.deepEqual(c.clear, { label: '恢复默认', action: { kind: 'set_carrier', roomId: 'r', comboRef: null } })
})

test('F041 T003 / DOC-021：已落盘的旧原生覆盖在载体选择器里只出现一项、标为当前（读出即归一，不与新形态并列两项）', () => {
  const c = carrierChoicesOf('r', CARRIERS, COMBOS, LEGACY_NATIVE)
  assert.equal(c.options.length, CARRIERS.length, '不多出一项「不在当前协调载体清单」')
  assert.deepEqual(c.options.map(o => [o.ref, o.current]), [['codex/cli-login/gpt-5-codex/medium', false], [NATIVE, true]])
  assert.doesNotMatch(c.options[1]!.label, /不在当前协调载体清单/u)
})

test('F041 T003：全局缺省载体是旧原生形态时，设置页的载体选项同样只出现一项', () => {
  const values = collabValuesOf({ coordinator: { defaultCarrier: LEGACY_NATIVE } })
  assert.equal(values.carrier, NATIVE, '读出即归一')
  const options = carrierOptionsOf(CARRIERS, COMBOS, values.carrier)
  assert.equal(options.filter(o => o.value === NATIVE).length, 1)
  assert.equal(options.length, CARRIERS.length + 1, '原生缺省 + 清单，不多出旧形态')
})

test('覆盖的载体已不在清单：仍列出（标注不在清单），不静默丢弃', () => {
  const c = carrierChoicesOf('r', CARRIERS, COMBOS, 'claude-code/cli-login/claude-sonnet-4-5/high')
  const stale = c.options.find(o => o.current)
  assert.ok(stale)
  assert.match(stale.label, /不在当前协调载体清单/u)
})

test('请协调者分析的入口集合：未给建议 / 到点读不出 / 建议冲突 / 协调失败 各一个，reason 依次对应', () => {
  const T = '2026-09-26T08:00:00.000Z'
  const d = { dispatch_id: 'D1', room_id: 'r', origin: 'member_recommended', state: 'proposed', combo_snapshot: {}, created_at: T, instruction: 'x', not_before: T, schedule_check: { at: T, result: 'unreadable' } }
  const call = (trigger: string) => ({ id: 'C1', room_id: 'r', trigger, initiated_by: 'system', carrier_combo_ref: 'x', outcome: 'failed', created_at: T, subject_dispatch_id: 'D1' })
  const ask = (code: string, trigger?: string) => {
    const it = { code, sourceKey: code, at: T, roomId: 'r', ref: trigger === undefined ? { kind: 'dispatch', id: 'D1' } : { kind: 'coordinator_call', id: 'C1' }, summary: code }
    const row = attentionRowOf(it as never, { dispatches: [d], coordinatorCalls: trigger === undefined ? [] : [call(trigger)] } as never)
    return (row.actions.find(a => a.action.kind === 'ask')?.action as { reason?: string } | undefined)?.reason
  }
  assert.deepEqual([ask('member_done_no_suggestion'), ask('schedule_due'), ask('suggestions_conflict', 'conflict'), ask('coordinator_failed', 'quota_replan')],
    ['no_suggestion', 'quota_replan', 'user_asked', 'quota_replan'])
})
