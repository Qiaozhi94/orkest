/**
 * T042 — core-storage 的 Cordis 插件面：打开 `orkest_core` 存储域，提供 `orkestCoreStorage` 服务。
 *
 * 服务在存储打开之后才对外可用（异步 `Service.init`）：依赖它的 core-service 不会撞上「store is not open」。
 * 只有 core-service 使用它（Core 自有存储，design §2）；其它插件不得直接写 Core 记录（静默失效清单第 11 条：
 * 只经 CoreStore.put，先校验再写）。
 *
 * F033 T034：同时提供 Orkest 级实例锁 `orkestInstanceLock`（FR-011）。路径取 `Config.lockPath`，缺省取 dsh
 * `ProfileContext.dir` 下的 `orkest.lock`，两者都没有（单测、旅程）不设锁。先拿锁再打开存储；卸载时先关存储、再释放锁。
 */
import { join } from 'node:path'

import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'

import { createInstanceLock } from './instance-lock.ts'
import type { AcquireResult, InstanceLock } from './instance-lock.ts'
import { createOperationLog } from './operations.ts'
import type { OperationLog } from './operations.ts'
import { createCoreStore } from './store.ts'
import type { CoreStore, DomainFacilityLike } from './store.ts'

/** 行配置。 */
export interface Config {
  /** 实例锁文件路径（日用启动入口设到数据根下，与覆盖的存储根同目录）；缺省取 ProfileContext.dir 下的 `orkest.lock`。 */
  lockPath?: string
  /** 卸载时等待存储租约归还的上限（毫秒，缺省 2500；测试用）。 */
  leaseWaitMs?: number
}

/**
 * F033 FR-010：关闭存储前等待 Core 归还租约的缺省上限。须**长于** Core 收尾的最长时间（core-service 的
 * `CORE_CLOSE_BUDGET_MS` = 启动途中最多等 0.5 秒 + facade 收尾最多 1.5 秒），否则存储先关、Core 的收尾写入撞上
 * 「store is not open」（F033-CODE-012）；同时守住 FR-012「各插件关闭总时长不超过 3 秒」（F033-CODE-030）。
 * 两者的关系由 core-service 的测试锁住。
 */
export const LEASE_WAIT_MS = 2500

/**
 * 存储与锁的关闭次序（F033-CODE-001）：存储服务**一开始初始化**就登记 `storageClosed`，存储关完（或根本没打开）才兑现；
 * 锁服务卸载时等它兑现再放锁。兄弟插件并行卸载、谁先跑卸载回调不确定，不能等到存储开始关闭才登记。
 */
interface CloseOrder {
  storageClosed: Promise<void> | undefined
  /**
   * F033-CODE-026：初始化时被锁拒、存储没打开 → 登记「拿到锁后补开存储」。之后锁服务的 `acquire()` 一旦成功（对方已退出），
   * 先补开再返回——否则 core-service 拿到锁却读到未打开的存储，报「store is not open」而不是正常启动。
   */
  openAfterAcquire: (() => Promise<void>) | undefined
}

/**
 * 被拒后等锁的退避间隔（合计约 60 秒，与执行器 claim 冲突重试 `CLAIM_RETRY_DELAYS_MS` 同一口径）：重叠重启时旧实例退出慢于
 * 新实例启动，等它放锁；真有两个实例同时活着时用完即照旧拒绝（FR-011）。
 */
export const LOCK_WAIT_DELAYS_MS: readonly number[] = [1000, 2000, 4000, 8000, 15_000, 30_000]

/** 锁服务等存储关完的兜底上限：存储的卸载回调因故没跑（初始化途中被卸载）时不让卸载挂住。 */
const LOCK_RELEASE_FALLBACK_MS = 2000

export class CoreStorageService extends Service {
  readonly store: CoreStore
  readonly operations: OperationLog
  private readonly lock: InstanceLock
  private readonly order: CloseOrder
  private readonly leaseWaitMs: number
  private leases = 0
  private readonly drained = new Set<() => void>()

  constructor(ctx: Context, config: { lock: InstanceLock; order: CloseOrder; leaseWaitMs?: number }) {
    super(ctx, 'orkestCoreStorage')
    // BUG-20261007008：上游 storage-domain 卸载时的 closeAll() 也要先等 Core 归还租约（与本插件的卸载回调同一道等待）。
    this.store = createCoreStore((ctx as unknown as { storageDomain: DomainFacilityLike }).storageDomain, { beforeDomainClose: () => this.waitLeases() })
    this.operations = createOperationLog(this.store)
    this.lock = config.lock
    this.order = config.order
    this.leaseWaitMs = config.leaseWaitMs ?? LEASE_WAIT_MS
  }

