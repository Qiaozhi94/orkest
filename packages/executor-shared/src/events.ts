/**
 * 会话级事件广播（spec IR-001 的 `events(sessionId)`）。
 *
 * 只做进程内分发：**不假设跨进程推送**（CLAUDE.md「上游约束」：`domain/changed` 仅进程内）。
 * 订阅者按 `sessionId` 过滤，事件本身不是 canonical 事实——真相在 dsh session 日志，
 * 消费方按 `sessionId + seq` 去重（design §4）。
 */

import type { ExecutorEvent } from '@qiaozhi/orkest-contracts'

/** 订阅句柄。 */
export interface Subscription {
  readonly events: AsyncIterable<ExecutorEvent>
  close(): void
}

/** 广播配置。 */
export interface SessionEventHubOptions {
  /** 每会话保留的回放条数上限（有界，防止长会话把内存吃光）。 */
  readonly replayLimit?: number
  /** 回放缓冲发生截断时回调一次：截断必须可见，不得静默丢事件。 */
  readonly onTruncate?: (sessionId: string) => void
  /** 时钟（缺口信号要打时间戳）。 */
  readonly now?: () => number
  /** F014 T015：每条事件发布后回调（带序号与回收标记之后的形态）；工具观测等按会话之外的汇总挂在这里。 */
  readonly onPublish?: (sessionId: string, event: ExecutorEvent) => void
}

/** 订阅选项。 */
export interface SubscribeOptions {
  /**
   * 游标：只要 `seq` 大于它的事件。
   *
   * 断线重连的消费方带上「最后处理过的 seq」，就不会重复收到已处理的事件
   * （检视 F002-CODE-014）。不带游标＝要全部可回放的历史。
   */
  readonly afterSeq?: number
}

/** 缺口信号的 `sourceType`（消费方据此决定是否回读会话日志补齐）。 */
export const REPLAY_GAP_SOURCE = 'orkest/replay-gap'

/** 缺省回放条数：够覆盖「start 返回 → 消费方订阅」这一窗口的全部事件，且不常驻大内存。 */
const DEFAULT_REPLAY_LIMIT = 512

/**
 * 每会话一条广播通道 + **有界回放缓冲**。
 *
 * 为什么必须回放：公开 API 的自然调用顺序就是 `start()` → `events(sessionId)`，
 * 而适配器在 `start()` 返回之前已经发出 `starting/ready/running`。没有回放时这些事件
 * 必丢；快速完成的轮次连终态都看不到；`approval_request` 更严重——没人看见就没人应答，
 * CLI 会一直挂在那儿等（检视 F002-CODE-001）。
 *
 * 回放与「真相在 dsh session 日志」不冲突：这里只补齐**本进程本会话**这一小段窗口，
 * 缓冲有界、会话释放即清空；要完整历史仍然读会话日志。
 */
export class SessionEventHub {
  private readonly subscribers = new Map<string, Set<(event: ExecutorEvent) => void>>()
  private readonly replay = new Map<string, ExecutorEvent[]>()
  private readonly truncated = new Set<string>()
  /**
   * 每会话已分配到的下一个 seq。
   *
   * **进程内对同一 sessionId 永不回退**，`forget()` 也不清它：清了的话，同一个
   * sessionId 被重建后 seq 从 0 重来，持旧游标的消费方会把新事件全部滤掉——收到的是空
   * （检视 F002-CODE-019）。一个会话一个整数，代价可以忽略。
   */
  private readonly nextSeq = new Map<string, number>()
  /** F014：正在被回收的会话（见 {@link SessionEventHub.markRecycling}）。 */
  private readonly recycling = new Set<string>()
  /** F014-CODE-003：每个会话最近一个事件的时刻（空闲计时的起点不得早于它）。 */
  private readonly lastAt = new Map<string, number>()
  /** 已释放的会话：仍派发给在迭代的订阅者，但不再重建回放缓冲（检视 F002-CODE-020）。 */
  private readonly closed = new Set<string>()
  /** 每会话「回放缓冲里最早那条」的 seq（判断游标是否落在已丢弃区间）。 */
  private readonly firstBuffered = new Map<string, number>()
  private readonly limit: number
  private readonly onTruncate: ((sessionId: string) => void) | undefined
  private readonly onPublish: ((sessionId: string, event: ExecutorEvent) => void) | undefined
  private readonly now: () => number

