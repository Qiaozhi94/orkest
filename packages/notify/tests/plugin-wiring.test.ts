/**
 * F020 T009 / T017：把 `@qiaozhi/orkest-notify` 装在真实 Cordis 上（真实 dsh storage + 替身 `orkestAttention`），经 Remote
 * 门面走一遍：提醒出现 → 记录落盘 → 投递流收到；卸载即结束流、关记录库。
 *
 * 装的是**构建产物** `lib/index.js`：Remote 门面带 TC39 装饰器，Node 的类型擦除跑不了源码（同 core-service 的
 * `plugin-wiring.test.ts`）——测试前需 `npm run build:notify`（verify 已在测试前构建）。调用照网关的做法：在带
 * `invocation` 的派生 Context 上取服务再调方法，方法里读到的 `this.ctx.invocation.peer` 就是这个连接。
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { test } from 'node:test'

import type { Context } from '@deepseek-ai/cordis'

import { createNotifyStore } from '../src/store.ts'
import type { DeliveryPush, InboxView, PresenceReport } from '../src/types.ts'
import { BroadcastAttention, item, peerOf, reader, report } from './support/hub-harness.ts'
import type { FakePeer } from './support/hub-harness.ts'
import { bootRealDomain, tempDir } from './support/real-domain.ts'

const LIB = new URL('../lib/index.js', import.meta.url)

interface RemoteLike {
  readonly typertRemote?: { readonly serviceKey: string; readonly namespace: string }
  presence(input: PresenceReport): Promise<{ ok: boolean }>
  deliveries(input: { pageId: string }, signal?: AbortSignal): AsyncIterable<DeliveryPush>
  inbox(input: { pageId: string }, signal?: AbortSignal): AsyncIterable<InboxView>
  markRead(input: { ids: readonly string[]; via: 'open' | 'mark' }): Promise<{ ok: boolean }>
}

async function waitFor<T>(get: () => T | undefined, what: string): Promise<T> {
  for (let i = 0; i < 300; i++) { const v = get(); if (v !== undefined) return v; await new Promise(r => setTimeout(r, 10)) }
  throw new Error(`等待超时：${what}`)
}

/** 网关的调用方式：在带 invocation 的派生 Context 上取服务。 */
function remoteFor(ctx: Context, peer: FakePeer): RemoteLike {
  return (ctx as unknown as { extend(o: object): { get(name: string): unknown } }).extend({ invocation: { peer } }).get('orkestNotifyRemote') as RemoteLike
}

test('装载：提醒出现 → 记录落盘 → 投递流收到；收件箱同步；卸载即结束流并关记录库', async () => {
  assert.ok(existsSync(LIB), 'notify 未构建：先 npm run build:notify')
  const dir = await tempDir('notify-wiring-')
  const real = await bootRealDomain(dir.path)
  const attention = new BroadcastAttention()
  try {
    const ctx = real.ctx as unknown as Context & { provide(n: string): void; set(n: string, v: unknown): void; get(n: string): unknown }
    ctx.provide('orkestAttention')
    ctx.set('orkestAttention', attention)
    const fiber = real.ctx.plugin(await import(LIB.href), {} as never)
    await fiber
    await waitFor(() => real.ctx.get('orkestNotifyRemote' as never), 'Remote 门面注册')
    const peer = await peerOf(real.ctx, 'peer_a')
    const remote = remoteFor(real.ctx, peer)
    assert.equal(remote.typertRemote?.serviceKey, 'orkestNotifyRemote')
    assert.equal(remote.typertRemote?.namespace, 'orkestNotify')

    const ac = new AbortController()
    const deliveries = reader(remote.deliveries({ pageId: 'page_one' }, ac.signal))
    const inbox = reader(remote.inbox({ pageId: 'page_one' }, ac.signal))
    const pending = deliveries.next(3000)
    assert.deepEqual(await remote.presence(report('page_one', { focused: false, visible: true, desktop: 'granted' })), { ok: true })

    // Watcher 第一拍（Core 就绪）：此时无提醒；心跳写下 meta → 之后的出现不是基线。
    await waitFor(() => attention.subscribers.size >= 2 ? true : undefined, 'Watcher 与收件箱都订阅了 Attention')
    attention.tick()
    const empty = await inbox.next(3000)
    assert.ok(typeof empty === 'object' && empty.ok && empty.items.length === 0)
    let view = await inbox.next(300)
    while (typeof view === 'object') view = await inbox.next(300) // 首拍带来的心跳写入等，排空

    attention.items = [item('waiting_approval:dsp_1')]
    attention.tick()
    const pushed = await pending
    assert.ok(typeof pushed === 'object', `投递流应收到一条：${String(pushed)}`)
    assert.equal(pushed.channel, 'desktop', '页面可见但失焦、已授权 → 桌面')
    assert.equal(pushed.title, 'Orkest')
    assert.equal(pushed.body, '有一条审批等待你处理')
    assert.deepEqual(pushed.target, { roomId: 'rom_1', taskId: 'tsk_1', ref: { kind: 'dispatch', id: 'dsp_1' } })

    let listed: InboxView | 'timeout' | 'done' = await inbox.next(1000)
    while (typeof listed === 'object' && listed.ok && listed.items.length === 0) listed = await inbox.next(1000)
    assert.ok(typeof listed === 'object' && listed.ok)
    assert.equal(listed.items[0]?.id, pushed.id)
    assert.equal(listed.unreadCount, 1)
    assert.deepEqual(await remote.markRead({ ids: [pushed.id], via: 'open' }), { ok: true, marked: [pushed.id] })

    // 卸载：挂着的流全部结束（不靠调用方信号）。
    const waitingDelivery = deliveries.next(3000)
    await fiber.dispose()
    assert.equal(await waitingDelivery, 'done', '卸载即结束投递流')

    // 记录落盘：在同一目录上另开一份记录库读回。
    await real.dispose()
    const again = await bootRealDomain(dir.path)
    try {
      const store = createNotifyStore(again.facility)
      await store.open()
      const saved = store.notification(pushed.id)
      assert.equal(saved?.delivery, 'desktop')
      assert.equal(saved?.delivered_to, 'peer_a/page_one')
      assert.equal(saved?.read_via, 'open')
      await store.close()
    } finally {
      await again.dispose()
    }
  } finally {
    await real.dispose().catch(() => undefined)
    await dir.cleanup()
  }
})
