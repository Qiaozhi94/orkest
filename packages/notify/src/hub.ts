/**
 * F020 T009（IR-003 / IR-004；design §4 `orkestNotify`、§5「送达确认」「阅读」、§7）：Remote `orkestNotify` 背后的全部逻辑。
 *
 * Remote 门面（`remote.ts`，带装饰器、只进构建产物）只从 `this.ctx.invocation.peer` 取连接再委派到这里；node 测试直接驱动
 * 本模块。持有：在场表（Planner 的输入）、每页面的投递订阅、收件箱节拍（本 domain 写入 ∪ Attention 变化 ∪ 在场变化）。
 *
 * - 推送流按静默失效 #25：调用方信号与插件关闭信号合成一个，`abortable()` 包住；`close()` 结束全部挂着的流。
 * - 标已读只经 `read-state.ts` 的补丁（已读幂等、基线 / 类型已关闭忽略）；未知 id → `notification_not_found`，同一次
 *   调用里其它存在的 id 照常处理（IR-004）。送达确认只写 `ack_*`，从不改 `delivery`（NFR-002 宁漏不重）。
 * - 「读后判定再写」都在记录库写链内做（`serial-store.ts` 的 `mutate`），与 Watcher 的写入互不覆盖。
 */
import { z } from 'zod'

import { abortable, eitherSignal } from './abortable.ts'
import { deliveriesSource, inboxSource } from './hub-streams.ts'
import type { StreamState, Subscriber } from './hub-streams.ts'
import { createPresence, pageInputSchema } from './presence.ts'
import type { PeerLike } from './presence.ts'
import { Pulse } from './pulse.ts'
import { markAllReadIds, markReadPatch } from './read-state.ts'
import { serialStore } from './serial-store.ts'
import type { SerialStore } from './serial-store.ts'
import type { NotifyStore } from './store.ts'
import type { AckResult, DeliveryPush, InboxView, MarkReadResult, NotificationRecord, NotifyRejection, NotifySettings, PageState, PresenceResult } from './types.ts'
import { deliveryPushOf } from './views.ts'
import type { AttentionSource, WatcherLog } from './watcher.ts'

export interface HubDeps {
  readonly attention: AttentionSource
  settings(): NotifySettings
  readonly log: WatcherLog
  now?(): number
}

export interface NotifyHub {
  /** 记录库打开后交给 hub：返回串行写入的包装（Watcher 也用它）。 */
  useStore(raw: NotifyStore): SerialStore
  /** 记录库打不开：收件箱流推一次原因，调用类方法返回 not_ready。 */
  fail(message: string): void
  /** Watcher 的投递出口：推给 `record.delivered_to` 那个页面的投递流。 */
  deliver(record: NotificationRecord, mergedIds: readonly string[]): void
  /** 开着投递流的页面（Planner 的输入）。 */
  pages(): readonly PageState[]
  presence(peer: PeerLike | undefined, raw: unknown): PresenceResult
  deliveries(peer: PeerLike | undefined, input: unknown, signal?: AbortSignal): AsyncIterable<DeliveryPush>
  inbox(peer: PeerLike | undefined, input: unknown, signal?: AbortSignal): AsyncIterable<InboxView>
  markRead(input: unknown): Promise<MarkReadResult>
  markAllRead(): Promise<MarkReadResult>
  ack(input: unknown): Promise<AckResult>
  /** 插件卸载：结束全部流、解除连接绑定。幂等。 */
  close(): void
}

/** 不经网关的进程内调用（没有 `invocation`）共用的连接。 */
export const LOCAL_PEER: PeerLike = { id: 'local' }

const ID = z.string().regex(/^ntf_[0-9a-f]{24}$/u)
const markReadSchema = z.object({ ids: z.array(z.string()).max(2000), via: z.enum(['open', 'mark']) })
const ackSchema = z.object({ id: z.string(), result: z.enum(['shown', 'failed']), reason: z.string().max(500).optional() })

