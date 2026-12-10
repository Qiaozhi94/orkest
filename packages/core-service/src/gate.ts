/**
 * F033 T032（`FR-010`，design §2「B 组：启动与关停」）— Core Remote 的统一门控层。
 *
 * 全部 Remote 在激活时就注册，背后都是同一个门控：Core 未就绪时统一返回结构化拒绝 `not_ready`；启动失败后返回
 * `start_failed`（带原因）；拿不到实例锁返回 `instance_locked`（带 pid 与锁文件路径）；关停后返回 `not_ready`。
 * 就绪后转给真实服务。门控层不读写存储、不探测执行器——未就绪的接口碰不到任何东西。
 *
 * unary 端点以返回值结算拒绝；stream 端点没有返回值可放，打开时抛出带同一拒绝码的错误（浏览器侧的推送重连兜住）。
 */
import type { Rejection } from './dispatch-types.ts'
import { reject } from './rejection.ts'
import type { CoreFacade } from './wiring.ts'

type GateState =
  | { readonly kind: 'pending'; readonly holding?: Rejection }
  | { readonly kind: 'ready'; readonly core: CoreFacade }
  | { readonly kind: 'failed'; readonly rejection: Rejection }
  | { readonly kind: 'closed' }

/** stream 端点在门控拒绝时抛出的错误（message 以 `[code]` 开头，便于浏览器侧识别）。 */
export class CoreGateError extends Error {
  readonly rejection: Rejection
  constructor(rejection: Rejection) {
    super(`[${rejection.code}] ${rejection.message}`)
    this.name = 'CoreGateError'
    this.rejection = rejection
  }
}

const NOT_READY = '核心服务尚未就绪（宿主启动中或启动对账未完成），稍后再试'
const CLOSED = '核心服务已关闭'

export class CoreGate {
  #state: GateState = { kind: 'pending' }
  #settle: () => void = () => undefined
  /** 离开 pending（就绪 / 失败 / 关闭）时兑现，只兑现一次。 */
  readonly #settled = new Promise<void>(resolve => { this.#settle = resolve })

  /** 就绪后的真实服务；未就绪 / 失败 / 关闭时为 undefined。 */
  get core(): CoreFacade | undefined {
    return this.#state.kind === 'ready' ? this.#state.core : undefined
  }

  get closed(): boolean {
    return this.#state.kind === 'closed'
  }

  /** 当前状态对应的拒绝（就绪时不应调用）。 */
  rejection(): Rejection {
    switch (this.#state.kind) {
      case 'failed': return this.#state.rejection
      case 'closed': return reject('not_ready', CLOSED)
      case 'pending': return this.#state.holding ?? reject('not_ready', NOT_READY)
      default: return reject('not_ready', NOT_READY)
    }
  }

  /** 启动完成：开始放行。关闭之后不再打开。 */
  open(core: CoreFacade): void {
    if (this.#state.kind === 'pending') this.#state = { kind: 'ready', core }
    this.#settle()
  }

  /**
   * 还在启动、但此刻有确定的原因要告诉调用方（等实例锁：另一个实例还拿着它）：返回该拒绝而不是笼统的 not_ready；
   * 仍可 `open()`（等到锁）或 `fail()`（等满仍被拒）。
   */
  hold(rejection: Rejection): void {
    if (this.#state.kind === 'pending') this.#state = { kind: 'pending', holding: rejection }
  }

  /** 启动失败 / 拿不到实例锁：此后一律返回该拒绝，不静默停在 not_ready。 */
  fail(rejection: Rejection): void {
    if (this.#state.kind === 'pending') this.#state = { kind: 'failed', rejection }
    this.#settle()
  }

  /** 关停：先拒新请求，再收尾。 */
  close(): void {
    this.#state = { kind: 'closed' }
    this.#settle()
  }

  /**
   * F020（IR-001）：等门控离开启动中（就绪、启动失败或关停）。`hold()` 仍算启动中。服务端服务（`orkestAttention.changes`）据此
   * 在就绪前挂起而不是抛错——插件不必自己轮询重连。
   */
  settled(): Promise<void> {
    return this.#settled
  }

  /** unary 端点：就绪即转发，否则返回拒绝。 */
  async call<T>(run: (core: CoreFacade) => T | Promise<T>): Promise<T | Rejection> {
    const core = this.core
    if (core === undefined) return this.rejection()
    return run(core)
  }

  /** stream 端点：就绪即返回真实服务，否则抛出带拒绝码的错误。 */
  require(): CoreFacade {
    const core = this.core
    if (core === undefined) throw new CoreGateError(this.rejection())
    return core
  }
}
