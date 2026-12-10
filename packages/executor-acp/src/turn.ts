/**
 * 轮次驱动（F007 FR-006 / design §5「轮次」「停止与自然结束竞争」）。
 *
 * - 一个会话同时只有一个在途轮次；续派 = 同会话再发 `session/prompt`，引导 = 在飞时再发一次（R-001 D：两个请求
 *   返回同一份结果），**只结算最先到的回执**，其余丢弃——引导不开第二轮（静默失效第 10 条）。
 * - 停止 = `session/cancel` 通知；以回执的 `stopReason` 为准只结算一次。停止前未到终态的工具记 `cancelled`，
 *   该轮 `turn_completed` 不带用量（未知，不照抄 CLI 的 0）。拒绝审批后的 `end_turn` 不是停止。
 * - 在飞无任何进展超过预算（等用户审批时不计）→ `protocol` 并取消；取消后仍无回执 → 回收进程。
 */

import { ExecutorServiceError, steerRejectedEvent } from '@qiaozhi/orkest-contracts'
import type { ClientSideConnection } from '@agentclientprotocol/sdk'
import type { ContextUsage, ExecutorEventDraft, ExecutorState } from '@qiaozhi/orkest-contracts'

import { factsOf, turnUsageOf } from './mapping.ts'
import type { AcpUpdate, ToolLedger } from './mapping.ts'
import { TextHandoffChannel } from './text-handoff.ts'
import type { AcpTextHandoff } from './text-handoff.ts'
import type { PermissionDesk } from './permissions.ts'
import type { AcpTimeouts } from './session.ts'
import type { AcpLaunchPlan, AcpToolCallFacts, TurnOverrides } from './types.ts'

/** 驱动需要的会话面（`AcpSession` 的子集）。 */
export interface TurnHost {
  readonly acpSessionId: string | undefined
  readonly timeouts: AcpTimeouts
  readonly closed: boolean
  emit(draft: ExecutorEventDraft): void
  emitStatus(state: ExecutorState): void
  verify(): { ok: true } | { ok: false; reason: string }
  applyOverrides(overrides: TurnOverrides): Promise<void>
  beforeTurn(tier: TurnOverrides['approvalTier']): Promise<void>
  forbidden(toolCall: AcpToolCallFacts): string | undefined
  terminate(): void
}

/** 驱动的可选项（`AcpSessionOptions` 的子集）。 */
export interface TurnOptions {
  readonly denyEndsTurnNote?: string
  readonly textHandoff?: AcpTextHandoff
  readonly unapprovedResult?: AcpLaunchPlan['unapprovedResult']
  readonly promptFailure?: AcpLaunchPlan['promptFailure']
  readonly forbiddenEndsProcess?: true
}

/** 结果帧：到终态，或带了输出正文（`content` 非空 / `rawOutput`）。 */
function isResultFrame(update: AcpUpdate): boolean {
  if (update.status === 'completed' || update.status === 'failed') return true
  return update.rawOutput !== undefined || (Array.isArray(update.content) && update.content.length > 0)
}

/** 轮次之外命中禁用工具、结束进程时留痕的 raw 来源（F047-CODE-018）。 */
export const FORBIDDEN_OUT_OF_TURN = 'orkest/forbidden-out-of-turn'

export class TurnDriver {
  readonly #host: TurnHost
  /** F014 T016：最近一次 `usage_update` 给出的上下文占用（会话级，不随轮清零）。 */
  #context: ContextUsage | undefined

  /** F014 T016：记下 `usage_update` 的 `used` / `size`（形状不对就忽略，不估算）。 */
  observeUsage(update: Readonly<Record<string, unknown>>): void {
    if (typeof update.used === 'number' && typeof update.size === 'number' && update.size > 0) this.#context = { used: update.used, window: update.size }
  }
  readonly #conn: ClientSideConnection
  readonly #ledger: ToolLedger
  readonly #desk: PermissionDesk
  #turn = 0
  #active = false
  #settled = true
  #stopRequested = false
  #failed = false
  #reverify = false
  #idleTimer: ReturnType<typeof setTimeout> | undefined
  #cancelTimer: ReturnType<typeof setTimeout> | undefined