  /**
   * F033 FR-010：取一份存储租约（Core 在启动时取、收尾结束时还）。宿主并行卸载各插件时，存储先等全部租约归还
   * （有上限）再关闭，在途工作的收尾写入不会撞上「store is not open」。返回的归还函数幂等。
   */
  lease(): () => void {
    this.leases++
    let returned = false
    return () => {
      if (returned) return
      returned = true
      this.leases--
      if (this.leases === 0) for (const wake of this.drained) wake()
    }
  }

  private async waitLeases(): Promise<void> {
    if (this.leases === 0) return
    let timer: ReturnType<typeof setTimeout> | undefined
    let wake: (() => void) | undefined
    const drained = new Promise<'drained'>(resolve => { wake = () => { resolve('drained') }; this.drained.add(wake) })
    const timeout = new Promise<'timeout'>(resolve => { timer = setTimeout(() => { resolve('timeout') }, this.leaseWaitMs) })
    const outcome = await Promise.race([drained, timeout])
    clearTimeout(timer)
    if (wake !== undefined) this.drained.delete(wake)
    if (outcome === 'timeout') console.error(`[orkest] core-storage：等待 Core 收尾超时（${this.leaseWaitMs}ms，仍有 ${this.leases} 份租约），照常关闭存储`)
  }

  private opening: Promise<void> | undefined

  protected async [Service.init](): Promise<void> {
    // F033-CODE-002（FR-011「动用数据之前独占」）：先拿实例锁，拿到了才打开存储域——被拒的实例不碰数据根
    // （打开即按 backup-and-skip 处理读不懂的记录，版本不同的实例会把对方的新记录挪成 .bak）。被拒或锁文件
    // 读写出错时存储保持未打开、服务照常提供：core-service 与接管各自 acquire() 时拿到同一结论（instance_locked /
    // 抛错 → start_failed），以结构化拒绝呈现，不在这里抛错（抛错会让依赖它的插件整体不激活，拒绝原因无处呈现）。
    // 之后谁经锁服务拿锁成功，先补开存储再返回（F033-CODE-026）。
    // 关闭承诺一开始就登记（F033-CODE-001）：拿锁途中锁服务若先卸载，也要等这里有了结论再放锁。
    const closing = this.#closingPromise()
    const acquired = await this.lock.acquire().catch((error: unknown) => ({ ok: false as const, message: error instanceof Error ? error.message : String(error) }))
    if (!acquired.ok) {
      console.error(`[orkest] core-storage：未打开存储（${acquired.message}）`)
      closing.markClosed()
      this.order.openAfterAcquire = () => this.openUnderLock()
      return
    }
    await this.openUnderLock(closing)
  }

  /** 登记一份关闭承诺（存储关完或确定不打开时兑现）。 */
  #closingPromise(): { markClosed: () => void } {
    let markClosed: () => void = () => {}
    this.order.storageClosed = new Promise<void>(resolve => { markClosed = resolve })
    return { markClosed }
  }

  /** 持锁后打开存储域（幂等、并发合流）；登记卸载回调（先等租约、关存储，再放锁）。 */
  private openUnderLock(closing?: { markClosed: () => void }): Promise<void> {
    this.opening ??= (async () => {
      const { markClosed } = closing ?? this.#closingPromise()
      try {
        await this.store.open()
      } catch (error) {
        markClosed()
        this.opening = undefined
        throw error
      }
      this.order.openAfterAcquire = undefined
      // 卸载时只关域句柄：不删任何记录（历史不删，spec §5）。先等 Core 归还租约（FR-010，有上限），
      // 关完再释放实例锁（FR-011：释放可等待）。
      this.ctx.effect(() => async () => {
        try {
          await this.waitLeases()
          await this.store.close().catch(() => undefined)
        } finally {
          markClosed()
        }
        await this.lock.release()
      }, 'orkest-core-storage.close')
    })()
    return this.opening
  }
}

/** F033 FR-011：Orkest 级实例锁服务（core-service 的启动与 executor-shared 的接管先 `acquire()`）。 */
export class InstanceLockService extends Service {
  private readonly lock: InstanceLock
  private readonly order: CloseOrder
  private disposing = false

