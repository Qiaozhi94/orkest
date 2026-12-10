/**
 * F020 T008（FR-001 / FR-009 / NFR-002 / AC-001）：Watcher 跨宿主重启的行为——三种启动判据（首次启用 / 心跳超过 10 分钟 / 普通重启）、
 * 持续在场跨重启仍是同一次出现、在 → 不在 → 在为第二次出现、启动对账（补 closed_at、补 unconfirmed）、心跳刷新。
 * 「重启」= 关掉记录库与 dsh storage、在同一目录上重开（`support/real-domain.ts`）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { notificationIdOf, occurrenceIdOf } from '../src/schema.ts'
import type { NotificationRecord } from '../src/types.ts'
import { FakeAttention, FakeClock, MINUTE, flaky, focusedPage, item, startWatcher, withStore } from './support/watcher-harness.ts'

test('普通重启（心跳 10 分钟内）：新出现照常投递，持续在场的出现不重投；在 → 不在 → 在为第二次出现', async () => {
  await withStore(async open => {
    let store = await open()
    const clock = new FakeClock()
    const pages = { current: [focusedPage(clock)] }
    const attention = new FakeAttention()
    let w = await startWatcher(store, attention, clock, pages)
    attention.items = [item('waiting_approval:dsp_1')]
    attention.tick()
    await w.idle()
    assert.equal(w.rec.delivered.length, 1)
    assert.equal(w.rec.delivered[0]?.record.delivery, 'in_app')
    assert.match(w.rec.logs.join('\n'), /notify route waiting_approval:dsp_1#1 -> in_app/)
    await w.stop()

    // 重启：同一提醒一直在场 → 同一次出现，不重投。
    store = await open()
    clock.advance(2 * MINUTE)
    const again = new FakeAttention()
    again.items = [item('waiting_approval:dsp_1')]
    w = await startWatcher(store, again, clock, pages)
    assert.equal(w.rec.delivered.length, 0)
    assert.equal(store.notifications().length, 1)

    // 消失 → 结束；再出现 → 第二次出现，照常投递。
    again.items = []
    again.tick()
    await w.idle()
    assert.ok(store.notifications()[0]?.closed_at, '消失即写 closed_at')
    again.items = [item('waiting_approval:dsp_1')]
    again.tick()
    await w.idle()
    const seqs = store.notifications().map(r => r.seq).sort()
    assert.deepEqual(seqs, [1, 2])
    assert.equal(w.rec.delivered.length, 1)
    assert.equal(w.rec.delivered[0]?.record.seq, 2)
    await w.stop()
  })
})

test('心跳间隔超过 10 分钟（重新启用 / 长时间停机）：启动时在场且没有未结束出现的提醒记基线', async () => {
  await withStore(async open => {
    let store = await open()
    const clock = new FakeClock()
    const pages = { current: [focusedPage(clock)] }
    let w = await startWatcher(store, new FakeAttention(), clock, pages)
    await w.stop()
    store = await open()
    clock.advance(11 * MINUTE)
    const attention = new FakeAttention()
    attention.items = [item('failed:dsp_9', { code: 'failed' })]
    w = await startWatcher(store, attention, clock, pages)
    assert.equal(store.notifications()[0]?.delivery, 'baseline')
    assert.equal(w.rec.delivered.length, 0)
    await w.stop()
  })
})

test('心跳在运行期间每 60 秒刷新；10 分钟内的重启不走基线', async () => {
  await withStore(async open => {
    let store = await open()
    const clock = new FakeClock()
    const pages = { current: [focusedPage(clock)] }
    let w = await startWatcher(store, new FakeAttention(), clock, pages)
    const first = store.meta()?.last_heartbeat_at
    clock.advance(MINUTE)
    await w.idle()
    assert.notEqual(store.meta()?.last_heartbeat_at, first, '心跳刷新')
    clock.advance(20 * MINUTE)
    await w.idle()
    await w.stop()
    store = await open()
    clock.advance(5 * MINUTE)
    const attention = new FakeAttention()
    attention.items = [item('waiting_approval:dsp_5')]
    w = await startWatcher(store, attention, clock, pages)
    assert.equal(w.rec.delivered.length, 1, '最近一次心跳在 5 分钟前：普通重启，照常投递')
    await w.stop()
  })
})

test('启动对账：停机期间消失的出现补 closed_at；已投递但未确认的补 unconfirmed', async () => {
  await withStore(async open => {
    let store = await open()
    const clock = new FakeClock()
    const pages = { current: [focusedPage(clock)] }
    const attention = new FakeAttention()
    let w = await startWatcher(store, attention, clock, pages)
    attention.items = [item('waiting_approval:dsp_1'), item('failed:dsp_2', { code: 'failed' })]
    attention.tick()
    await w.idle()
    assert.equal(w.rec.delivered.length, 2)
    await w.stop()

    store = await open()
    clock.advance(MINUTE)
    const after = new FakeAttention()
    after.items = [item('failed:dsp_2', { code: 'failed' })]
    w = await startWatcher(store, after, clock, pages)
    const byKey = new Map(store.notifications().map(r => [r.source_key, r]))
    assert.ok(byKey.get('waiting_approval:dsp_1')?.closed_at, '停机期间消失 → 补 closed_at')
    assert.equal(byKey.get('failed:dsp_2')?.closed_at, undefined)
    for (const r of byKey.values()) assert.equal(r.ack_result, 'unconfirmed')
    assert.match(byKey.get('failed:dsp_2')?.ack_reason ?? '', /宿主重启/)
    await w.stop()
  })
})

/** 一条已结束且早于 30 天的旧记录（保留清理应删掉它）。 */
function expired(): NotificationRecord {
  const occurrence = occurrenceIdOf('failed:dsp_old', 1)
  return {
    occurrence_id: occurrence, id: notificationIdOf(occurrence), source_key: 'failed:dsp_old', seq: 1, code: 'failed', kind: 'problem',
    room_id: 'rom_1', ref: { kind: 'dispatch', id: 'dsp_old' }, summary: '执行失败', opened_at: '2026-09-01T00:00:00.000Z',
    created_at: '2026-09-01T00:00:00.000Z', closed_at: '2026-09-01T01:00:00.000Z', delivery: 'baseline', delivery_reason: '启用前已在场，只记基线',
  }
}

