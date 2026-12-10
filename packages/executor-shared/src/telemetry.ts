/**
 * 遥测：执行器层首响分段 + 稳定失败分类 + JSONL 与内存事件一一对应
 * （spec TR-001 / TR-002 / TR-003、NFR-004、AC-009）。
 *
 * 口径（PRD §3.4 的**执行器层**，不是产品层）：
 *   dispatch → spawn → ready（握手就绪）→ first-visible（首个可见事件）
 * 失败样本（缺二进制 / 未登录 / 额度 / 版本不兼容）标记为**降级**，
 * `healthSample()` 对它返回 `undefined`——降级样本不进健康基线，否则基线会被
 * 环境问题稀释（US-005.3、design §4）。
 */

import {
  firstVisibleEvent,
  isExecutorEvent,
  type ExecutorEvent,
  type ExecutorFailure,
  type FailureClass,
} from '@qiaozhi/orkest-contracts'

/** 首响分段（毫秒；拿不到的段留 `undefined`，不猜）。 */
export interface FirstResponseSegments {
  readonly dispatchToSpawnMs?: number
  readonly spawnToReadyMs?: number
  readonly readyToFirstVisibleMs?: number
  readonly totalMs?: number
  readonly degraded: boolean
  readonly degradedReason?: string
}

/** JSONL 落点（产品里接结构化日志；单测里接数组）。 */
export type TelemetrySink = (line: string) => void

/** 遥测配置。 */
export interface TelemetryOptions {
  readonly executionId: string
  readonly sessionId: string
  readonly executorId: string
  readonly startedAt?: number
  readonly now?: () => number
  readonly sink?: TelemetrySink
}

const HEALTHY = '健康样本：分段可入基线'

/**
 * 一次执行的遥测记录器。
 *
 * 「JSONL 与内存事件一一对应」是硬要求：每条事件**恰好**产出一行，行里带
 * `seq`（从 0 起）、`sessionId`、`executionId`，回放时能逐条对齐。
 */
export class ExecutorTelemetry {
  private readonly events: ExecutorEvent[] = []
  private readonly lines: string[] = []
  private readonly now: () => number
  private readonly startedAt: number
  private executionId: string
  /** 本轮执行在 `events` 里的起点（分段只看本轮，见 `beginExecution`）。 */
  private windowStart = 0
  private atDispatched?: number
  private atSpawned?: number
  private atReady?: number
  /** 事件自报的**绝对时刻** `at`（与派工同一把尺）：优先于墙上时间标记，见 `segments()`。 */
  private spawnAt?: number
  private readyAt?: number
  private failure: ExecutorFailure | undefined

  private readonly options: TelemetryOptions

  /**
   * @param options - 执行 / 会话标识与时钟注入（测试可注入假时钟）。
   */
  constructor(options: TelemetryOptions) {
    this.options = options
    this.executionId = options.executionId
    this.now = options.now ?? (() => Date.now())
    this.startedAt = options.startedAt ?? this.now()
  }

  /** 当前这一轮的执行 id（停止请求发起时据此标明「是哪一次执行的停止」，F035-CODE-006）。 */
  get currentExecutionId(): string {
    return this.executionId
  }

  /**
   * 换一轮执行：后续 JSONL 归属新的 `executionId`，分段以本轮的派工为 0 点。
   *
   * 一个会话里会跑很多轮（续派 / 接管后继续），原来 agent 建一份遥测就一直用下去：
   * 续派拿到新的 executionId，JSONL 却还写首轮的 id；`markDispatched()` 是 `??=`，
   * 本轮的派工时刻直接被丢弃，首响分段永远是首轮的数字（检视 F002-CODE-021）。
   * @param executionId - 本轮的执行 id。
   * @param at - 本轮派工时刻（分段 0 点）。
   */
  beginExecution(executionId: string, at: number = this.now()): void {
    this.executionId = executionId
    this.windowStart = this.events.length
    this.atDispatched = at
    this.atSpawned = undefined
    this.atReady = undefined
    this.spawnAt = undefined
    this.readyAt = undefined
  }

  /**
   * 某个绝对时刻距**本轮派工**的毫秒数（合成事件打戳用；负数夹到 0）。
   * @param at - 绝对时刻。
   */
  elapsedAt(at: number): number {
    return Math.max(0, at - (this.atDispatched ?? this.startedAt))
  }

  /** 记录「派工意图」时刻（分段起点）。 */
  markDispatched(at: number = this.now()): void {
    this.atDispatched ??= at
  }

  /** 记录「进程拉起」时刻。 */
  markSpawned(at: number = this.now()): void {
    this.atSpawned ??= at
  }

  /** 记录「握手就绪」时刻。 */
  markReady(at: number = this.now()): void {
    this.atReady ??= at
  }