  /** F040 FR-009：本拉起的 agent 拒绝即结束本轮——给出注明文案时，满足条件的 cancelled 按正常结束结算。 */
  readonly #denyEndsTurnNote: string | undefined
  /** F040 FR-011：文本交接通道（OpenCode 2.x）；本轮结算时在 `turn_completed` 之前解析。 */
  readonly #text: TextHandoffChannel | undefined

  /** F041：逐次审批的运行期闸（拉起计划给出）与已判定过的调用。 */
  readonly #unapprovedResult: TurnOptions['unapprovedResult']
  readonly #judged = new Set<string>()
  readonly #promptFailure: TurnOptions['promptFailure']
  readonly #forbiddenEndsProcess: boolean

  constructor(host: TurnHost, conn: ClientSideConnection, ledger: ToolLedger, desk: PermissionDesk, options: TurnOptions = {}) {
    this.#host = host
    this.#conn = conn
    this.#ledger = ledger
    this.#desk = desk
    this.#denyEndsTurnNote = options.denyEndsTurnNote
    this.#unapprovedResult = options.unapprovedResult
    this.#promptFailure = options.promptFailure
    this.#forbiddenEndsProcess = options.forbiddenEndsProcess === true
    this.#text = options.textHandoff === undefined ? undefined : new TextHandoffChannel(options.textHandoff, draft => { host.emit(draft) })
  }

  get active(): boolean {
    return this.#active
  }

  /** 首轮（start 已完成核验）。 */
  begin(prompt: string): void {
    this.#send(prompt, false)
  }

