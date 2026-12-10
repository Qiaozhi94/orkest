/**
 * F020 T009（IR-003；design §4 `presence`、§10 DQ-003）：在场表——每个在线页面一行 `PageState`，Planner 据此选去向。
 *
 * **页面身份**：design 原定按 `this.ctx.invocation.peer.id` 区分页面、peer 的 `ctx` 释放即离线。dsh 0.2.1 实测不成立：
 * `client-connection` 把每个通过鉴权的请求（HTTP 与 WebSocket 流）都认作同一个 operator Peer（`rpc-host.ts` 的 `admit`
 * 恒返回 `this.operator`），它的 `ctx` 只随宿主关停释放——所有标签页同一个 peer.id。所以这里的页面键是
 * `<peer.id>/<页面上报的 pageId>`（页面加载时随机生成），「连接断开」以该页面的**投递流结束**为准（标签页关闭 / 网络断开
 * 时网关 abort 它的流，与 DQ-003「离线只认连接释放、不靠心跳超时」同一口径）；peer `ctx` 释放（宿主关停，或上游将来改成
 * 每连接一个 peer）仍删除该 peer 的全部行。
 *
 * - `pages()` 只给**开着投递流**的页面：没有投递流的页面送不到，不该被 Planner 选中。
 * - 字段不合法的上报丢弃（返回 `invalid_input` 并 warn），旧状态不变。
 * - 投递流全部结束即删除该页面的行（页面重开投递流后须再上报一次在场；浏览器端 T013 在打开投递流后立即上报）。
 */
import { z } from 'zod'

import type { WatcherLog } from './watcher.ts'
import type { DesktopState, PageState, PresenceResult } from './types.ts'

/** 网关给的连接（`invocation.peer`）的最小面。 */
export interface PeerLike {
  readonly id: string
  readonly ctx?: { effect(execute: () => () => void, label?: string): () => unknown }
}

/** 页面自报的 id：随机串，只认安全字符（它进日志与记录的 `delivered_to`）。 */
export const PAGE_ID = /^[A-Za-z0-9_-]{1,64}$/u

const reportSchema = z.object({
  pageId: z.string().regex(PAGE_ID),
  visible: z.boolean(),
  focused: z.boolean(),
  /** 距最近一次操作的毫秒数（页面自己的时钟算的差值）；负数 / 非有限数丢弃该次上报。 */
  idleMs: z.number().finite().nonnegative(),
  viewing: z.object({ roomId: z.string().min(1) }).optional(),
  desktop: z.enum(['granted', 'denied', 'default', 'unsupported', 'insecure']),
})

export const pageInputSchema = z.object({ pageId: z.string().regex(PAGE_ID) })

interface Row {
  peerId: string
  state?: PageState
  /** 开着的投递流条数。 */
  streams: number
  /** 最近一次上报（宿主时钟）。 */
  seenAt: number
}

/** 只上报过在场、从没开投递流的行（页面在打开流之前就关了）留这么久后清掉，内存不随标签页数增长。 */
export const STALE_ROW_MS = 10 * 60_000

export interface PresenceTable {
  /** 记一次上报；连接已释放的静默忽略（返回 ok，不记录）。 */
  report(peer: PeerLike, raw: unknown): PresenceResult
  /** 页面开了一条投递流：计数加一；返回结束时调用的释放函数。连接已释放返回 undefined（流应立即结束）。 */
  attach(peer: PeerLike, pageId: string, onPeerGone: () => void): (() => void) | undefined
  /** 开着投递流的页面。 */
  pages(): readonly PageState[]
  /** 某页面最近一次上报（不论是否开着投递流）。 */
  state(key: string): PageState | undefined
  /** 桌面通知构造失败：该页之后不再被选来发桌面（页面随后也会自报 `unsupported`）。 */
  setDesktop(key: string, desktop: DesktopState): void
  /** 影响收件箱的在场变化（某页桌面能力变了、页面行连同状态被删）；心跳与其它字段变化不通知。 */
  onChange(listener: () => void): () => void
  close(): void
}

export const pageKeyOf = (peerId: string, pageId: string): string => `${peerId}/${pageId}`

