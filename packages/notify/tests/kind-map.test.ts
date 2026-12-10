/**
 * F020 T011：提醒码 → 通知类型映射（design §4「通知类型映射与桌面正文」）。
 *
 * 锁定测试：映射表与 `ATTENTION_CODES` 全集逐个对齐——Core 新增提醒码而本插件不补映射即红（运行时兜底归 `decide`
 * 只是防线，不是常态）。弱提醒不通知。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ATTENTION_CODES, WEAK_ATTENTION_CODES } from '@qiaozhi/orkest-core-domain'

import { KIND_LABELS, KIND_OF_CODE, NOTIFY_KINDS, resolveKind } from '../src/index.ts'

/** design §4 表，逐行抄写（改这张表 = 改设计）。 */
const EXPECTED: Readonly<Record<string, string>> = {
  waiting_approval: 'approval',
  waiting_input: 'approval',
  recommendation_pending: 'decide',
  suggestions_conflict: 'decide',
  member_done_no_suggestion: 'decide',
  member_done_nothing_next: 'decide',
  coordinator_nothing_next: 'decide',
  schedule_due: 'decide',
  schedule_postponed: 'decide',
  verify_no_verdict: 'verify',
  verify_needs_user: 'verify',
  execute_awaiting_check: 'verify',
  failed: 'problem',
  unknown: 'problem',
  coordinator_failed: 'problem',
}

test('每个强提醒码都有映射，且与 design §4 表一致', () => {
  for (const code of ATTENTION_CODES) {
    if (WEAK_ATTENTION_CODES.has(code)) continue
    assert.ok(Object.hasOwn(KIND_OF_CODE, code), `强提醒码 ${code} 没有通知类型映射（新增提醒码须补 design §4 与本表）`)
    assert.equal(KIND_OF_CODE[code as keyof typeof KIND_OF_CODE], EXPECTED[code], `${code} 的通知类型`)
    assert.deepEqual(resolveKind(code), { notify: true, kind: EXPECTED[code], registered: true })
  }
})

test('映射表不多不少：键集合 = ATTENTION_CODES 去掉弱提醒；期望表也覆盖全集', () => {
  const strong = ATTENTION_CODES.filter(c => !WEAK_ATTENTION_CODES.has(c)).sort()
  assert.deepEqual(Object.keys(KIND_OF_CODE).sort(), strong)
  assert.deepEqual(Object.keys(EXPECTED).sort(), strong, '本测试的期望表须随 design §4 一起补')
})

test('映射值都是合法的通知类型；四类都至少有一个码', () => {
  const used = new Set(Object.values(KIND_OF_CODE))
  for (const k of used) assert.ok(NOTIFY_KINDS.includes(k), `未知通知类型 ${k}`)
  assert.deepEqual([...used].sort(), [...NOTIFY_KINDS].sort())
})

test('弱提醒（member_done_discussion）不通知', () => {
  assert.ok(WEAK_ATTENTION_CODES.has('member_done_discussion'))
  for (const code of WEAK_ATTENTION_CODES) {
    assert.deepEqual(resolveKind(code), { notify: false })
    assert.equal(Object.hasOwn(KIND_OF_CODE, code), false)
  }
})

test('未登记的码兜底归 decide，并标 registered=false 供调用方写 warn', () => {
  assert.deepEqual(resolveKind('some_future_code'), { notify: true, kind: 'decide', registered: false })
  // 原型链上的名字不得被当成已登记的码。
  assert.deepEqual(resolveKind('toString'), { notify: true, kind: 'decide', registered: false })
  assert.deepEqual(resolveKind('__proto__'), { notify: true, kind: 'decide', registered: false })
})

test('四类各有显示名（设置与收件箱用）', () => {
  assert.deepEqual(KIND_LABELS, {
    approval: '待审批 / 待回答',
    decide: '待你决定',
    verify: '待验收 / 待核对',
    problem: '失败 / 结果未知',
  })
})
