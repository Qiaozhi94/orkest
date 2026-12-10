/**
 * F020 T009 —— `orkestNotify` 的 Typert Remote 门面（浏览器：在场上报、投递流、收件箱流、标已读、送达确认；design §4）。
 *
 * 只做委派（逻辑在 `hub.ts`，node 测试直接覆盖）；这里带 TC39 装饰器，只进构建产物（F003 T041 配方第 8 条）。
 * 连接取自 `this.ctx.invocation.peer`（网关在带 invocation 的派生 Context 上调用本服务）；两条流按静默失效 #25 以最后一个
 * 参数 `signal` 收取消，插件卸载时由 hub 结束。
 * @module @qiaozhi/orkest-notify/remote-facade
 */
import type { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'

import type { NotifyHub } from './hub.ts'
import type { PeerLike } from './presence.ts'
import type { AckResult, DeliveryPush, InboxView, MarkReadResult, PresenceReport, PresenceResult } from './types.ts'

export class OrkestNotifyRemote extends TypertRemoteService {
  private readonly hub: NotifyHub

  constructor(ctx: Context, config: { readonly hub: NotifyHub }) {
    super(ctx, 'orkestNotifyRemote', { namespace: 'orkestNotify' })
    this.hub = config.hub
  }

  private peer(): PeerLike | undefined {
    return (this.ctx as unknown as { invocation?: { peer?: PeerLike } }).invocation?.peer
  }

  /** 页面在场上报（状态变化即报、活动按 10 秒节流、每 30 秒心跳；打开投递流后立即报一次）。 */
  @Remote('presence')
  async presence(input: PresenceReport): Promise<PresenceResult> {
    return this.hub.presence(this.peer(), input)
  }

  /** 只推给本页面的投递；开着它的页面才算在线。 */
  @Remote({ mode: 'stream' })
  async *deliveries(input: { pageId: string }, signal?: AbortSignal): AsyncIterable<DeliveryPush> {
    yield* this.hub.deliveries(this.peer(), input, signal)
  }

  /** 收件箱（成员、未读 / 需处理、未读数、本页面渠道状态）；本 domain 或 Attention 变化即推。 */
  @Remote({ mode: 'stream' })
  async *inbox(input: { pageId: string }, signal?: AbortSignal): AsyncIterable<InboxView> {
    yield* this.hub.inbox(this.peer(), input, signal)
  }

  /** 标已读（幂等；未知 id → notification_not_found，其余照常）。 */
  @Remote('markRead')
  async markRead(input: { ids: readonly string[]; via: 'open' | 'mark' }): Promise<MarkReadResult> {
    return this.hub.markRead(input)
  }

  /** 全部标为已读（只改未读口径内的行）。 */
  @Remote('markAllRead')
  async markAllRead(_input: Record<string, never>): Promise<MarkReadResult> {
    return this.hub.markAllRead()
  }

  /** 页面确认显示：只写 ack_*，不改投递去向。 */
  @Remote('ack')
  async ack(input: { id: string; result: 'shown' | 'failed'; reason?: string }): Promise<AckResult> {
    return this.hub.ack(input)
  }
}
