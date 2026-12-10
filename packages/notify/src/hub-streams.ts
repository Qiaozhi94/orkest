/**
 * F020 T009（IR-003）：两条推送流的源——投递流（只推给本页面）与收件箱流（本 domain 变化 ∪ Attention 变化 ∪ 本页面渠道
 * 状态变化时重算，与本订阅者上一次推出的内容相同则不推）。由 `hub.ts` 以 `abortable(source, signal)` 包好再交给 Remote（静默失效 #25）；源自身也在每个等待点
 * 响应同一个信号，保证收尾（`finally`）真的执行、不留挂着的订阅者。
 */
import { settledOrAborted } from './abortable.ts'
import { pageKeyOf } from './presence.ts'
import type { PeerLike, PresenceTable } from './presence.ts'
import type { Pulse } from './pulse.ts'
import type { SerialStore } from './serial-store.ts'
import type { ChannelState, DeliveryPush, InboxView, NotifySettings } from './types.ts'
import { channelsOf, inboxViewOf } from './views.ts'

/** 一条开着的投递流。 */
export interface Subscriber {
  readonly queue: DeliveryPush[]
  wake?: () => void
  ended: boolean
}

export interface StreamState {
  readonly presence: PresenceTable
  readonly pulse: Pulse
  readonly subscribers: Map<string, Set<Subscriber>>
  /** 记录库交到 hub 手里（或确定打不开）时落定。 */
  readonly ready: Promise<void>
  store(): SerialStore | undefined
  failure(): string | undefined
  settings(): NotifySettings
  /** Core 是否就绪（`orkestAttention.current()` 读得出）。 */
  coreReady(): boolean
}

export async function* deliveriesSource(s: StreamState, peer: PeerLike, pageId: string, stop: AbortSignal): AsyncGenerator<DeliveryPush> {
  if (stop.aborted) return
  const sub: Subscriber = { queue: [], ended: false }
  const end = (): void => { sub.ended = true; sub.wake?.() }
  const detach = s.presence.attach(peer, pageId, end)
  if (detach === undefined) return // 连接已释放
  const key = pageKeyOf(peer.id, pageId)
  const set = s.subscribers.get(key) ?? new Set<Subscriber>()
  set.add(sub)
  s.subscribers.set(key, set)
  stop.addEventListener('abort', end, { once: true })
  try {
    for (;;) {
      while (sub.queue.length > 0) yield sub.queue.shift() as DeliveryPush
      if (sub.ended || stop.aborted) return
      await new Promise<void>(resolve => { sub.wake = resolve })
      sub.wake = undefined
    }
  } finally {
    stop.removeEventListener('abort', end)
    set.delete(sub)
    if (set.size === 0 && s.subscribers.get(key) === set) s.subscribers.delete(key)
    detach()
  }
}

function channelsFor(s: StreamState, key: string): ChannelState {
  return channelsOf(s.settings(), s.presence.state(key))
}

function viewOf(s: StreamState, key: string): InboxView {
  const store = s.store()
  const failure = s.failure()
  if (store === undefined || failure !== undefined) {
    return { ok: false, code: 'unavailable', message: failure ?? '通知记录库未打开', channels: channelsFor(s, key) }
  }
  try {
    return inboxViewOf(store.notifications(), channelsFor(s, key), s.coreReady())
  } catch (error) {
    return { ok: false, code: 'unavailable', message: `通知读取失败：${error instanceof Error ? error.message : String(error)}`, channels: channelsFor(s, key) }
  }
}

export async function* inboxSource(s: StreamState, peer: PeerLike, pageId: string, stop: AbortSignal): AsyncGenerator<InboxView> {
  // 加载中：记录库没交到手之前不推（界面显示骨架），不推空收件箱冒充「暂无通知」。
  if (!await settledOrAborted(s.ready, stop)) return
  const key = pageKeyOf(peer.id, pageId)
  let seen = Number.NaN
  /** 本订阅者上一次推出的内容：节拍合并了全部来源（任一页面的渠道变化、Core 的任何变化），内容没变就不推（CODE-006）。 */
  let lastPushed: string | undefined
  for (;;) {
    if (stop.aborted) return
    const version = s.pulse.version
    if (version !== seen) {
      seen = version
      const view = viewOf(s, key)
      const text = JSON.stringify(view)
      if (text !== lastPushed) {
        lastPushed = text
        yield view
      }
      if (!view.ok && s.failure() !== undefined) return // 记录库打不开：推一次原因即结束，重试 = 重新订阅
      continue
    }
    if (!await s.pulse.wait(seen, stop)) return
  }
}