  /**
   * @param options - 回放上限与截断回调。
   */
  constructor(options: SessionEventHubOptions = {}) {
    this.limit = options.replayLimit ?? DEFAULT_REPLAY_LIMIT
    this.onTruncate = options.onTruncate
    this.now = options.now ?? (() => Date.now())
    this.onPublish = options.onPublish
  }

  /** 当前订阅者数（泄漏回归测试用）。 */
  listenerCount(sessionId: string): number {
    return this.subscribers.get(sessionId)?.size ?? 0
  }

  /** 仍有订阅者的会话数（最后一个订阅者退出后必须归零）。 */
  get sessionCount(): number {
    return this.subscribers.size
  }

  /** 该会话最近一个事件的时刻；还没有事件时为 `undefined`。 */
  lastEventAt(sessionId: string): number | undefined { return this.lastAt.get(sessionId) }

  /** 回收动词还没结束（含超时之后）。 */
  isRecycling(sessionId: string): boolean { return this.recycling.has(sessionId) }

  /**
   * F014（design §4「回收引起的 exited」）：标记 / 撤销「该会话正在被回收」。标记期间发布的 `status: exited` 打上 `cause: 'recycled'`，
   * Core 据它认出这不是崩溃（不结算、不进交付缓冲）。在这里打是因为广播是所有事件的唯一漏斗。
   */
  markRecycling(sessionId: string, on: boolean): void {
    if (on) this.recycling.add(sessionId)
    else this.recycling.delete(sessionId)
  }

  /**
   * 发布一个事件：进回放缓冲，并派发给该会话的全部订阅者。
   * @param sessionId - dsh session id。
   * @param event - 统一事件。
   */
  publish(sessionId: string, event: ExecutorEvent): void {
    this.lastAt.set(sessionId, event.at)
    // seq 在这里分配：广播是所有事件的唯一漏斗，适配器不需要知道它
    //（检视 F002-CODE-014）。
    const seq = this.nextSeq.get(sessionId) ?? 0
    this.nextSeq.set(sessionId, seq + 1)
    const recycled = event.kind === 'status' && event.state === 'exited' && this.recycling.has(sessionId)
    const sequenced: ExecutorEvent = { ...event, ...(recycled ? { cause: 'recycled' as const } : {}), seq }
    this.onPublish?.(sessionId, sequenced)
    // 已释放的会话不再进缓冲：事件泵排空最后几条（`status:exited` 是常态）会让缓冲
    // 重新长出来且此后永不回收（检视 F002-CODE-020）。但仍要派发给还在迭代的订阅者，
    // 否则最后的终态被吞掉。
    if (!this.closed.has(sessionId)) this.remember(sessionId, sequenced)
    const listeners = this.subscribers.get(sessionId)
    if (listeners === undefined) return
    // 先快照再派发：某个订阅者在回调里退订，不得影响本次派发。
    const pending = Array.from(listeners)
    for (const listener of pending) listener(sequenced)
  }

  /**
   * 释放一个会话的回放缓冲（`release()` 调用；不影响仍在迭代的订阅者）。
   * @param sessionId - dsh session id。
   */
  forget(sessionId: string): void {
    this.replay.delete(sessionId)
    this.truncated.delete(sessionId)
    this.firstBuffered.delete(sessionId)
    // seq 计数器故意留着（见字段注释）；改标「已关闭」，等 `open()` 重开。
    this.closed.add(sessionId)
  }

  /**
   * 重新开放一个会话的回放（同一个 sessionId 被重新 start / 接管时由生命周期调用）。
   * @param sessionId - dsh session id。
   */
  open(sessionId: string): void {
    this.closed.delete(sessionId)
  }