test('F020-CODE-002：首次启用、第一拍 current() 抛错一次 → 下一拍重跑启动：仍记基线、写 meta，心跳与清理照常', async () => {
  await withStore(async open => {
    const store = await open()
    await store.putFirst(expired())
    const clock = new FakeClock()
    const attention = new FakeAttention()
    attention.items = [item('waiting_approval:dsp_1')]
    attention.failCurrent = 1
    const w = await startWatcher(store, attention, clock, { current: [focusedPage(clock)] })
    assert.match(w.rec.warns.join('\n'), /Core 未就绪/, '启动失败写 warn')
    assert.equal(store.meta(), undefined)

    attention.tick()
    await w.idle()
    const byKey = new Map(store.notifications().map(r => [r.source_key, r]))
    assert.equal(byKey.get('waiting_approval:dsp_1')?.delivery, 'baseline', '启用前已在场的仍只记基线，不按新出现投递')
    assert.equal(w.rec.delivered.length, 0)
    assert.equal(byKey.has('failed:dsp_old'), false, '保留清理照常运行')
    const first = store.meta()?.last_heartbeat_at
    assert.ok(first, '写 meta')
    clock.advance(MINUTE)
    await w.idle()
    assert.notEqual(store.meta()?.last_heartbeat_at, first, '心跳照常刷新')
    await w.stop()
  })
})

test('F020-CODE-002：普通重启、启动对账第一次 update 抛 EIO → 下一拍重跑启动：k 消失补 closed_at，再出现取 seq 2 照常投递', async () => {
  await withStore(async open => {
    let store = await open()
    const clock = new FakeClock()
    const pages = { current: [focusedPage(clock)] }
    const attention = new FakeAttention()
    let w = await startWatcher(store, attention, clock, pages)
    attention.items = [item('waiting_approval:dsp_1')]
    attention.tick()
    await w.idle()
    assert.equal(w.rec.delivered.length, 1, 'k#1 已投递、未确认')
    await w.stop()

    store = flaky(await open(), 'update', 1)
    clock.advance(MINUTE)
    const again = new FakeAttention()
    again.items = [item('waiting_approval:dsp_1')]
    w = await startWatcher(store, again, clock, pages)
    assert.match(w.rec.warns.join('\n'), /EIO/, '启动失败写 warn')

    again.items = []
    again.tick()
    await w.idle()
    assert.ok(store.notifications().find(r => r.seq === 1)?.closed_at, 'k 消失即写 closed_at')
    again.items = [item('waiting_approval:dsp_1')]
    again.tick()
    await w.idle()
    assert.deepEqual(store.notifications().map(r => r.seq).sort(), [1, 2])
    assert.equal(w.rec.delivered.length, 1, '第二次出现照常投递')
    assert.equal(w.rec.delivered[0]?.record.seq, 2)
    await w.stop()
  })
})

