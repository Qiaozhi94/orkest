/**
 * F005 T012 / FR-009 / AC-008 — `not_before` 到点处理（ADR-0011 修订记录第 1 条的状态转移表；design §5「not_before 定时器」、DOC-077）。
 *
 * 表逐行一例（可注入时钟与额度读数）：到点恢复 → recovered（仍是 proposed，派生 schedule_due）；到点仍不足且有新的真实
 * resetsAt → postponed（not_before 顺延，派生 schedule_postponed）；额度读不出或没有新的 resetsAt → unreadable（schedule_due
 * 注明读不出）；不估算、不静默重试。顺延后再次到点仍提醒；两种排期提醒互斥；重启后只凭持久字段派生。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { notBeforeTransition, scheduleAttentionOf, scheduleDelayOf } from '../src/index.ts'
import type { ScheduledDispatchView } from '../src/index.ts'

const T0 = Date.parse('2026-09-25T08:00:00.000Z')
const T1 = T0 + 3_600_000
const T2 = T1 + 3_600_000
const iso = (ms: number) => new Date(ms).toISOString()

test('到点：额度已恢复 → recovered', () => {
  assert.deepEqual(notBeforeTransition({ now: T1, notBefore: T1, rateLimits: true, windows: [{ label: '5h', usedPercent: 30, resetsAt: T2 }] }), { result: 'recovered' })
})

test('到点：仍不足且有新的真实重置时间 → postponed，not_before 顺延（取不足窗口的最大值）', () => {
  assert.deepEqual(
    notBeforeTransition({ now: T1, notBefore: T1, rateLimits: true, windows: [{ label: '5h', usedPercent: 100, resetsAt: T2 }, { label: 'week', usedPercent: 100, resetsAt: T2 + 5 }] }),
    { result: 'postponed', newNotBefore: T2 + 5 },
  )
})

test('到点：额度读不出 / 没有重置时间 / 重置时间已过（读数陈旧）→ unreadable，不估算', () => {
  assert.deepEqual(notBeforeTransition({ now: T1, notBefore: T1, rateLimits: false }), { result: 'unreadable' })
  assert.deepEqual(notBeforeTransition({ now: T1, notBefore: T1, rateLimits: true, windows: [{ label: '5h', usedPercent: 100 }] }), { result: 'unreadable' })
  assert.deepEqual(notBeforeTransition({ now: T1, notBefore: T1, rateLimits: true, windows: [{ label: '5h', usedPercent: 100, resetsAt: T1 - 1 }] }), { result: 'unreadable' })
})

test('未到点 → not_due（定时器提前触发时什么都不做）', () => {
  assert.deepEqual(notBeforeTransition({ now: T1 - 1, notBefore: T1, rateLimits: true, windows: [{ label: '5h', usedPercent: 10 }] }), { result: 'not_due' })
})

const rec = (fields: Partial<ScheduledDispatchView>): ScheduledDispatchView => ({ dispatch_id: 'd', state: 'proposed', not_before: iso(T1), ...fields })

test('提醒序列：排期中无提醒 → 已过点未检查的窗口无提醒 → 检查恢复后 schedule_due', () => {
  assert.equal(scheduleAttentionOf(rec({}), T0), undefined, '排期期间时间线的排期行已足够')
  assert.equal(scheduleAttentionOf(rec({}), T1 + 1), undefined, '过点但还没检查：不派生')
  assert.deepEqual(scheduleAttentionOf(rec({ schedule_check: { at: iso(T1), result: 'recovered' } }), T1 + 1), { code: 'schedule_due', sourceKey: `due:d:${iso(T1)}` })
  assert.deepEqual(scheduleAttentionOf(rec({ schedule_check: { at: iso(T1), result: 'unreadable' } }), T1 + 1)?.code, 'schedule_due', '读不出也提醒，由用户判断')
})

test('顺延：schedule_postponed 直到新的 not_before；顺延后再到点是新 key 的 schedule_due；两种提醒互斥', () => {
  const postponed = rec({ not_before: iso(T2), postponed_from: iso(T1), schedule_check: { at: iso(T1), result: 'postponed' } })
  assert.deepEqual(scheduleAttentionOf(postponed, T1 + 10), { code: 'schedule_postponed', sourceKey: `postponed:d:${iso(T1)}` })
  assert.equal(scheduleAttentionOf(postponed, T2 + 1), undefined, '到了新 not_before 但还没检查：旧的顺延提醒消失、新的到点提醒尚未出现')
  const dueAgain: ScheduledDispatchView = { ...postponed, schedule_check: { at: iso(T2), result: 'recovered' } }
  assert.deepEqual(scheduleAttentionOf(dueAgain, T2 + 1), { code: 'schedule_due', sourceKey: `due:d:${iso(T2)}` })
})

test('不是 proposed（已确认 / 已取消）或没有 not_before → 没有排期提醒', () => {
  assert.equal(scheduleAttentionOf(rec({ state: 'cancelled', schedule_check: { at: iso(T1), result: 'recovered' } }), T1 + 1), undefined)
  assert.equal(scheduleAttentionOf({ dispatch_id: 'd', state: 'proposed' }, T1), undefined)
})

test('定时器延时：未过点按剩余时间，超过 24 小时分段；已过点立即', () => {
  assert.equal(scheduleDelayOf(T1, T0), 3_600_000)
  assert.equal(scheduleDelayOf(T0 + 3 * 86_400_000, T0), 86_400_000)
  assert.equal(scheduleDelayOf(T0 - 5, T0), 0)
})