  /**
   * 订阅某会话的事件流：先按序回放缓冲里的事件，再接实时事件。
   * @param sessionId - dsh session id。
   */
  subscribe(sessionId: string, options: SubscribeOptions = {}): Subscription {
    const queue: ExecutorEvent[] = this.replayFor(sessionId, options.afterSeq)
    let wake: (() => void) | undefined
    let closed = false
    const listener = (event: ExecutorEvent): void => {
      queue.push(event)
      wake?.()
      wake = undefined
    }
    const set = this.subscribers.get(sessionId) ?? new Set()
    set.add(listener)
    this.subscribers.set(sessionId, set)

    const close = (): void => {
      if (closed) return
      closed = true
      set.delete(listener)
      // 最后一个订阅者退出就删键：留着空 Set 等于按会话数持续泄漏（检视 F002-CODE-012）。
      if (set.size === 0) this.subscribers.delete(sessionId)
      wake?.()
      wake = undefined
    }

    const finish = async (): Promise<IteratorResult<ExecutorEvent>> => {
      // `for await … break` / `throw` 都走这里：不退订的话监听器与队列只增不减。
      close()
      return { value: undefined, done: true }
    }

    const events: AsyncIterable<ExecutorEvent> = {
      [Symbol.asyncIterator]: () => ({
        next: async (): Promise<IteratorResult<ExecutorEvent>> => {
          while (queue.length === 0) {
            if (closed) return { value: undefined, done: true }
            await new Promise<void>(resolve => { wake = resolve })
          }
          return { value: queue.shift() as ExecutorEvent, done: false }
        },
        return: finish,
        throw: finish,
      }),
    }

    return { events, close }
  }

  /**
   * 组装回放队列：游标之后的事件 + （若有缺口）一条流内缺口信号。
   *
   * 缺口必须**在流里**报，不能只记日志：消费方要据此决定「这一段得回读会话日志」，
   * 而日志才是真相源（检视 F002-CODE-014）。
   * @param sessionId - dsh session id。
   * @param afterSeq - 游标；不给表示要全部可回放的历史。
   */
  private replayFor(sessionId: string, afterSeq?: number): ExecutorEvent[] {
    const buffer = this.replay.get(sessionId) ?? []
    const wanted = afterSeq === undefined ? buffer : buffer.filter(event => (event.seq ?? -1) > afterSeq)
    const first = this.firstBuffered.get(sessionId)
    if (first === undefined) return [...wanted]
    // 期望能看到的第一条 seq：没有游标时是 0，有游标时是游标 + 1。
    const expected = afterSeq === undefined ? 0 : afterSeq + 1
    if (expected >= first) return [...wanted]
    return [this.gapEvent(expected, first - 1, wanted[0]?.at), ...wanted]
  }

  /**
   * 缺口信号：写清丢了哪一段 seq。
   *
   * 它自己的 `seq` 取区间末位：消费方把游标推进到这里，正好接上缺口之后的第一条事件；
   * 留空的话，按 `event.seq` 记游标的消费方会写进一个 `undefined`（检视 F002-CODE-023）。
   */
  private gapEvent(missingFromSeq: number, missingToSeq: number, at?: number): ExecutorEvent {
    return {
      kind: 'raw',
      sourceType: REPLAY_GAP_SOURCE,
      payload: { missingFromSeq, missingToSeq },
      at: at ?? this.now(),
      elapsedMs: 0,
      seq: missingToSeq,
    }
  }

  /** 进回放缓冲；越界时丢最旧的一条，并把「回放已不完整」这件事报出去。 */
  private remember(sessionId: string, event: ExecutorEvent): void {
    const buffer = this.replay.get(sessionId) ?? []
    buffer.push(event)
    if (buffer.length > this.limit) {
      buffer.splice(0, buffer.length - this.limit)
      if (!this.truncated.has(sessionId)) {
        this.truncated.add(sessionId)
        this.onTruncate?.(sessionId)
      }
    }
    this.replay.set(sessionId, buffer)
    this.firstBuffered.set(sessionId, buffer[0]?.seq ?? 0)
  }
}