test('F020-CODE-002：索引与盘上不一致（同一次出现已在记录库里）→ 重建索引并 warn，按正确序号补上这次出现', async () => {
  await withStore(async open => {
    const store = await open()
    const clock = new FakeClock()
    const attention = new FakeAttention()
    const w = await startWatcher(store, attention, clock, { current: [focusedPage(clock)] })
    // 绕过 Watcher 直接落一条 k#1（已结束）：Watcher 的索引不知道它。
    const occurrence = occurrenceIdOf('waiting_approval:dsp_1', 1)
    const at = new Date(clock.now).toISOString()
    const stale: NotificationRecord = {
      ...expired(), occurrence_id: occurrence, id: notificationIdOf(occurrence), source_key: 'waiting_approval:dsp_1', code: 'waiting_approval',
      kind: 'approval', opened_at: at, created_at: at, closed_at: at,
    }
    await store.putFirst(stale)
    attention.items = [item('waiting_approval:dsp_1')]
    attention.tick()
    await w.idle()
    assert.match(w.rec.warns.join('\n'), /waiting_approval:dsp_1#1 已在记录库里.*重建索引/, '不静默')
    assert.deepEqual(store.notifications().map(r => r.seq).sort(), [1, 2])
    assert.equal(w.rec.delivered.length, 1)
    assert.equal(w.rec.delivered[0]?.record.seq, 2)
    assert.deepEqual(w.rec.delivered[0]?.mergedIds, [w.rec.delivered[0]?.record.id])
    await w.stop()
  })
})

test('F020-CODE-002 遗留：运行期间心跳写入失败一次，定时链不断——下一个 60 秒照常刷新心跳', async () => {
  await withStore(async open => {
    const raw = await open()
    // 带开关的包装：启动之后才让心跳写入失败一次。
    const control = { failNext: 0 }
    const store = new Proxy(raw, {
      get(target, prop, receiver) {
        if (prop === 'putMeta') {
          return async (...args: Parameters<typeof raw.putMeta>) => {
            if (control.failNext > 0) { control.failNext -= 1; throw Object.assign(new Error('EIO: i/o error, write'), { code: 'EIO' }) }
            return target.putMeta(...args)
          }
        }
        const value: unknown = Reflect.get(target, prop, receiver)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    const clock = new FakeClock()
    const w = await startWatcher(store, new FakeAttention(), clock, { current: [focusedPage(clock)] })
    const first = raw.meta()?.last_heartbeat_at
    control.failNext = 1
    clock.advance(MINUTE)
    await w.idle()
    assert.equal(raw.meta()?.last_heartbeat_at, first, '失败那一拍没有刷新')
    assert.match(w.rec.warns.join('\n'), /EIO/u, '失败写一行 warn')
    clock.advance(MINUTE)
    await w.idle()
    assert.notEqual(raw.meta()?.last_heartbeat_at, first, '下一个 60 秒照常刷新：定时链没断')
    await w.stop()
  })
})

test('F020-CODE-010：停机超过 10 分钟后启动、基线那一拍已成功而心跳写入持续失败 → 之后的新提醒照判定表投递，不被一直记成基线', async () => {
  await withStore(async open => {
    let raw = await open()
    const clock = new FakeClock()
    const pages = { current: [focusedPage(clock)] }
    let w = await startWatcher(raw, new FakeAttention(), clock, pages)
    await w.stop()
    raw = await open()
    clock.advance(11 * MINUTE)
    // 心跳（putMeta）此后一直失败：修复前启动尾部失败 → started 不置真 → 每拍重跑 tick(true)。
    const store = flaky(raw, 'putMeta', Number.POSITIVE_INFINITY)
    const attention = new FakeAttention()
    attention.items = [item('waiting_approval:dsp_old')]
    w = await startWatcher(store, attention, clock, pages)
    assert.equal(raw.notifications().find(r => r.source_key === 'waiting_approval:dsp_old')?.delivery, 'baseline', '启动时已在场的记基线')
    attention.items = [item('waiting_approval:dsp_old'), item('failed:dsp_new', { code: 'failed', ref: { kind: 'dispatch', id: 'dsp_new' } })]
    attention.tick()
    await w.idle()
    assert.equal(raw.notifications().find(r => r.source_key === 'failed:dsp_new')?.delivery, 'in_app', '启动之后新出现的照判定表投递')
    assert.equal(w.rec.delivered.length, 1)
    await w.stop()
  })
})
