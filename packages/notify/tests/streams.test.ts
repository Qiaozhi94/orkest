/**
 * F020 T009（IR-003 / IR-004 / AC-010）：Remote `orkestNotify` 背后的 hub——在场表、投递流、收件箱流、标已读与送达确认。
 *
 * Remote 门面（带装饰器，只进构建产物）只做委派，这里按源码直接驱动 hub；门面本身与插件装配见 `plugin-wiring.test.ts`。
 * 「连接」用真实 Cordis fiber 的 ctx 表示，fiber 释放 = 连接断开；记录库是真实 dsh storage。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { Clock } from '../src/client/clock.ts'
import { createPresenceReporter } from '../src/client/presence-reporter.ts'
import { desktopNotice } from '../src/desktop-copy.ts'
import { ACTIVE_WINDOW_MS, plan } from '../src/planner.ts'
import { createPresence } from '../src/presence.ts'
import { DEFAULT_SETTINGS } from '../src/types.ts'
import type { DeliveryPush, InboxView } from '../src/types.ts'
import { fakeClock } from './support/fake-clock.ts'
import { peerOf, reader, record, report, tick, withHub } from './support/hub-harness.ts'

const ok = (v: InboxView | 'timeout' | 'done'): Extract<InboxView, { ok: true }> => {
  assert.ok(typeof v === 'object' && v.ok, `应是可用的收件箱视图：${JSON.stringify(v)}`)
  return v
}

test('在场：页面只在开着投递流时算在线；连接释放即删除，并结束它的流', async () => {
  await withHub(async ({ hub, root }) => {
    const peer = await peerOf(root, 'peer_a')
    assert.deepEqual(hub.presence(peer, report('page_one')), { ok: true })
    assert.equal(hub.pages().length, 0, '上报了在场但没开投递流：送不到，不算在线')
    const ac = new AbortController()
    const stream = reader(hub.deliveries(peer, { pageId: 'page_one' }, ac.signal))
    const first = stream.next(1000)
    await tick()
    assert.deepEqual(hub.pages().map(p => p.pageId), ['peer_a/page_one'])
    assert.equal(hub.pages()[0]?.focused, true)
    await peer.release()
    assert.equal(hub.pages().length, 0, '连接释放 → 离线')
    assert.equal(await first, 'done', '连接释放 → 该连接的投递流结束')
    assert.deepEqual(hub.presence(peer, report('page_one')), { ok: true }, '已释放的连接再上报：不报错')
    assert.equal(hub.pages().length, 0, '……但不再记录（连接已不在）')
  })
})

test('在场：投递流结束（页面关掉 / 取消订阅）即离线；字段不合法的上报丢弃并 warn，旧状态不变', async () => {
  await withHub(async ({ hub, root, warns }) => {
    const peer = await peerOf(root, 'peer_a')
    const ac = new AbortController()
    const stream = reader(hub.deliveries(peer, { pageId: 'page_one' }, ac.signal))
    void stream.next(20)
    hub.presence(peer, report('page_one', { desktop: 'denied' }))
    await tick()
    const bad = hub.presence(peer, { ...report('page_one'), desktop: 'maybe', focused: 'yes' })
    assert.equal(bad.ok, false)
    assert.equal(bad.ok === false && bad.code, 'invalid_input')
    assert.equal(warns.length, 1, '丢弃时写一行 warn')
    assert.equal(hub.pages()[0]?.desktop, 'denied', '旧状态不受影响')
    assert.equal(hub.presence(peer, { ...report('x'), pageId: '../etc' }).ok, false, 'pageId 只认安全字符')
    ac.abort()
    await tick()
    assert.equal(hub.pages().length, 0)
  })
})

test('在场（推翻原前提的回归）：同一 peer 的两个页面各自在线——关掉一个页面的投递流，另一个仍在线', async () => {
  // dsh 0.2.1 下所有标签页是同一个 operator peer（design §0）：在场键若退回 peer.id、或删行时按 peer 删，这条即红。
  await withHub(async ({ hub, root }) => {
    const peer = await peerOf(root, 'peer_a')
    const one = new AbortController()
    const two = new AbortController()
    void reader(hub.deliveries(peer, { pageId: 'page_one' }, one.signal)).next(50)
    void reader(hub.deliveries(peer, { pageId: 'page_two' }, two.signal)).next(50)
    hub.presence(peer, report('page_one', { focused: true }))
    hub.presence(peer, report('page_two', { focused: false }))
    await tick()
    assert.deepEqual(hub.pages().map(p => p.pageId).sort(), ['peer_a/page_one', 'peer_a/page_two'])
    assert.deepEqual(hub.pages().map(p => [p.pageId, p.focused]).sort(), [['peer_a/page_one', true], ['peer_a/page_two', false]], '各页的聚焦状态互不串台')
    one.abort()
    await tick()
    assert.deepEqual(hub.pages().map(p => p.pageId), ['peer_a/page_two'], '关掉 page_one 不影响 page_two')
    two.abort()
    await tick()
    assert.equal(hub.pages().length, 0)
  })
})

test('在场（推翻原前提的回归）：同一 pageId 开两条投递流（重连交叠）——结束一条仍在线，两条都结束才离线', async () => {
  // 锁住按流计数：把计数改成布尔（「有流」）后，结束任意一条就会误判离线，这条即红。
  await withHub(async ({ hub, root }) => {
    const peer = await peerOf(root, 'peer_a')
    const old = new AbortController()
    const fresh = new AbortController()
    void reader(hub.deliveries(peer, { pageId: 'page_one' }, old.signal)).next(50)
    hub.presence(peer, report('page_one'))
    void reader(hub.deliveries(peer, { pageId: 'page_one' }, fresh.signal)).next(50)
    await tick()
    assert.deepEqual(hub.pages().map(p => p.pageId), ['peer_a/page_one'])
    old.abort()
    await tick()
    assert.deepEqual(hub.pages().map(p => p.pageId), ['peer_a/page_one'], '旧连接的流结束、新流仍在：仍在线')
    fresh.abort()
    await tick()
    assert.equal(hub.pages().length, 0, '两条都结束才离线')
  })
})

test('投递流：只推给目标页面；页内带 summary，桌面正文按提醒码且附合并计数', async () => {
  await withHub(async ({ hub, root }) => {
    const peer = await peerOf(root, 'peer_a')
    const ac = new AbortController()
    const one = reader(hub.deliveries(peer, { pageId: 'page_one' }, ac.signal))
    const two = reader(hub.deliveries(peer, { pageId: 'page_two' }, ac.signal))
    const pendingOne = one.next(300)
    const pendingTwo = two.next(100)
    await tick()
    const inApp = record('waiting_approval:dsp_1', { delivered_to: 'peer_a/page_one' })
    hub.deliver(inApp, [inApp.id])
    const got = await pendingOne as DeliveryPush
    assert.deepEqual(got, {
      id: inApp.id, channel: 'in_app', title: '任务一', body: inApp.summary, summary: inApp.summary, kind: 'approval', code: 'waiting_approval',
      target: { roomId: 'rom_1', taskId: 'tsk_1', ref: { kind: 'dispatch', id: 'dsp_1' } }, mergedIds: [inApp.id],
    })
    assert.equal(await pendingTwo, 'timeout', '别的页面收不到')

    const desk = record('waiting_approval:dsp_2', { delivery: 'desktop', delivered_to: 'peer_a/page_two', delivery_reason: '没有页面聚焦，桌面' })
    hub.deliver(desk, ['ntf_aaaaaaaaaaaaaaaaaaaaaaaa', 'ntf_bbbbbbbbbbbbbbbbbbbbbbbb', desk.id])
    const pushed = await two.next(300) as DeliveryPush
    const notice = desktopNotice(desk, { detail: 'minimal', others: 2 })
    assert.equal(pushed.channel, 'desktop')
    assert.equal(pushed.title, 'Orkest')
    assert.equal(pushed.body, notice.body)
    assert.match(pushed.body, /另有 2 条/u)
    assert.ok(!pushed.body.includes('rm -rf'), '桌面正文不含 summary')
    assert.equal(pushed.tag, 'orkest-room-rom_1')
    assert.equal(pushed.mergedIds.length, 3)
    ac.abort()
  })
})

test('投递流与收件箱流：随 abort 结束，也随插件关闭（hub.close）结束', async () => {
  await withHub(async ({ hub, root }) => {
    const peer = await peerOf(root, 'peer_a')
    const ac = new AbortController()
    const d1 = reader(hub.deliveries(peer, { pageId: 'page_one' }, ac.signal))
    const i1 = reader(hub.inbox(peer, { pageId: 'page_one' }, ac.signal))
    ok(await i1.next())
    const pendingD1 = d1.next(1000)
    const pendingI1 = i1.next(1000)
    await tick()
    ac.abort()
    assert.equal(await pendingD1, 'done')
    assert.equal(await pendingI1, 'done')

    const d2 = reader(hub.deliveries(peer, { pageId: 'page_one' }))
    const i2 = reader(hub.inbox(peer, { pageId: 'page_one' }))
    ok(await i2.next())
    const pendingD2 = d2.next(1000)
    const pendingI2 = i2.next(1000)
    await tick()
    hub.close()
    assert.equal(await pendingD2, 'done', '没有调用方信号的流也随关闭结束')
    assert.equal(await pendingI2, 'done')
    assert.equal(await reader(hub.inbox(peer, { pageId: 'page_one' })).next(200), 'done', '关闭之后新开的流立即结束')
  })
})

test('收件箱流：先推一次；本 domain 变化与 Attention 变化都推；渠道状态取本页面；Core 未就绪照实标出', async () => {
  await withHub(async ({ hub, store, root, attention }) => {
    const peer = await peerOf(root, 'peer_a')
    hub.presence(peer, report('page_one', { desktop: 'insecure' }))
    const ac = new AbortController()
    const inbox = reader(hub.inbox(peer, { pageId: 'page_one' }, ac.signal))
    const first = ok(await inbox.next())
    assert.deepEqual(first.items, [])
    assert.equal(first.unreadCount, 0)
    assert.deepEqual(first.channels, { inApp: true, desktop: true, desktopState: 'insecure' })
    assert.equal(first.core, 'ready')

    const r = record('waiting_approval:dsp_1')
    await store.putFirst(r)
    const second = ok(await inbox.next())
    assert.equal(second.unreadCount, 1)
    assert.equal(second.items[0]?.id, r.id)
    assert.equal(second.items[0]?.unread, true)
    assert.equal(second.items[0]?.requiresAction, true)
    assert.deepEqual(second.items[0]?.target, { roomId: 'rom_1', taskId: 'tsk_1', ref: { kind: 'dispatch', id: 'dsp_1' } })

    assert.equal(await inbox.next(100), 'timeout', '没有变化就不推')
    attention.ready = false
    attention.tick()
    const third = ok(await inbox.next())
    assert.equal(third.core, 'not_ready', 'Attention 变化也推；Core 读不出 → not_ready（记录照常列出）')
    assert.equal(third.items.length, 1)
    ac.abort()
  })
})

test('markRead：幂等；未知 id 明确报 notification_not_found 且不影响其它条目；基线 / 类型已关闭的忽略', async () => {
  await withHub(async ({ hub, store }) => {
    const a = record('waiting_approval:dsp_1')
    const base = record('waiting_approval:dsp_2', { delivery: 'baseline', delivery_reason: '启用前已在场，只记基线' })
    const off = record('waiting_approval:dsp_3', { delivery: 'disabled', delivery_reason: '该通知类型已关闭' })
    for (const r of [a, base, off]) await store.putFirst(r)

    assert.deepEqual(await hub.markRead({ ids: [a.id], via: 'open' }), { ok: true, marked: [a.id] })
    const readAt = store.notification(a.id)?.read_at
    assert.ok(readAt !== undefined)
    assert.equal(store.notification(a.id)?.read_via, 'open')
    assert.deepEqual(await hub.markRead({ ids: [a.id], via: 'mark' }), { ok: true, marked: [] }, '已读再标：幂等')
    assert.equal(store.notification(a.id)?.read_at, readAt, '阅读时间与方式不变')
    assert.equal(store.notification(a.id)?.read_via, 'open')

    assert.deepEqual(await hub.markRead({ ids: [base.id, off.id], via: 'mark' }), { ok: true, marked: [] })
    assert.equal(store.notification(base.id)?.read_at, undefined, '基线不参与阅读')
    assert.equal(store.notification(off.id)?.read_at, undefined, '类型已关闭不参与阅读')

    const b = record('waiting_input:dsp_4', { code: 'waiting_input' })
    await store.putFirst(b)
    const missing = await hub.markRead({ ids: ['ntf_000000000000000000000000', b.id], via: 'open' })
    assert.equal(missing.ok, false)
    assert.equal(missing.ok === false && missing.code, 'notification_not_found')
    assert.deepEqual(missing.ok === false && missing.missing, ['ntf_000000000000000000000000'])
    assert.deepEqual(missing.ok === false && missing.marked, [b.id], '其余存在的 id 照常标已读')
    assert.ok(store.notification(b.id)?.read_at !== undefined)
    assert.equal(store.notification(b.id)?.closed_at, undefined, '阅读不改需处理')

    assert.equal((await hub.markRead({ ids: 'x', via: 'open' })).ok, false)
    assert.equal((await hub.markRead({ ids: [a.id], via: 'viewing' })).ok, false, "via 只收 'open' / 'mark'")
  })
})

test('markAllRead：只改未读口径内的行', async () => {
  await withHub(async ({ hub, store }) => {
    const a = record('waiting_approval:dsp_1')
    const b = record('waiting_approval:dsp_2', { read_at: '2026-10-31T00:00:01.000Z', read_via: 'viewing', delivery: 'viewing' })
    const base = record('waiting_approval:dsp_3', { delivery: 'baseline' })
    const c = record('failed:dsp_4', { code: 'failed', kind: 'problem', closed_at: '2026-10-31T00:01:00.000Z', delivery: 'unreachable' })
    for (const r of [a, b, base, c]) await store.putFirst(r)
    const result = await hub.markAllRead()
    assert.equal(result.ok, true)
    assert.deepEqual(result.ok && [...result.marked].sort(), [a.id, c.id].sort())
    assert.equal(store.notification(b.id)?.read_via, 'viewing', '已读的不动')
    assert.equal(store.notification(base.id)?.read_at, undefined)
    assert.equal(store.notification(a.id)?.read_via, 'mark')
    assert.equal(store.notification(a.id)?.closed_at, undefined, '全部标为已读不改需处理')
  })
})

test('ack：只写 ack_*、不改 delivery；已确认过幂等；未知 id 与未投递的记录明确拒绝', async () => {
  await withHub(async ({ hub, store, root }) => {
    const desk = record('waiting_approval:dsp_1', { delivery: 'desktop', delivered_to: 'peer_a/page_one' })
    const late = record('waiting_approval:dsp_2', { ack_result: 'unconfirmed', ack_reason: '5 秒内页面未确认显示' })
    const none = record('waiting_approval:dsp_3', { delivery: 'unreachable' })
    for (const r of [desk, late, none]) await store.putFirst(r)
    const peer = await peerOf(root, 'peer_a')
    const ac = new AbortController()
    void reader(hub.deliveries(peer, { pageId: 'page_one' }, ac.signal)).next(20)
    hub.presence(peer, report('page_one'))
    await tick()

    assert.deepEqual(await hub.ack({ id: desk.id, result: 'failed', reason: 'Notification 构造抛错' }), { ok: true, written: true })
    const after = store.notification(desk.id)
    assert.equal(after?.delivery, 'desktop', '不改投递去向')
    assert.equal(after?.delivered_to, 'peer_a/page_one')
    assert.equal(after?.ack_result, 'failed')
    assert.equal(after?.ack_reason, 'Notification 构造抛错')
    assert.ok(after?.ack_at !== undefined)
    assert.equal(after?.read_at, undefined, '确认送达不是阅读')
    assert.equal(hub.pages()[0]?.desktop, 'unsupported', '桌面构造失败：该页之后不再被选来发桌面')

    assert.deepEqual(await hub.ack({ id: desk.id, result: 'shown' }), { ok: true, written: false }, '已确认过：不再写')
    assert.equal(store.notification(desk.id)?.ack_result, 'failed')

    assert.deepEqual(await hub.ack({ id: late.id, result: 'shown' }), { ok: true, written: true }, '超时补记 unconfirmed 之后到达的确认照实写')
    assert.equal(store.notification(late.id)?.ack_result, 'shown')

    const unknown = await hub.ack({ id: 'ntf_000000000000000000000000', result: 'shown' })
    assert.equal(unknown.ok === false && unknown.code, 'notification_not_found')
    const notDelivered = await hub.ack({ id: none.id, result: 'shown' })
    assert.equal(notDelivered.ok === false && notDelivered.code, 'not_delivered')
    assert.equal((await hub.ack({ id: desk.id, result: 'unconfirmed' })).ok, false, "result 只收 'shown' / 'failed'")
    ac.abort()
  })
})

test('并发写同一条记录不丢字段：结束（Watcher）与标已读（页面）同时到达，两者都落盘', async () => {
  await withHub(async ({ hub, store }) => {
    const r = record('waiting_approval:dsp_1')
    await store.putFirst(r)
    await Promise.all([store.update(r.id, { closed_at: '2026-10-31T00:02:00.000Z' }), hub.markRead({ ids: [r.id], via: 'open' })])
    const after = store.notification(r.id)
    assert.equal(after?.closed_at, '2026-10-31T00:02:00.000Z')
    assert.equal(after?.read_via, 'open')
  })
})

test('未就绪与失败：记录库没交给 hub 前调用返回 not_ready、收件箱流等待；打开失败时收件箱推一次不可用原因', async () => {
  const { createHub } = await import('../src/hub.ts')
  const { BroadcastAttention } = await import('./support/hub-harness.ts')
  const { DEFAULT_SETTINGS } = await import('../src/types.ts')
  const hub = createHub({ attention: new BroadcastAttention(), settings: () => DEFAULT_SETTINGS, log: { info: () => undefined, warn: () => undefined } })
  try {
    const call = await hub.markAllRead()
    assert.equal(call.ok === false && call.code, 'not_ready')
    const inbox = reader(hub.inbox(undefined, { pageId: 'page_one' }))
    assert.equal(await inbox.next(100), 'timeout', '加载中：不推空收件箱')
    hub.fail('存储域打不开：磁盘满')
    const view = await inbox.next()
    assert.ok(typeof view === 'object' && !view.ok)
    assert.equal(typeof view === 'object' && !view.ok && view.message, '存储域打不开：磁盘满')
  } finally {
    hub.close()
  }
})

// ── F020-CODE-003：「活跃」不得跨浏览器 / 宿主两个时钟比较 ──

/** 一条时间线上的宿主时钟 + 偏了 `skewMs` 的浏览器时钟（定时器共用：心跳与宿主同步推进）。 */
function crossClock(skewMs: number) {
  const host = fakeClock(1_800_000_000_000)
  const browser: Clock = { now: () => host.now() + skewMs, setTimeout: (fn, ms) => host.setTimeout(fn, ms), clearTimeout: h => { host.clearTimeout(h) } }
  const warns: string[] = []
  const presence = createPresence({ log: { info: () => undefined, warn: m => { warns.push(m) } }, now: host.now })
  const peer = { id: 'peer_a' }
  presence.attach(peer, 'page_one', () => undefined)
  const env = { visible: () => true, hasFocus: () => true, desktop: () => 'granted' as const, viewing: () => ({ roomId: 'room_a' }) }
  const reporter = createPresenceReporter({ pageId: 'page_one', env, clock: browser, send: r => presence.report(peer, r) })
  const delivery = (): string => plan({ id: 'ntf_1', roomId: 'room_a', kind: 'approval' }, presence.pages(), DEFAULT_SETTINGS, host.now(), new Map()).plan.delivery
  return { host, presence, peer, reporter, delivery, warns }
}

