/**
 * F009 T008 / FR-001 / FR-004 / AC-004 — 提醒计数与「下一步」。
 *
 * - 计数 = 不同 `sourceKey` 个数（同一事项只计一次，Q-001）；多任务并存时按任务过滤；
 * - 「下一步」= F005 固定定序（`compareAttention`，与投影同一个比较器）的第一条，剩余条数按去重后计。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { attentionCountOf, compareAttention, nextStepOf } from '../src/index.ts'
import type { AttentionItem } from '../src/index.ts'

const item = (code: AttentionItem['code'], sourceKey: string, at = '2026-09-26T08:00:00.000Z', taskId = 't-1'): AttentionItem =>
  ({ code, sourceKey, at, roomId: 'r-1', taskId, ref: { kind: 'dispatch', id: sourceKey }, summary: code })

test('计数：按 sourceKey 去重（同一事项出现两次只计一次）', () => {
  assert.equal(attentionCountOf([item('recommendation_pending', 'rec:a'), item('recommendation_pending', 'rec:a'), item('schedule_due', 'due:b:1')]), 2)
  assert.equal(attentionCountOf([]), 0)
})

test('计数：多任务并存时按任务过滤', () => {
  const items = [item('recommendation_pending', 'rec:a', undefined, 't-1'), item('failed', 'failed:x', undefined, 't-2'), item('schedule_due', 'due:b:1', undefined, 't-1')]
  assert.equal(attentionCountOf(items, 't-1'), 2)
  assert.equal(attentionCountOf(items, 't-2'), 1)
  assert.equal(attentionCountOf(items, 't-3'), 0)
})

test('下一步：不依赖调用方已排序——取固定定序第一条（schedule_due 先于 recommendation_pending），剩余按去重计', () => {
  const items = [item('recommendation_pending', 'rec:a'), item('schedule_due', 'due:b:1'), item('recommendation_pending', 'rec:a')]
  const next = nextStepOf(items)
  assert.equal(next.first?.sourceKey, 'due:b:1')
  assert.equal(next.rest, 1)
})

test('下一步：F003 三类排在 F005 各类之前；同类按事实时间倒序', () => {
  const next = nextStepOf([item('recommendation_pending', 'rec:a'), item('failed', 'failed:x'), item('waiting_approval', 'waiting_approval:y')])
  assert.equal(next.first?.code, 'waiting_approval')
  const sameCode = nextStepOf([item('recommendation_pending', 'rec:old', '2026-09-26T07:00:00.000Z'), item('recommendation_pending', 'rec:new', '2026-09-26T09:00:00.000Z')])
  assert.equal(sameCode.first?.sourceKey, 'rec:new')
})

test('下一步：没有提醒 → first 为空、rest = 0', () => {
  assert.deepEqual(nextStepOf([]), { rest: 0 })
})

test('compareAttention 就是投影用的定序：对打乱的列表排序后与 ATTENTION_CODES 顺序一致', () => {
  const sorted = [item('schedule_postponed', 'p'), item('unknown', 'u'), item('recommendation_pending', 'r'), item('waiting_approval', 'w')].sort(compareAttention).map(i => i.code)
  assert.deepEqual(sorted, ['waiting_approval', 'unknown', 'recommendation_pending', 'schedule_postponed'])
})

test('F033 T038：弱提醒 member_done_discussion 不计数、不进下一步；verify_no_verdict 计数', () => {
  assert.equal(attentionCountOf([item('member_done_discussion', 'w')]), 0)
  assert.deepEqual(nextStepOf([item('member_done_discussion', 'w')]), { rest: 0 })
  const step = nextStepOf([item('member_done_discussion', 'w'), item('verify_no_verdict', 'v')])
  assert.deepEqual([step.first?.code, step.rest], ['verify_no_verdict', 0])
  assert.equal(attentionCountOf([item('verify_no_verdict', 'v'), item('member_done_discussion', 'w')]), 1)
})

test('F033 T038：定序——verify_no_verdict 紧随 member_done_no_suggestion，member_done_discussion 在全部提醒之后', () => {
  const sorted = [item('member_done_discussion', 'w'), item('schedule_postponed', 'p'), item('verify_no_verdict', 'v'), item('member_done_no_suggestion', 'n')].sort(compareAttention).map(i => i.code)
  assert.deepEqual(sorted, ['member_done_no_suggestion', 'verify_no_verdict', 'schedule_postponed', 'member_done_discussion'])
})
