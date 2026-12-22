/**
 * F005 T020 — `not_before` 定时器（design §5「`not_before` 定时器」；FR-009 / NFR-002）。
 *
 * 真相是存储里的 `Dispatch.not_before`；定时器只是提醒机制，丢了可以重建：
 * - 启动扫描（就绪、补发扫描之后）：全部 proposed 且带 not_before 的派工——已过点的立即检查，未过点的布置定时器
 *   （超过 24 小时的按 24 小时分段重布置，避免长定时器漂移）；
 * - 到点检查：读一次该组合的额度 → `notBeforeTransition`（纯函数）→ 经 `orkestDispatch.recordScheduleCheck` 落回派工；
 *   顺延则按新的 not_before 重新布置。不估算、不静默重试。
 * - 提醒是派生的（T024）：检查结果落在派工上，重启后照样现算，同一 `(派工, not_before)` 至多一条，不补发。
 *
 * 到点策略 v0.1 只有「提醒」，以本类的检查函数实现；L1 替换策略而不是加字段。过期不靠定时器（onSubmitted，T019）。
 */
import { CLI_DEFAULT_MODEL, parseComboRef } from '@qiaozhi/orkest-contracts'
import { comboStandingOf, notBeforeTransition, scheduleDelayOf } from '@qiaozhi/orkest-core-domain'
import type { Dispatch } from '@qiaozhi/orkest-core-domain'

import { createModelRecommendService } from './model-recommend-service.ts'

import { readerOf, standingFactsOf } from './availability-check.ts'
import type { ReadComboFacts } from './availability-check.ts'
import type { CoreDeps } from './deps.ts'
import type { ComboFact, Timers } from './dispatch-types.ts'
import type { DispatchService } from './dispatch.ts'

export interface ScheduleTimerDeps extends CoreDeps {
  readonly comboFacts: () => Promise<readonly ComboFact[]>
  /** F033 FR-016：三态读取（区分「探测未知」与「额度不可读」）；缺省退回已验证口径的 `comboFacts`。 */
  readonly readComboFacts?: ReadComboFacts
  readonly timers: Timers
  /** F033 FR-016：到点遇探测未知时的重布间隔（毫秒，缺省 60 秒；测试用）。 */
  readonly unknownRetryMs?: number
}

/** F033 FR-016：到点遇探测未知时重新布置的次数上限；用完仍未知才落「额度不可读」。 */
export const SCHEDULE_UNKNOWN_RETRIES = 3
/** F033 FR-016：到点遇探测未知时的重布间隔。 */
export const SCHEDULE_UNKNOWN_RETRY_MS = 60_000

type Target = Pick<DispatchService, 'recordScheduleCheck'>

export class ScheduleTimer {
  readonly #deps: ScheduleTimerDeps
  readonly #dispatch: Target
  /** 派工 id → 当前布置的定时器（每条排期至多一个）。 */
  readonly #armed = new Map<string, unknown>()
  readonly #running = new Set<Promise<void>>()
  /** 派工 id → 已因探测未知重布的次数（进程内；重启后启动扫描重新计）。 */
  readonly #unknownRetries = new Map<string, number>()
  #closed = false

  constructor(deps: ScheduleTimerDeps, dispatch: Target) {
    this.#deps = deps
    this.#dispatch = dispatch
  }