for (const [label, skew] of [['快 10 分钟', 10 * 60_000], ['慢 10 分钟', -10 * 60_000], ['与宿主一致', 0]] as const) {
  test(`在场（CODE-003）：浏览器时钟${label}——刚操作过判活跃（正在查看）；之后只有心跳，6 分钟后判闲置（页内）`, () => {
    const { host, reporter, delivery } = crossClock(skew)
    reporter.start()
    assert.equal(delivery(), 'viewing', '刚有过操作：聚焦 ∧ 活跃 ∧ 正看着该 Room')
    host.advance(ACTIVE_WINDOW_MS - 30_000)
    assert.equal(delivery(), 'viewing', '闲置不到 3 分钟：仍活跃')
    host.advance(6 * 60_000 - (ACTIVE_WINDOW_MS - 30_000))
    assert.equal(delivery(), 'in_app', '6 分钟没有操作（期间只有 30 秒心跳）：闲置，不算正在查看')
    reporter.activity()
    host.advance(10_000) // 操作按 10 秒节流：最迟在窗口末尾报出
    assert.equal(delivery(), 'viewing', '用户回来操作：重新活跃')
    reporter.dispose()
  })
}

test('在场（CODE-003）：idleMs 为负或不合法时丢弃该次上报并 warn，旧状态不变', () => {
  const { presence, peer, warns } = crossClock(0)
  assert.deepEqual(presence.report(peer, report('page_one', { idleMs: 1000 })), { ok: true })
  const before = presence.state('peer_a/page_one')
  for (const idleMs of [-1, Number.NaN, Number.POSITIVE_INFINITY, '5'] as const) {
    const out = presence.report(peer, { ...report('page_one', { focused: false }), idleMs })
    assert.equal(out.ok === false && out.code, 'invalid_input', `idleMs=${String(idleMs)} 应被拒`)
  }
  assert.equal(warns.length, 4, '每次丢弃写一行 warn')
  assert.deepEqual(presence.state('peer_a/page_one'), before, '旧状态不变')
})

