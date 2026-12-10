/**
 * F009 T016 / FR-002 / AC-002 — 拒绝的呈现：任何拒绝码都原样显示服务给的 `message`（`precondition_changed` 的规则说明
 * 已由服务端 RULE_TEXT 写进 message，界面不另设说明表——两份文案会漂移）；message 为空时给出带码的兜底，不留空白。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { rejectionText } from '../src/client/views/task/rejection-copy.ts'

const CODES = ['not_proposed', 'precondition_changed', 'member_in_flight', 'unknown_target', 'unknown_carrier', 'not_ready', 'idempotency_conflict', 'dispatch_not_found', 'room_not_found', 'task_not_found'] as const

test('每个拒绝码都原样显示 message', () => {
  for (const code of CODES) assert.equal(rejectionText({ ok: false, code, message: `服务说：${code}` }), `服务说：${code}`, code)
})

test('precondition_changed：message 已含规则说明，原样显示，不追加内部规则码', () => {
  const text = rejectionText({ ok: false, code: 'precondition_changed', rule: 'combo_unknown', message: '这条推荐现在派不出去：推荐的组合已不在派工目标清单' })
  assert.equal(text, '这条推荐现在派不出去：推荐的组合已不在派工目标清单')
  assert.doesNotMatch(text, /combo_unknown/u)
})

test('message 为空：兜底文案带码，不留空白', () => {
  assert.equal(rejectionText({ ok: false, code: 'not_proposed', message: '' }), '操作被拒绝（not_proposed）')
})
