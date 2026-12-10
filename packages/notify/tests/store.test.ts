/**
 * F020 T006（DR-001 / DR-002 / AC-011）：`orkest-notify` domain 的记录库。
 *
 * - domain 名、落盘单元、表名锁死（改名 = 历史通知静默读不到）；通知 id 由出现身份确定性派生、记录键路径安全；
 * - 先校验再写（坏值不落盘）；`putFirst` 同一次出现只写一次（重启后仍然只认第一次）；
 * - 只允许改可变字段（结束、送达确认、阅读）：投递去向写入后从接口上改不了；
 * - 保留规则：已结束且早于 30 天的删除（不论已读未读），超上限从最旧的已结束记录删起，未结束的不删。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  NOTIFY_DOMAIN, NOTIFY_TABLES, NOTIFY_UNIT, notificationIdOf, notifyRecordSchemas, occurrenceIdOf, retentionVictims,
} from '../src/schema.ts'
import { createNotifyStore } from '../src/store.ts'
import type { NotificationRecord } from '../src/types.ts'
import { bootRealDomain, tempDir } from './support/real-domain.ts'

function record(over: Partial<NotificationRecord> = {}): NotificationRecord {
  const sourceKey = over.source_key ?? 'waiting_approval:dsp_1'
  const seq = over.seq ?? 1
  const occurrence = occurrenceIdOf(sourceKey, seq)
  return {
    occurrence_id: occurrence, id: notificationIdOf(occurrence), source_key: sourceKey, seq,
    code: 'waiting_approval', kind: 'approval', room_id: 'rom_1', task_id: 'tsk_1', ref: { kind: 'dispatch', id: 'dsp_1' },
    summary: '等待你审批', opened_at: '2026-10-31T00:00:00.000Z', created_at: '2026-10-31T00:00:00.000Z',
    delivery: 'desktop', delivery_reason: '没有页面聚焦，桌面', delivered_to: 'peer_1', ...over,
  }
}

test('domain 名、落盘单元与表名锁死；通知 id 确定性派生、只含路径安全字符', () => {
  assert.equal(NOTIFY_DOMAIN, 'orkest-notify')
  assert.equal(NOTIFY_UNIT, 'orkest_notify')
  assert.deepEqual(NOTIFY_TABLES, { notifications: 'notifications', meta: 'meta' })
  const occurrence = occurrenceIdOf('due:dsp_1:2026-10-31T00:00:00.000Z', 2)
  assert.equal(occurrence, 'due:dsp_1:2026-10-31T00:00:00.000Z#2')
  assert.equal(notificationIdOf(occurrence), notificationIdOf(occurrence))
  assert.match(notificationIdOf(occurrence), /^ntf_[0-9a-f]{24}$/u)
  assert.notEqual(notificationIdOf(occurrenceIdOf('k', 1)), notificationIdOf(occurrenceIdOf('k', 2)))
})

test('schema：投递去向与阅读方式只收词表内的值；可变字段都是 optional', () => {
  const schema = notifyRecordSchemas.notifications
  assert.equal(schema.safeParse(record()).success, true)
  assert.equal(schema.safeParse({ ...record(), delivery: 'email' }).success, false)
  assert.equal(schema.safeParse({ ...record(), read_via: 'auto' }).success, false)
  assert.equal(schema.safeParse({ ...record(), seq: 0 }).success, false)
  for (const field of ['closed_at', 'ack_at', 'ack_result', 'ack_reason', 'read_at', 'read_via', 'merged_into', 'delivered_to', 'task_id']) {
    assert.equal(schema.shape[field as keyof typeof schema.shape].isOptional(), true, `${field} 须 optional`)
  }
})

test('putFirst：同一次出现只写一次，重启后仍只认第一次；坏值不落盘', async () => {
  const dir = await tempDir('notify-store-')
  try {
    let real = await bootRealDomain(dir.path)
    let store = createNotifyStore(real.facility)
    await store.open()
    assert.equal(await store.putFirst(record()), true)
    assert.equal(await store.putFirst(record({ delivery: 'in_app' })), false, '同一次出现第二次写入被拒')
    assert.equal(store.notification(record().id)?.delivery, 'desktop', '第一次的去向不被覆盖')
    await assert.rejects(store.putFirst({ ...record({ seq: 3 }), delivery: 'email' } as unknown as NotificationRecord), /不符合 schema/)
    assert.equal(store.notifications().length, 1)
    await store.close()
    await real.dispose()

    real = await bootRealDomain(dir.path)
    store = createNotifyStore(real.facility)
    await store.open()
    assert.equal(await store.putFirst(record({ delivery: 'viewing' })), false, '重启后同一次出现仍不可再写')
    assert.equal(store.notification(record().id)?.delivery, 'desktop')
    await store.close()
    await real.dispose()
  } finally {
    await dir.cleanup()
  }
})

test('update 只改可变字段：结束、送达确认、阅读；投递去向不变；未知 id 返回 undefined', async () => {
  const dir = await tempDir('notify-store-')
  try {
    const real = await bootRealDomain(dir.path)
    const store = createNotifyStore(real.facility)
    await store.open()
    await store.putFirst(record())
    const updated = await store.update(record().id, { ack_at: '2026-10-31T00:00:01.000Z', ack_result: 'shown', read_at: '2026-10-31T00:00:05.000Z', read_via: 'open' })
    assert.equal(updated?.ack_result, 'shown')
    assert.equal(updated?.read_via, 'open')
    assert.equal(updated?.delivery, 'desktop')
    // 类型上只收可变字段；运行时也挡住夹带的不可变字段。
    const smuggled = await store.update(record().id, { closed_at: '2026-10-31T00:01:00.000Z', delivery: 'in_app' } as never)
    assert.equal(smuggled?.closed_at, '2026-10-31T00:01:00.000Z')
    assert.equal(smuggled?.delivery, 'desktop', 'delivery 不可经 update 改写')
    assert.equal(await store.update('ntf_000000000000000000000000', { read_at: '2026-10-31T00:00:05.000Z' }), undefined)
    await store.close()
    await real.dispose()
  } finally {
    await dir.cleanup()
  }
})

test('meta：首次启用与心跳时刻可写可读、跨重启保留', async () => {
  const dir = await tempDir('notify-store-')
  try {
    let real = await bootRealDomain(dir.path)
    let store = createNotifyStore(real.facility)
    await store.open()
    assert.equal(store.meta(), undefined, '首次启用没有 meta')
    await store.putMeta({ first_enabled_at: '2026-10-31T00:00:00.000Z', last_heartbeat_at: '2026-10-31T00:00:00.000Z' })
    await store.putMeta({ first_enabled_at: '2026-10-31T00:00:00.000Z', last_heartbeat_at: '2026-10-31T00:01:00.000Z' })
    await store.close()
    await real.dispose()
    real = await bootRealDomain(dir.path)
    store = createNotifyStore(real.facility)
    await store.open()
    assert.equal(store.meta()?.last_heartbeat_at, '2026-10-31T00:01:00.000Z')
    await store.close()
    await real.dispose()
  } finally {
    await dir.cleanup()
  }
})

test('保留规则：已结束且早于 30 天的删（不论已读未读）；超上限从最旧的已结束删起；未结束的不删', async () => {
  const now = Date.parse('2026-12-31T00:00:00.000Z')
  const day = 86_400_000
  const at = (daysAgo: number): string => new Date(now - daysAgo * day).toISOString()
  const oldReadClosed = record({ source_key: 'a', opened_at: at(40), closed_at: at(39), read_at: at(39) })
  const oldUnreadClosed = record({ source_key: 'b', opened_at: at(40), closed_at: at(39) })
  const oldOpen = record({ source_key: 'c', opened_at: at(40) })
  const recentClosed = record({ source_key: 'd', opened_at: at(2), closed_at: at(1) })
  const victims = retentionVictims([oldReadClosed, oldUnreadClosed, oldOpen, recentClosed], now)
  assert.deepEqual([...victims].sort(), [oldReadClosed.id, oldUnreadClosed.id].sort())

  // 上限：4 条都较新、上限 2 → 先删最旧的已结束；未结束的即使最旧也不删。
  const r1 = record({ source_key: 'e', opened_at: at(5) })
  const r2 = record({ source_key: 'f', opened_at: at(4), closed_at: at(4) })
  const r3 = record({ source_key: 'g', opened_at: at(3), closed_at: at(3) })
  const r4 = record({ source_key: 'h', opened_at: at(2), closed_at: at(2) })
  assert.deepEqual([...retentionVictims([r1, r2, r3, r4], now, { cap: 2 })].sort(), [r2.id, r3.id].sort())
  assert.deepEqual([...retentionVictims([r1, r2], now, { cap: 0 })], [r2.id], '全部未结束时宁可超上限也不删')

  const dir = await tempDir('notify-store-')
  try {
    const real = await bootRealDomain(dir.path)
    const store = createNotifyStore(real.facility)
    await store.open()
    for (const r of [oldReadClosed, oldUnreadClosed, oldOpen, recentClosed]) await store.putFirst(r)
    assert.equal(await store.remove(victims), 2)
    assert.deepEqual(store.notifications().map(r => r.source_key).sort(), ['c', 'd'])
    await store.close()
    await real.dispose()
  } finally {
    await dir.cleanup()
  }
})

test('未打开时读写一律结构化失败，不静默返回空', async () => {
  const store = createNotifyStore({ open: () => Promise.resolve({}) })
  assert.throws(() => store.notifications(), /store is not open/)
  await assert.rejects(store.putFirst(record()), /store is not open/)
})

test('CODE-006：notifications() 缓存解析结果（没有写入时不重复逐条解析），写入 / 改动 / 删除 / 关闭即失效', async () => {
  const dir = await tempDir('notify-store-')
  try {
    let real = await bootRealDomain(dir.path)
    let store = createNotifyStore(real.facility)
    await store.open()
    const a = record()
    await store.putFirst(a)
    const first = store.notifications()
    assert.equal(store.notifications(), first, '没有写入：命中缓存（同一份解析结果）')
    assert.ok(Object.isFrozen(first), '缓存出去的列表不可被调用方改动')

    const b = record({ source_key: 'waiting_approval:dsp_2' })
    assert.equal(await store.putFirst(b), true)
    assert.deepEqual(store.notifications().map(r => r.id).sort(), [a.id, b.id].sort(), 'putFirst 之后失效')
    assert.equal(await store.putFirst(b), false)

    await store.update(a.id, { read_at: '2026-10-31T00:05:00.000Z', read_via: 'mark' })
    assert.equal(store.notifications().find(r => r.id === a.id)?.read_via, 'mark', 'update 之后失效')

    assert.equal(await store.remove([b.id]), 1)
    assert.deepEqual(store.notifications().map(r => r.id), [a.id], 'remove 之后失效')

    await store.close()
    assert.throws(() => store.notifications(), /store is not open/, '关闭之后不得从缓存读出')
    await real.dispose()

    real = await bootRealDomain(dir.path)
    store = createNotifyStore(real.facility)
    await store.open()
    assert.equal(store.notifications().find(r => r.id === a.id)?.read_via, 'mark', '缓存只在内存：重开读盘一致')
    await store.close()
    await real.dispose()
  } finally {
    await dir.cleanup()
  }
})