// ── F020-CODE-006：收件箱流只在内容真的变了时推 ──

test('CODE-006：在场上报只在影响收件箱的字段（桌面能力）变化时通知；心跳、聚焦 / 正在看 / 闲置变化都不通知', () => {
  const { presence, peer } = crossClock(0)
  let fired = 0
  presence.onChange(() => { fired += 1 })
  presence.report(peer, report('page_one', { desktop: 'default' }))
  assert.equal(fired, 1, '首次上报：本页渠道状态从无到有')
  presence.report(peer, report('page_one', { desktop: 'default' }))
  presence.report(peer, report('page_one', { desktop: 'default', idleMs: 30_000 }))
  presence.report(peer, report('page_one', { desktop: 'default', focused: false, visible: false, idleMs: 60_000 }))
  presence.report(peer, report('page_one', { desktop: 'default', viewing: { roomId: 'room_a' } }))
  assert.equal(fired, 1, '心跳与不影响收件箱的字段变化：不通知')
  presence.report(peer, report('page_one', { desktop: 'granted' }))
  assert.equal(fired, 2, '桌面能力变了：通知')
  presence.setDesktop('peer_a/page_one', 'granted')
  assert.equal(fired, 2, 'setDesktop 没改值：不通知')
  presence.setDesktop('peer_a/page_one', 'unsupported')
  assert.equal(fired, 3)
})

