/**
 * F020 T010：未读 / 需处理派生（spec FR-005、AC-005；design §3「派生口径」）。
 *
 * 两个状态互不推导：未读只看 `delivery` 与 `read_at`，需处理只看 `closed_at`。派生是纯函数、只读不写（记录全部冻结）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  INBOX_LIMIT, inInbox, inboxOf, initialReadOf, isUnread, markAllReadIds, markReadPatch, requiresAction, unreadCount,
} from '../src/index.ts'
import type { Delivery, NotificationRecord } from '../src/index.ts'

let n = 0
function rec(extra: Partial<NotificationRecord> = {}): NotificationRecord {
  n += 1
  const seq = extra.seq ?? 1
  const source = extra.source_key ?? `waiting_approval:dsp_${n}`
  return Object.freeze({
    occurrence_id: `${source}#${seq}`,
    id: `ntf_${n}`,
    source_key: source,
    seq,
    code: 'waiting_approval',
    kind: 'approval',
    room_id: 'room_1',
    ref: { kind: 'dispatch', id: `dsp_${n}` },
    summary: '等待审批',
    opened_at: `2026-10-31T08:00:${String(n % 60).padStart(2, '0')}.000Z`,
    created_at: '2026-10-31T08:00:00.000Z',
    delivery: 'desktop',
    delivery_reason: '没有页面聚焦，桌面',
    ...extra,
  } satisfies NotificationRecord)
}

const NOW = '2026-10-31T09:00:00.000Z'

test('未读 × 需处理四种组合互不推导', () => {
  const unreadOpen = rec()
  const readOpen = rec({ read_at: NOW, read_via: 'open' })
  const unreadClosed = rec({ closed_at: NOW })
  const readClosed = rec({ read_at: NOW, read_via: 'mark', closed_at: NOW })
  assert.deepEqual([isUnread(unreadOpen), requiresAction(unreadOpen)], [true, true])
  assert.deepEqual([isUnread(readOpen), requiresAction(readOpen)], [false, true], '点开未处理 → 已读 + 需处理')
  assert.deepEqual([isUnread(unreadClosed), requiresAction(unreadClosed)], [true, false], '别处处理未点开 → 未读 + 不需处理')
  assert.deepEqual([isUnread(readClosed), requiresAction(readClosed)], [false, false])
})

test('基线与类型已关闭从不计未读；其余四种去向未读看 read_at', () => {
  for (const d of ['baseline', 'disabled'] as const) assert.equal(isUnread(rec({ delivery: d })), false, d)
  for (const d of ['viewing', 'in_app', 'desktop', 'unreachable'] as const satisfies readonly Delivery[]) {
    assert.equal(isUnread(rec({ delivery: d })), true, d)
    assert.equal(isUnread(rec({ delivery: d, read_at: NOW, read_via: 'mark' })), false, d)
  }
  // 基线照常派生需处理。
  assert.equal(requiresAction(rec({ delivery: 'baseline' })), true)
})

test('同键再次出现后，旧记录（已结束）不需处理，新记录需处理', () => {
  const first = rec({ source_key: 'waiting_approval:dsp_x', seq: 1, closed_at: '2026-10-31T08:30:00.000Z' })
  const second = rec({ source_key: 'waiting_approval:dsp_x', seq: 2 })
  assert.equal(requiresAction(first), false)
  assert.equal(requiresAction(second), true)
  // 旧记录未读状态不受新出现影响。
  assert.equal(isUnread(first), true)
})

test('收件箱成员：去掉类型已关闭，基线在列；按 opened_at 倒序，同刻按 seq 倒序', () => {
  const a = rec({ opened_at: '2026-10-31T08:00:01.000Z' })
  const b = rec({ opened_at: '2026-10-31T08:00:03.000Z', delivery: 'baseline' })
  const c = rec({ opened_at: '2026-10-31T08:00:02.000Z', delivery: 'disabled' })
  const d1 = rec({ opened_at: '2026-10-31T08:00:02.000Z', source_key: 'failed:dsp_z', seq: 1 })
  const d2 = rec({ opened_at: '2026-10-31T08:00:02.000Z', source_key: 'failed:dsp_z', seq: 2 })
  assert.equal(inInbox(c), false)
  assert.equal(inInbox(b), true)
  const box = inboxOf([a, b, c, d1, d2])
  assert.deepEqual(box.map(e => e.record.id), [b.id, d2.id, d1.id, a.id])
  assert.deepEqual(box.map(e => [e.unread, e.requiresAction]), [[false, true], [true, true], [true, true], [true, true]])
})

test('收件箱只取最近 INBOX_LIMIT 条（缺省 200），可传更小的上限', () => {
  assert.equal(INBOX_LIMIT, 200)
  const many = Array.from({ length: 205 }, (_, i) => rec({ opened_at: new Date(Date.UTC(2026, 9, 31, 0, 0, i)).toISOString() }))
  const box = inboxOf(many)
  assert.equal(box.length, 200)
  assert.equal(box[0]?.record.id, many[204]?.id)
  assert.equal(inboxOf(many, 3).length, 3)
})

test('未读数只数未读口径（基线、类型已关闭、已读都不算）', () => {
  const list = [rec(), rec({ delivery: 'unreachable' }), rec({ delivery: 'baseline' }), rec({ delivery: 'disabled' }), rec({ read_at: NOW, read_via: 'open' }), rec({ closed_at: NOW })]
  assert.equal(unreadCount(list), 3)
})

test('标已读：未读记录得到 read_at / read_via；已读幂等（不改原时间与方式）；基线与类型已关闭忽略', () => {
  assert.deepEqual(markReadPatch(rec(), 'open', NOW), { read_at: NOW, read_via: 'open' })
  assert.deepEqual(markReadPatch(rec({ closed_at: NOW }), 'mark', NOW), { read_at: NOW, read_via: 'mark' })
  assert.equal(markReadPatch(rec({ read_at: '2026-10-31T08:59:00.000Z', read_via: 'viewing' }), 'open', NOW), undefined)
  assert.equal(markReadPatch(rec({ delivery: 'baseline' }), 'mark', NOW), undefined)
  assert.equal(markReadPatch(rec({ delivery: 'disabled' }), 'open', NOW), undefined)
})

test('标已读不改需处理：patch 只含 read_at / read_via', () => {
  const r = rec()
  const patch = markReadPatch(r, 'mark', NOW)
  assert.deepEqual(Object.keys(patch ?? {}).sort(), ['read_at', 'read_via'])
  assert.equal(requiresAction({ ...r, ...patch }), true)
})

test('全部标为已读：只挑未读口径内的 id', () => {
  const u1 = rec()
  const u2 = rec({ closed_at: NOW })
  const list = [u1, rec({ delivery: 'baseline' }), rec({ delivery: 'disabled' }), rec({ read_at: NOW, read_via: 'open' }), u2]
  assert.deepEqual(markAllReadIds(list), [u1.id, u2.id])
})

test('投递时正在查看 → 写入即已读（read_via=viewing）；其它去向写入时不带阅读', () => {
  assert.deepEqual(initialReadOf('viewing', NOW), { read_at: NOW, read_via: 'viewing' })
  for (const d of ['in_app', 'desktop', 'unreachable', 'baseline', 'disabled'] as const) assert.deepEqual(initialReadOf(d, NOW), {}, d)
})

test('派生只读不写：对冻结记录反复派生，记录与派生结果都不变（重连 / 重新订阅不改未读）', () => {
  const list = [rec(), rec({ delivery: 'baseline' }), rec({ read_at: NOW, read_via: 'open', closed_at: NOW })]
  const before = JSON.stringify(list)
  const once = JSON.stringify(inboxOf(list))
  for (let i = 0; i < 3; i++) {
    assert.equal(JSON.stringify(inboxOf(list)), once)
    assert.equal(unreadCount(list), 1)
    markAllReadIds(list)
    markReadPatch(list[0] as NotificationRecord, 'open', NOW)
  }
  assert.equal(JSON.stringify(list), before)
  assert.equal(list[0]?.read_at, undefined)
})