const reject = (code: NotifyRejection['code'], message: string, extra: Partial<NotifyRejection> = {}): NotifyRejection => ({ ok: false, code, message, ...extra })
const NOT_READY = (): NotifyRejection => reject('not_ready', '通知插件尚未就绪（记录库未打开或插件正在启动）')
const issuesOf = (error: z.ZodError): string => error.issues.map(i => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')

export function createHub(deps: HubDeps): NotifyHub {
  const now = deps.now ?? Date.now
  const controller = new AbortController()
  const pulse = new Pulse()
  const presence = createPresence({ log: deps.log, now })
  presence.onChange(() => { pulse.fire() })
  const subscribers = new Map<string, Set<Subscriber>>()
  let store: SerialStore | undefined
  let failure: string | undefined
  let settle: () => void = () => undefined
  const ready = new Promise<void>(resolve => { settle = resolve })

  const state: StreamState = {
    presence, pulse, subscribers, ready,
    store: () => store, failure: () => failure, settings: () => deps.settings(),
    coreReady: () => { try { deps.attention.current(); return true } catch { return false } },
  }

  // Attention 变化也推收件箱（需处理随之变化；Core 从未就绪变就绪）。随插件关闭结束。
  void (async () => {
    for await (const _ of abortable(deps.attention.changes(controller.signal), controller.signal)) pulse.fire()
  })().catch((error: unknown) => { deps.log.warn(`notify: 订阅 Attention 失败：${String(error)}`) })

  const peerOf = (peer: PeerLike | undefined): PeerLike => peer ?? LOCAL_PEER
  const ended = <T>(): AsyncIterable<T> => (async function* () { /* 立即结束 */ })()

  const pageIdOf = (input: unknown, what: string): string | undefined => {
    const parsed = pageInputSchema.safeParse(input)
    if (parsed.success) return parsed.data.pageId
    deps.log.warn(`notify: ${what} 的参数不合法（${issuesOf(parsed.error)}），流立即结束`)
    return undefined
  }

  const readPatched = async (s: SerialStore, ids: readonly string[], via: 'open' | 'mark'): Promise<{ marked: string[]; missing: string[] }> => {
    const marked: string[] = []
    const missing: string[] = []
    const at = new Date(now()).toISOString()
    for (const id of new Set(ids)) {
      const outcome = await s.mutate(id, current => {
        if (current === undefined) return { result: 'missing' as const }
        const patch = markReadPatch(current, via, at)
        return patch === undefined ? { result: 'unchanged' as const } : { patch, result: 'marked' as const }
      })
      if (outcome === 'missing') missing.push(id)
      else if (outcome === 'marked') marked.push(id)
    }
    return { marked, missing }
  }

  return {
    useStore(raw) {
      store = serialStore(raw, () => { pulse.fire() })
      settle()
      pulse.fire()
      return store
    },

    fail(message) {
      failure = message
      settle()
      pulse.fire()
    },

    deliver(record, mergedIds) {
      const key = record.delivered_to
      if (key === undefined) return
      const subs = subscribers.get(key)
      if (subs === undefined || subs.size === 0) return // 页面刚断开：不改投，5 秒后补记 unconfirmed（宁漏不重）
      const push = deliveryPushOf(record, mergedIds, deps.settings())
      for (const sub of subs) { sub.queue.push(push); sub.wake?.() }
    },

    pages: () => presence.pages(),

    presence: (peer, raw) => presence.report(peerOf(peer), raw),

    deliveries(peer, input, signal) {
      const pageId = pageIdOf(input, 'deliveries')
      if (pageId === undefined || controller.signal.aborted) return ended()
      const stop = eitherSignal(signal, controller.signal)
      return abortable(deliveriesSource(state, peerOf(peer), pageId, stop), stop)
    },

    inbox(peer, input, signal) {
      const pageId = pageIdOf(input, 'inbox')
      if (pageId === undefined || controller.signal.aborted) return ended()
      const stop = eitherSignal(signal, controller.signal)
      return abortable(inboxSource(state, peerOf(peer), pageId, stop), stop)
    },

    async markRead(input) {
      const parsed = markReadSchema.safeParse(input)
      if (!parsed.success) return reject('invalid_input', `markRead 参数不合法：${issuesOf(parsed.error)}`)
      const s = store
      if (s === undefined || failure !== undefined) return NOT_READY()
      const { marked, missing } = await readPatched(s, parsed.data.ids, parsed.data.via)
      if (missing.length > 0) return reject('notification_not_found', `没有这些通知：${missing.join(', ')}`, { missing, marked })
      return { ok: true, marked }
    },

    async markAllRead() {
      const s = store
      if (s === undefined || failure !== undefined) return NOT_READY()
      const { marked } = await readPatched(s, markAllReadIds(s.notifications()), 'mark')
      return { ok: true, marked }
    },

    async ack(input) {
      const parsed = ackSchema.safeParse(input)
      if (!parsed.success) return reject('invalid_input', `ack 参数不合法：${issuesOf(parsed.error)}`)
      const s = store
      if (s === undefined || failure !== undefined) return NOT_READY()
      const { id, result, reason } = parsed.data
      if (!ID.safeParse(id).success) return reject('notification_not_found', `没有这条通知：${id}`, { missing: [id] })
      type Outcome = NotifyRejection | { readonly ok: true; readonly written: boolean; readonly record?: NotificationRecord }
      const outcome = await s.mutate<Outcome>(id, current => {
        if (current === undefined) return { result: reject('notification_not_found', `没有这条通知：${id}`, { missing: [id] }) }
        if (current.delivery !== 'in_app' && current.delivery !== 'desktop') return { result: reject('not_delivered', `这条通知没有投递到页面（${current.delivery}），无需确认`) }
        // 已有页面确认：幂等。超时 / 重启补记的 unconfirmed 不算确认，晚到的确认照实写。
        if (current.ack_at !== undefined) return { result: { ok: true, written: false } }
        return {
          patch: { ack_at: new Date(now()).toISOString(), ack_result: result, ack_reason: reason },
          result: { ok: true, written: true, record: current },
        }
      })
      if (!outcome.ok) return outcome
      const target = outcome.record
      // 桌面构造失败：该页之后不再被选来发桌面（页面随后也会自报 unsupported；这里先行，免得下一次出现抢在上报之前）。
      if (result === 'failed' && target?.delivery === 'desktop' && target.delivered_to !== undefined) presence.setDesktop(target.delivered_to, 'unsupported')
      return { ok: true, written: outcome.written }
    },

    close() {
      if (controller.signal.aborted) return
      controller.abort()
      presence.close()
      for (const subs of subscribers.values()) for (const sub of subs) { sub.ended = true; sub.wake?.() }
      settle()
    },
  }
}