test('CODE-006：收件箱流每个订阅者与上次推送比较，内容相同就不推（心跳、Attention 无关变化都不推）', async () => {
  await withHub(async ({ hub, store, root, attention }) => {
    const peer = await peerOf(root, 'peer_a')
    const ac = new AbortController()
    void reader(hub.deliveries(peer, { pageId: 'page_one' }, ac.signal)).next(20)
    hub.presence(peer, report('page_one'))
    const inbox = reader(hub.inbox(peer, { pageId: 'page_one' }, ac.signal))
    ok(await inbox.next())
    hub.presence(peer, report('page_one', { idleMs: 30_000 }))
    hub.presence(peer, report('page_one', { focused: false }))
    assert.equal(await inbox.next(150), 'timeout', '心跳 / 聚焦变化：收件箱内容不变，不推')
    attention.tick()
    assert.equal(await inbox.next(150), 'timeout', 'Attention 变化但收件箱内容不变：不推')
    await store.putFirst(record('waiting_approval:dsp_1'))
    assert.equal(ok(await inbox.next()).unreadCount, 1, '内容变了照常推')
    hub.presence(peer, report('page_one', { desktop: 'denied' }))
    assert.equal(ok(await inbox.next()).channels.desktopState, 'denied', '本页桌面能力变了照常推')
    ac.abort()
  })
})