  /** 记录一次失败（按分类决定是否降级）。 */
  recordFailure(failure: ExecutorFailure): void {
    this.failure = failure
    this.emit('failure', {
      class: failure.class,
      message: failure.message,
      retriable: failure.retriable,
      degradedSample: failure.degradedSample,
    })
  }

  /**
   * 记录一个统一事件：内存与 JSONL 各一份，一一对应。
   * @param event - 适配器产出的事件。
   */
  record(event: ExecutorEvent): void {
    this.events.push(event)
    this.emit('event', event)
    // 分段一律取事件自带的**绝对时刻** `at`：它与派工时刻同一把尺。
    // 用 `elapsedMs` 不行——它的 0 点是**适配器受理**，比 registry 派工晚一段（探测、
    // 建会话、绑持久化句柄），拿它当「距派工的偏移」会让整条基线偏小（检视 F002-CODE-009，
    // 穿刺：真实 100ms 被报成 10ms）。排空时刻（墙上时间）只当没有对应事件时的兜底。
    if (event.kind !== 'status') return
    if (event.state === 'starting') this.spawnAt ??= event.at
    if (event.state === 'ready') this.readyAt ??= event.at
  }

  private emit(kind: string, payload: unknown): void {
    const line = JSON.stringify({
      executionId: this.executionId,
      sessionId: this.options.sessionId,
      executorId: this.options.executorId,
      seq: this.lines.length,
      kind,
      at: this.now(),
      payload,
    })
    this.lines.push(line)
    this.options.sink?.(line)
  }

  /** 内存事件（只读视图）。 */
  get observed(): readonly ExecutorEvent[] {
    return this.events
  }

  /** JSONL 行（与 `observed` 一一对应；失败行是额外元数据行，不计入对照）。 */
  get jsonl(): readonly string[] {
    return this.lines.filter(line => (JSON.parse(line) as { kind: string }).kind === 'event')
  }

  /** 本次执行的失败分类（没有失败则 `undefined`）。 */
  get failureClass(): FailureClass | undefined {
    return this.failure?.class
  }

  /** 是否降级样本。 */
  get degraded(): boolean {
    return this.failure?.degradedSample === true
  }

  /**
   * 首响分段。
   *
   * **四段同一个绝对时间原点**：起点是 registry 派工那一刻，其余三个时刻取事件自带的
   * `at`（适配器在事件产生时打的绝对时刻）。
   *
   * 两个反面做法都踩过：用「事件被排空的墙上时间」会把消费延迟算进分段；用事件自报的
   * `elapsedMs` 会把 0 点悄悄换成「适配器受理」，让派工 → 拉起这一段整体消失
   * （检视 F002-CODE-009）。
   *
   * 分段倒挂（任一段为负）时**不给数字**：标降级并写明原因，由 `healthSample()` 排除。
   */
  segments(): FirstResponseSegments {
    const dispatch = this.atDispatched ?? this.startedAt
    const spawn = this.spawnAt ?? this.atSpawned
    const ready = this.readyAt ?? this.atReady
    // 只看本轮的事件：续派轮复用进程，首轮的 starting/ready/首个可见都不该再算进来。
    const visible = firstVisibleEvent(this.events.slice(this.windowStart))?.at

    const spans = {
      ...(spawn === undefined ? {} : { dispatchToSpawnMs: spawn - dispatch }),
      ...(spawn === undefined || ready === undefined ? {} : { spawnToReadyMs: ready - spawn }),
      ...(ready === undefined || visible === undefined ? {} : { readyToFirstVisibleMs: visible - ready }),
      ...(visible === undefined ? {} : { totalMs: visible - dispatch }),
    }
    const inverted = Object.values(spans).some(value => value < 0)
    if (inverted) {
      return {
        degraded: true,
        degradedReason: '分段时序倒挂（事件时间基准不单调）：样本不可信，不入健康基线',
      }
    }
    const degraded = this.degraded
    return {
      ...spans,
      degraded,
      degradedReason: degraded ? `失败分类 ${String(this.failure?.class)}：降级样本不入健康基线` : HEALTHY,
    }
  }

  /**
   * 健康基线样本：降级样本返回 `undefined`（调用方据此把它排除在统计之外）。
   */
  healthSample(): { readonly sessionId: string; readonly executionId: string; readonly segments: FirstResponseSegments } | undefined {
    if (this.degraded) return undefined
    const segments = this.segments()
    // 时序倒挂的分段同样不入基线：它是坏样本，不是「慢样本」（检视 F002-CODE-009）。
    if (segments.degraded) return undefined
    return { sessionId: this.options.sessionId, executionId: this.executionId, segments }
  }
}

/** 事件是否是统一流的合法事件（适配器自检；不合法即缺陷）。 */
export function assertExecutorEvent(value: unknown, context: string): ExecutorEvent {
  if (!isExecutorEvent(value)) {
    throw new Error(`${context}：产出了非统一流事件 ${JSON.stringify(value)}`)
  }
  return value
}