  constructor(ctx: Context, config: { lock: InstanceLock; order: CloseOrder; waitMs: number }) {
    super(ctx, 'orkestInstanceLock')
    this.lock = config.lock
    this.order = config.order
    // 兜底释放（存储从未打开时也要放锁）；存储打开过就等它关完，锁不早于存储关闭释放（F033-CODE-001）。
    // 存储服务一开始初始化就登记了 storageClosed；这里的上限只防它的卸载回调没跑时把卸载挂住。
    ctx.effect(() => async () => {
      // F033-CODE-038 残余：卸载一开始就标记——此后在途的 acquire() 即便拿到锁也不再补开存储（否则卸载后存储被打开、无人关闭）。
      this.disposing = true
      const closed = config.order.storageClosed
      if (closed !== undefined) {
        let timer: ReturnType<typeof setTimeout> | undefined
        const fallback = new Promise<'timeout'>(resolve => { timer = setTimeout(() => { resolve('timeout') }, config.waitMs + LOCK_RELEASE_FALLBACK_MS) })
        const outcome = await Promise.race([closed.then(() => 'closed' as const), fallback])
        clearTimeout(timer)
        if (outcome === 'timeout') console.error('[orkest] core-storage：等存储关闭超时，照常释放实例锁')
      }
      await this.lock.release()
    }, 'orkest-instance-lock.release')
  }

  get path(): string | undefined { return this.lock.path }
  get held(): boolean { return this.lock.held }
  /**
   * 有上限地等锁（重叠重启：旧实例退出慢于新实例启动，它的锁要几秒才放）：被拒后按 `LOCK_WAIT_DELAYS_MS` 退避重试，
   * 拿到即返回；用完仍被拒返回最后一次拒绝；`signal` 中止即返回当前结论（卸载 / 关停时不再等）。
   */
  async acquireWithin(options: { readonly signal?: AbortSignal; readonly delaysMs?: readonly number[] } = {}): Promise<AcquireResult> {
    const aborted = (): boolean => options.signal?.aborted === true
    // F033-CODE-038：中止（卸载 / 关停）即放弃——入口与每次拿到锁之后都查；拿到了也按放弃结算，调用方不再启动 / claim
    // （锁本身随锁服务卸载释放）。
    const gaveUp = (): AcquireResult => ({ ok: false, code: 'instance_locked', pid: -1, path: this.lock.path ?? '', message: '等待实例锁已中止（正在卸载）' })
    if (aborted()) return gaveUp()
    let last = await this.acquire()
    for (const ms of options.delaysMs ?? LOCK_WAIT_DELAYS_MS) {
      if (aborted()) return gaveUp()
      if (last.ok) return last
      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, ms)
        options.signal?.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
      })
      if (aborted()) return gaveUp()
      last = await this.acquire()
    }
    return aborted() ? gaveUp() : last
  }

  /** 取锁；成功且存储因初始化时被拒而没打开 → 先补开存储再返回（F033-CODE-026）。补开失败即抛错（调用方结算为启动失败）。 */
  async acquire(): Promise<AcquireResult> {
    const result = await this.lock.acquire()
    if (result.ok && !this.disposing) await this.order.openAfterAcquire?.()
    return result
  }
  release(): Promise<void> { return this.lock.release() }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    orkestCoreStorage: CoreStorageService
    orkestInstanceLock: InstanceLockService
  }
}

export const name = '@qiaozhi/orkest-core-storage'

/** 需要宿主的 storage domain 设施。 */
export const inject = ['storageDomain'] as const

export function apply(ctx: Context, config: Config = {}): void {
  const profile = ctx.get('profileContext' as never) as { dir?: unknown } | undefined
  const path = config.lockPath ?? (typeof profile?.dir === 'string' ? join(profile.dir, 'orkest.lock') : undefined)
  const lock = createInstanceLock({ path })
  const order: CloseOrder = { storageClosed: undefined, openAfterAcquire: undefined }
  ctx.plugin(InstanceLockService, { lock, order, waitMs: config.leaseWaitMs ?? LEASE_WAIT_MS })
  ctx.plugin(CoreStorageService, { lock, order, ...(config.leaseWaitMs === undefined ? {} : { leaseWaitMs: config.leaseWaitMs }) })
}