  /**
   * 续派一轮。
   * @throws ExecutorServiceError `session_busy` / `not_deliverable` / `protocol`（mode 变更后核验不通过）。
   */
  async continueWith(prompt: string, overrides?: TurnOverrides): Promise<void> {
    if (this.#active) throw new ExecutorServiceError({ code: 'session_busy', message: '会话已有一轮在飞：同一时刻只允许一轮' })
    if (prompt.length === 0) throw new ExecutorServiceError({ code: 'not_deliverable', message: '空提示不构成一轮：拒绝而不是发一条空消息' })
    if (this.#reverify) {
      const verdict = this.#host.verify()
      if (!verdict.ok) throw new ExecutorServiceError({ code: 'protocol', message: `会话 agent 已变更，${verdict.reason}` })
      this.#reverify = false
    }
    await this.#host.beforeTurn(overrides?.approvalTier)
    if (overrides?.model !== undefined || overrides?.effort !== undefined) await this.#host.applyOverrides(overrides)
    this.#send(prompt, false)
  }

  /**
   * 引导：在飞轮次里再发一次 prompt（同一轮，回执丢弃）。
   * @throws ExecutorServiceError `not_deliverable` —— 没有在飞轮次（不缓存、不偷偷起新一轮）。
   */
  steer(message: string): void {
    if (!this.#active || this.#failed || this.#stopRequested) {
      throw new ExecutorServiceError({ code: 'not_deliverable', message: '当前没有在飞的轮次：引导是同一轮内的追加，适配器不缓存待投递消息' })
    }
    if (message.length === 0) throw new ExecutorServiceError({ code: 'not_deliverable', message: '空引导不投递' })
    this.#send(message, true)
  }

  /** 停止当前轮：`session/cancel`；终态由回执给出。 */
  async stop(): Promise<void> {
    if (!this.#active) return
    this.#stopRequested = true
    this.#cancel()
  }

  /** `tool_call`：禁用工具即 `protocol` 失败并取消（FR-010）；计划声明 `forbiddenEndsProcess` 时结算本轮并结束进程（F047）。 */
  toolCall(update: AcpUpdate): void {
    this.#host.emit(this.#ledger.call(update))
    const reason = this.#host.forbidden(factsOf(update))
    if (reason === undefined) return
    if (!this.#forbiddenEndsProcess) { this.#fail(reason); return }
    if (this.#active && !this.#failed) { this.#abort(reason); return }
    // F047-CODE-012：不在轮次中（本轮已结束）或本轮已失败、正等取消回执——子代理 / 定时任务本就在轮次之外运行，照样结束进程。
    // 轮次已结算，不补本轮错误；原因以 raw 事件留痕（同进程退出时的 stderr 尾部，轮次之外也记录，F047-CODE-018）
    this.#host.emit({ kind: 'raw', sourceType: FORBIDDEN_OUT_OF_TURN, payload: { message: reason } })
    this.#host.terminate()
  }

  /**
   * `tool_call_update`：交给账本出事件，终态的宿主工具调用走放行旁路；声明了逐次审批的拉起（F041）在结果帧判定——
   * 此前没收到同一 id 的 `request_permission` 却已有结果 → `protocol` 并结束进程（事后发现，见 `#abort`）。
   */
  toolUpdate(update: AcpUpdate): void {
    const id = update.toolCallId ?? ''
    for (const draft of this.#ledger.update(update)) {
      this.#host.emit(draft)
      if (draft.kind === 'tool_result') this.#desk.observeTerminal(id, this.#ledger.titleOf(id), update.status)
    }
    const guard = this.#unapprovedResult
    if (guard === undefined || !this.#active || this.#stopRequested || this.#failed || this.#judged.has(id) || !isResultFrame(update)) return
    this.#judged.add(id)
    if (this.#desk.asked(id)) return
    const reason = guard(this.#ledger.firstFactsOf(id)) // F047 T018：种类与 locations 只取首帧，结果帧不带也照判
    if (reason !== undefined) this.#abort(`${reason}（toolCallId ${id}）`)
  }

  /** 有进展（更新、反向请求、状态变化）：重置无进展计时；`session/update` 同时交给文本交接通道累积正文。 */
  touch(update?: AcpUpdate): void {
    if (update !== undefined) this.#text?.observe(update)
    if (this.#active && !this.#failed && !this.#stopRequested) this.#armIdle()
  }

  /** 会话 agent 变了：下一轮之前重判。 */
  needsReverify(): void {
    this.#reverify = true
  }

  /** 进程退出 / 释放：清计时器；返回是否有轮次在飞。 */
  halt(): boolean {
    const wasActive = this.#active && !this.#settled
    this.#text?.settle(false)
    this.#active = false
    this.#settled = true
    clearTimeout(this.#idleTimer)
    clearTimeout(this.#cancelTimer)
    return wasActive
  }

  #send(text: string, steer: boolean): void {
    const sessionId = this.#host.acpSessionId
    if (sessionId === undefined) throw new ExecutorServiceError({ code: 'not_ready', message: '会话尚未建立' })
    if (!steer) {
      this.#turn += 1
      this.#active = true
      this.#settled = false
      this.#stopRequested = false
      this.#failed = false
      this.#desk.rejectsInTurn = 0
      this.#host.emitStatus('running')
    }
    this.#armIdle()
    const turn = this.#turn
    this.#conn.prompt({ sessionId, prompt: [{ type: 'text', text }] }).then(
      result => { this.#settle(turn, result as { stopReason?: string; usage?: unknown }) },
      (error: unknown) => {
        // 引导那次的 prompt 被拒只影响这句追加，不是本轮失败：轮次仍由主 prompt 的回执结算（F007-CODE-003）；
        // 带原文发出拒收事件，由 Core 把那条引导标为未送达（F007-CODE-020）。
        if (steer) this.#host.emit(steerRejectedEvent({ text, reason: error instanceof Error ? error.message : JSON.stringify(error) }))
        else this.#rejected(turn, error)
      },
    )
  }

  #settle(turn: number, result: { stopReason?: string; usage?: unknown }): void {
    if (turn !== this.#turn || this.#settled) {
      this.#host.emit({ kind: 'raw', sourceType: 'orkest/discarded-prompt-response', payload: result })
      return
    }
    this.#settled = true
    this.#active = false
    clearTimeout(this.#idleTimer)
    clearTimeout(this.#cancelTimer)
    this.#host.emit({ kind: 'raw', sourceType: 'session/prompt', payload: result })
    // F040 FR-009：Orkest 没发过 cancel、本轮有拒绝、回执 cancelled → 是「拒绝即结束本轮」，不是停止。
    const endedByDeny = this.#denyEndsTurnNote !== undefined && !this.#stopRequested && !this.#failed && result.stopReason === 'cancelled' && this.#desk.rejectsInTurn > 0
    if (endedByDeny) this.#host.emit({ kind: 'raw', sourceType: 'orkest/turn-ended-by-deny', payload: { message: this.#denyEndsTurnNote, rejects: this.#desk.rejectsInTurn } })
    const cancelled = this.#stopRequested || this.#failed || (result.stopReason === 'cancelled' && !endedByDeny)
    this.#text?.settle(!cancelled)
    if (cancelled) for (const draft of this.#ledger.settleCancelled()) this.#host.emit(draft)
    if (this.#failed) {
      this.#host.emitStatus('idle')
      return
    }
    if (cancelled) {
      // 停止的权威终态是 `status:stopped`，必须先于 `turn_completed`：会话日志与 Core 都在第一个终态关轮，
      // 反过来会把用户停止记成正常完成（F002-CODE-008；与 Claude `frames.ts` 同序）。
      this.#host.emitStatus('stopped')
      this.#host.emit({ kind: 'turn_completed' })
      return
    }
    const usage = turnUsageOf(result.usage)
    const context = this.#context
    this.#host.emit({ kind: 'turn_completed', ...(usage === undefined ? {} : { usage }), ...(context === undefined ? {} : { context }) })
    this.#host.emitStatus('idle')
  }

  #rejected(turn: number, error: unknown): void {
    if (this.#host.closed || turn !== this.#turn || this.#settled) return
    this.#settled = true
    this.#active = false
    clearTimeout(this.#idleTimer)
    clearTimeout(this.#cancelTimer)
    this.#text?.settle(false)
    for (const draft of this.#ledger.settleCancelled()) this.#host.emit(draft)
    if (!this.#failed) this.#host.emit(this.#promptFailure?.(error) ?? { kind: 'error', code: 'protocol', message: `session/prompt 失败：${error instanceof Error ? error.message : JSON.stringify(error)}` })
    this.#host.emitStatus('idle')
  }

  /**
   * 逐次审批失效（F041）：本轮立刻以 protocol 结算（未到终态的工具记 cancelled）并结束进程——调用已执行，不再给它下一步。
   * 先结算再回收：进程退出时轮次已不在飞，不再叠一条 process_exit。
   */
  #abort(message: string): void {
    this.#failed = true
    this.#host.emit({ kind: 'error', code: 'protocol', message })
    this.#ledger.markStopping()
    this.#desk.cancelAll()
    this.#settled = true
    this.#active = false
    clearTimeout(this.#idleTimer)
    clearTimeout(this.#cancelTimer)
    this.#text?.settle(false)
    for (const draft of this.#ledger.settleCancelled()) this.#host.emit(draft)
    this.#host.emitStatus('idle')
    this.#host.terminate()
  }

  /** 本轮以 protocol 失败：报错、取消，取消后仍无回执即回收进程。只生效一次。 */
  #fail(message: string): void {
    if (this.#failed || !this.#active) return
    this.#failed = true
    this.#host.emit({ kind: 'error', code: 'protocol', message })
    this.#cancel()
  }

  #cancel(): void {
    this.#ledger.markStopping()
    this.#desk.cancelAll()
    clearTimeout(this.#idleTimer)
    const sessionId = this.#host.acpSessionId
    if (sessionId !== undefined) void this.#conn.cancel({ sessionId }).catch(() => undefined)
    clearTimeout(this.#cancelTimer)
    this.#cancelTimer = setTimeout(() => {
      if (this.#settled || this.#host.closed) return
      this.#host.emit({ kind: 'error', code: 'protocol', message: `取消后 ${String(this.#host.timeouts.cancelMs)}ms 未收到 session/prompt 回执：回收进程` })
      this.#host.terminate()
    }, this.#host.timeouts.cancelMs)
    this.#cancelTimer.unref?.()
  }

  #armIdle(): void {
    clearTimeout(this.#idleTimer)
    this.#idleTimer = setTimeout(() => {
      if (!this.#active || this.#settled) return
      if (this.#desk.waiting) { this.#armIdle(); return }
      this.#fail(`轮次 ${String(this.#host.timeouts.turnIdleMs)}ms 无任何进展（首轮无响应或卡住）：取消本轮`)
    }, this.#host.timeouts.turnIdleMs)
    this.#idleTimer.unref?.()
  }
}
