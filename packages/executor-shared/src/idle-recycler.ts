/**
 * F014 T012（spec FR-014 / TR-001；design §5「空闲回收」）——空闲成员进程回收器。
 *
 * 每分钟扫描一次本实例的成员会话：进程存活、agent 空闲、当前进程没有待答的审批 / 提问、生效 `resume` 为 true、适配器有回收动词，
 * 全部成立才开始计时；连续空闲达到阈值（缺省 15 分钟，`idleRecycleMinutes`；0 = 关闭）即回收（`recycle.ts`：只结束进程、不释放
 * 会话，#19）。任一条件不成立就清掉计时。计时起点是扫描第一次看到它空闲的时刻，且不早于它最近一个事件（两次扫描之间跑完的一轮要重新起算，F014-CODE-003）。
 *
 * dsh 的维护任务（`runMaintenance`，如会话压缩）在 dsh 侧运行、不用成员 CLI 进程，回收不影响它们，因此不计入空闲判定。
 * @module @qiaozhi/orkest-executor-shared/idle-recycler
 */
import { liveValue } from './live.ts'
import type { LiveNumber } from './live.ts'
import type { CapabilityBits } from '@qiaozhi/orkest-contracts'

import type { ExecutorAgent } from './agent.ts'
import type { RecycleResult } from './recycle.ts'
import type { ExecutorSession } from './types.ts'

export const DEFAULT_IDLE_RECYCLE_MINUTES = 15
/** 扫描周期。 */
export const IDLE_SCAN_INTERVAL_MS = 60_000

/** 回收判定需要的成员事实（注册表现取）。 */
export interface IdleMemberFacts {
  readonly alive: boolean
  readonly idle: boolean
  /** 当前进程登记的待答审批 / 提问（旧进程遗留的不算）。 */
  readonly hasPending: boolean
  /** 生效能力位 `resume`；`undefined` = 未注册 / 未知（不回收）。 */
  readonly resume: boolean | undefined
  /** 适配器提供回收动词。 */
  readonly recyclable: boolean
  readonly executorId: string
  /** 最近一个事件的时刻（两次扫描之间跑完一轮也算活动）；缺省 = 不知道。 */
  readonly lastActivityAt?: number
  /** 回收动词还没结束（上一次超时后仍在等进程退出，F014-CODE-017）。 */
  readonly recycling?: boolean
}

export interface IdleRecyclerDeps {
  readonly sessionIds: () => readonly string[]
  readonly member: (sessionId: string) => IdleMemberFacts | undefined
  readonly recycle: (sessionId: string) => Promise<RecycleResult>
  readonly now: () => number
  /** 回收阈值（分钟，0 = 关闭）；getter 每次扫描现读（F013 T008）。 */
  readonly thresholdMinutes: LiveNumber
  readonly log?: (line: string) => void
  /** F014 T019：回收开始 / 结束时回调（运行时页的成员进程状态）。 */
  readonly onChange?: () => void
}

/** 从注册表的私有状态取一个成员的空闲事实（`registry.idleFacts` 用）。 */
export function idleFactsOf(deps: {
  readonly agent: (sessionId: string) => ExecutorAgent | undefined
  readonly executorOf: (sessionId: string) => string | undefined
  readonly hasPending: (sessionId: string, current: ExecutorSession) => boolean
  readonly capability: (executorId: string, id: keyof CapabilityBits) => boolean | undefined
  readonly lastActivityAt?: (sessionId: string) => number | undefined
  readonly recycling?: (sessionId: string) => boolean
}, sessionId: string): IdleMemberFacts | undefined {
  const agent = deps.agent(sessionId)
  const executorId = deps.executorOf(sessionId)
  if (agent === undefined || executorId === undefined) return undefined
  const session = agent.executorSession()
  const lastActivityAt = deps.lastActivityAt?.(sessionId)
  return {
    ...(lastActivityAt === undefined ? {} : { lastActivityAt }),
    ...(deps.recycling?.(sessionId) === true ? { recycling: true } : {}),
    alive: agent.alive, idle: agent.status === 'idle', hasPending: deps.hasPending(sessionId, session),
    resume: deps.capability(executorId, 'resume'), recyclable: session.recycle !== undefined, executorId,
  }
}