  /** 启动扫描：已过点的立即检查，未过点的布置。 */
  async scan(): Promise<void> {
    const due: Promise<void>[] = []
    for (const d of this.#deps.store.list('dispatches')) {
      if (d.state !== 'proposed' || d.not_before === undefined) continue
      // 逐条兜住（F005-CODE-005）：启动扫描在装配流程里，一条到点检查抛错（额度探测失败）不能连带 core-service 装载失败；
      // 与运行期定时器路径同一处理——记日志，排期保持 proposed，下次重启或到点再查。
      if (Date.parse(d.not_before) <= Date.parse(this.#deps.now())) due.push(this.#check(d.dispatch_id).catch(error => { console.error(`[orkest] 排期 ${d.dispatch_id} 启动时到点检查失败`, error) }))
      else this.arm(d)
    }
    await Promise.all(due)
  }

  /** 为一条带 not_before 的推荐布置定时器（新落的排期推荐、顺延后都经这里）。 */
  arm(d: Pick<Dispatch, 'dispatch_id' | 'not_before'>): void {
    if (this.#closed || d.not_before === undefined) return
    this.#disarm(d.dispatch_id)
    const delay = scheduleDelayOf(Date.parse(d.not_before), Date.parse(this.#deps.now()))
    this.#armed.set(d.dispatch_id, this.#deps.timers.setTimeout(() => {
      this.#armed.delete(d.dispatch_id)
      const run = this.#check(d.dispatch_id).catch(error => { console.error(`[orkest] 排期 ${d.dispatch_id} 到点检查失败`, error) })
      this.#running.add(run)
      void run.finally(() => this.#running.delete(run))
    }, delay))
  }

  /** 等进行中的到点检查跑完（测试与收尾用）。 */
  async idle(): Promise<void> {
    while (this.#running.size > 0) await Promise.allSettled(this.#running)
  }

  close(): void {
    this.#closed = true
    for (const id of this.#armed.keys()) this.#disarm(id)
  }

  #disarm(dispatchId: string): void {
    const handle = this.#armed.get(dispatchId)
    if (handle === undefined) return
    this.#deps.timers.clearTimeout(handle)
    this.#armed.delete(dispatchId)
  }

  /** 到点检查：还没到（分段布置的中间一站）→ 重新布置；否则读额度、落检查结果，顺延则按新值重新布置。 */
  async #check(dispatchId: string): Promise<void> {
    const { store, now } = this.#deps
    const d = store.get('dispatches', dispatchId)
    if (this.#closed || d?.state !== 'proposed' || d.not_before === undefined) return
    const at = now()
    const read = await readerOf(this.#deps)()
    const ref = d.combo_snapshot.combo_ref ?? ''
    const standing = comboStandingOf(ref, standingFactsOf(read))
    const rawHit = read.combos.find(c => c.comboRef === ref)
    const parsedRef = parseComboRef(ref)
    const resolvedDefault = parsedRef?.model === CLI_DEFAULT_MODEL
      ? (rawHit?.model !== undefined && rawHit.model !== CLI_DEFAULT_MODEL ? rawHit.model : undefined)
      : undefined
    const recommend = createModelRecommendService({ store, now })
    if (Date.parse(d.not_before) <= Date.parse(at) && !recommend.isComboRecommendable(ref, resolvedDefault)) {
      this.#unknownRetries.delete(dispatchId)
      await this.#dispatch.recordScheduleCheck(dispatchId, { notBefore: d.not_before, at, result: 'unreadable', reason: '该模型当前设为「仅手动派工」，不再自动推荐确认' })
      return
    }
    const fact = standing.kind === 'missing' ? undefined : standing.combo
    const outcome = notBeforeTransition({
      now: Date.parse(at), notBefore: Date.parse(d.not_before), rateLimits: fact?.rateLimits === true, ...(fact?.windows === undefined ? {} : { windows: fact.windows }),
    })
    if (outcome.result === 'not_due') { this.arm(d); return }
    // F033 FR-016：额度读不出是因为探测未知 → 不落「额度不可读」，60 秒后重新布置；重布 3 次后仍未知才落，并写明原因。
    // TODO(F033-E)：「连续 3 次」按「重布 3 次、第 4 次检查仍未知才落」实现（tasks「60 秒重布 ×3」的字面），口径待检视确认。
    let reason: string | undefined
    if (outcome.result === 'unreadable' && standing.kind === 'unknown') {
      const retried = this.#unknownRetries.get(dispatchId) ?? 0
      if (retried < SCHEDULE_UNKNOWN_RETRIES) { this.#retryLater(d, retried + 1); return }
      reason = `探测未知：${standing.reason}`
    }
    this.#unknownRetries.delete(dispatchId)
    const written = await this.#dispatch.recordScheduleCheck(dispatchId, {
      notBefore: d.not_before, at, result: outcome.result,
      ...(outcome.result === 'postponed' ? { newNotBefore: new Date(outcome.newNotBefore).toISOString() } : {}),
      ...(reason === undefined ? {} : { reason }),
    })
    if (written !== undefined && outcome.result === 'postponed') this.arm(written)
  }

  /** 探测未知：按固定间隔重新布置一次到点检查（不改 not_before）。 */
  #retryLater(d: Pick<Dispatch, 'dispatch_id'>, retried: number): void {
    if (this.#closed) return
    this.#unknownRetries.set(d.dispatch_id, retried)
    this.#disarm(d.dispatch_id)
    this.#armed.set(d.dispatch_id, this.#deps.timers.setTimeout(() => {
      this.#armed.delete(d.dispatch_id)
      const run = this.#check(d.dispatch_id).catch(error => { console.error(`[orkest] 排期 ${d.dispatch_id} 到点检查失败`, error) })
      this.#running.add(run)
      void run.finally(() => this.#running.delete(run))
    }, this.#deps.unknownRetryMs ?? SCHEDULE_UNKNOWN_RETRY_MS))
  }
}