export function createPresence(options: { readonly log: WatcherLog; readonly now?: () => number }): PresenceTable {
  const now = options.now ?? Date.now
  const rows = new Map<string, Row>()
  /** 每个 peer 一次 `ctx.effect` 绑定（释放即删它的行、结束它的投递流）。 */
  const peers = new Map<string, { dispose: () => unknown; gone: Set<() => void> }>()
  const listeners = new Set<() => void>()
  const changed = (): void => { for (const l of listeners) l() }
  let closed = false
  const sweep = (): void => {
    const t = now()
    for (const [key, row] of rows) if (row.streams === 0 && t - row.seenAt > STALE_ROW_MS) rows.delete(key)
  }

  const dropPeer = (peerId: string): void => {
    const bound = peers.get(peerId)
    peers.delete(peerId)
    for (const [key, row] of rows) if (row.peerId === peerId) rows.delete(key)
    for (const end of bound?.gone ?? []) end()
    changed()
  }

  /** 首次见到一个 peer 时绑定它的释放；已释放（effect 抛错）返回 false。没有 ctx 的（进程内直接调用）视为常在。 */
  const bind = (peer: PeerLike): boolean => {
    if (closed) return false
    if (peers.has(peer.id)) return true
    if (peer.ctx === undefined) { peers.set(peer.id, { dispose: () => undefined, gone: new Set() }); return true }
    try {
      const dispose = peer.ctx.effect(() => () => { dropPeer(peer.id) }, 'orkest-notify: presence bound to its Peer')
      peers.set(peer.id, { dispose, gone: new Set() })
      return true
    } catch {
      return false
    }
  }

  return {
    report(peer, raw) {
      const parsed = reportSchema.safeParse(raw)
      if (!parsed.success) {
        const issues = parsed.error.issues.map(i => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')
        options.log.warn(`notify: 丢弃不合法的在场上报（${issues}）`)
        return { ok: false, code: 'invalid_input', message: `在场上报不合法：${issues}` }
      }
      if (!bind(peer)) return { ok: true }
      const { pageId, viewing, idleMs, ...rest } = parsed.data
      const key = pageKeyOf(peer.id, pageId)
      // 只信相对量：最近操作时刻 = 收到时刻（宿主时钟）− 页面报的闲置时长。浏览器墙钟与宿主差多少都不影响判定（CODE-003）。
      const receivedAt = now()
      const state: PageState = { pageId: key, ...rest, lastActivityAt: receivedAt - idleMs, ...(viewing === undefined ? {} : { viewing }) }
      const row = rows.get(key) ?? { peerId: peer.id, streams: 0, seenAt: 0 }
      // 收件箱只用到本页的桌面能力（`channelsOf`）：心跳、聚焦 / 正在看 / 闲置变化不惊动收件箱流（CODE-006）。
      const inboxChanged = row.state?.desktop !== state.desktop
      row.state = state
      row.seenAt = receivedAt
      rows.set(key, row)
      sweep()
      if (inboxChanged) changed()
      return { ok: true }
    },

    attach(peer, pageId, onPeerGone) {
      if (!bind(peer)) return undefined
      const key = pageKeyOf(peer.id, pageId)
      const row = rows.get(key) ?? { peerId: peer.id, streams: 0, seenAt: now() }
      row.streams += 1
      rows.set(key, row)
      peers.get(peer.id)?.gone.add(onPeerGone)
      // 只有已上报过的状态变化才通知（收件箱的渠道状态）；开 / 关投递流本身不改渠道状态，不惊动收件箱。
      let released = false
      return () => {
        if (released) return
        released = true
        peers.get(peer.id)?.gone.delete(onPeerGone)
        const current = rows.get(key)
        if (current === undefined) return
        current.streams -= 1
        if (current.streams > 0) return
        rows.delete(key)
        if (current.state !== undefined) changed()
      }
    },

    pages() {
      const out: PageState[] = []
      for (const row of rows.values()) if (row.streams > 0 && row.state !== undefined) out.push(row.state)
      return out
    },

    state: key => rows.get(key)?.state,

    setDesktop(key, desktop) {
      const row = rows.get(key)
      if (row?.state === undefined || row.state.desktop === desktop) return
      row.state = { ...row.state, desktop }
      changed()
    },

    onChange(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },

    close() {
      closed = true
      for (const bound of peers.values()) {
        try { bound.dispose() } catch { /* 连接已先行释放 */ }
      }
      peers.clear()
      rows.clear()
      listeners.clear()
    },
  }
}