const VERDICT: Record<RecycleResult, string> = { recycled: '已回收', failed: '回收失败', unsupported: '不支持回收', skipped: '进程已不在' }

export class IdleRecycler {
  readonly #deps: IdleRecyclerDeps
  readonly #idleSince = new Map<string, number>()
  /** 回收进行中 / 已被本回收器回收且尚未复活（运行时页的成员进程状态，FR-015）。 */
  readonly #recycling = new Set<string>()
  readonly #recycled = new Set<string>()

  constructor(deps: IdleRecyclerDeps) {
    this.#deps = deps
  }

  /** 扫描一次（顺序回收，彼此独立；单个回收的异常只记日志）。 */
  async scan(): Promise<void> {
    const threshold = liveValue(this.#deps.thresholdMinutes)
    if (threshold <= 0) return // 不清计时：改回正数后已累计的照算（F013 design §5）
    const now = this.#deps.now()
    const ids = new Set(this.#deps.sessionIds())
    for (const id of this.#idleSince.keys()) if (!ids.has(id)) this.#idleSince.delete(id)
    for (const id of ids) {
      const m = this.#deps.member(id)
      if (m === undefined || !m.alive || !m.idle || m.hasPending || m.resume !== true || !m.recyclable || m.recycling === true) {
        this.#idleSince.delete(id)
        continue
      }
      const since = Math.max(this.#idleSince.get(id) ?? now, m.lastActivityAt ?? 0)
      this.#idleSince.set(id, since)
      const idleMinutes = Math.floor((now - since) / 60_000)
      if (now - since < threshold * 60_000) continue
      this.#recycling.add(id)
      this.#deps.onChange?.()
      const result = await this.#deps.recycle(id).catch((): RecycleResult => 'failed').finally(() => { this.#recycling.delete(id) })
      // 超时后动词还在等退出：之后进程退出也算本回收器回收的，行显示「已回收」（F014-CODE-025）。
      if (result === 'recycled' || this.#deps.member(id)?.recycling === true) this.#recycled.add(id)
      this.#deps.onChange?.()
      this.#deps.log?.(`成员进程回收：${id} · ${m.executorId} · 空闲 ${idleMinutes} 分钟 → ${VERDICT[result]}`)
      // 进程拒绝退出：保留计时，下一次扫描重试；其余结论清掉计时（已回收的进程不再存活，自然不会再被选中）。
      if (result !== 'failed') this.#idleSince.delete(id)
    }
  }

  /**
   * 成员进程状态（FR-015）：回收中 / 运行中 / 空闲 / 已回收；进程不在且不是本回收器回收的（崩溃退出）为 `undefined`——没有进程可列。
   * @param facts - 该会话此刻的成员事实（`registry.idleFacts`）。
   */
  stateOf(sessionId: string, facts: IdleMemberFacts): 'running' | 'idle' | 'recycling' | 'recycled' | undefined {
    if (this.#recycling.has(sessionId) || facts.recycling === true) return 'recycling'
    if (facts.alive) {
      this.#recycled.delete(sessionId) // 已复活
      return facts.idle ? 'idle' : 'running'
    }
    return this.#recycled.has(sessionId) ? 'recycled' : undefined
  }

  /** 空闲计时的起点（扫描第一次看到它空闲的时刻）；不在计时为 `undefined`。 */
  idleSinceOf(sessionId: string): number | undefined { return this.#idleSince.get(sessionId) }

  /**
   * 开始定时扫描（计时器 unref，不拖住宿主退出）。
   * @returns 停止函数。
   */
  start(intervalMs = IDLE_SCAN_INTERVAL_MS): () => void {
    let running = false
    const timer = setInterval(() => {
      if (running) return
      running = true
      void this.scan().finally(() => { running = false })
    }, intervalMs)
    timer.unref?.()
    return () => clearInterval(timer)
  }
}
