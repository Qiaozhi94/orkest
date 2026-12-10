/**
 * 宿主工具路由（F005 T030 / design §4、DQ-024）。
 *
 * 服务级登记一次，此后本服务拉起的每个非封闭进程（start、takeover）都带上这组工具；
 * 适配器上报的调用在这里按会话盖上「当前轮次」的 executionId 与会话内序号，再交给登记方。
 * 不是 Core 发起的轮次（dsh Chat 直接投递、接管）盖章为空（DOC-084）。
 *
 * 可用性（`hostToolsOf`）：拉起时取适配器声明的清单，收到 `raw{orkest/host-tools}` 后换成确认值。
 */

import { hostToolsAvailabilityOf } from '@qiaozhi/orkest-contracts'
import type { ExecutorEvent, HostToolCall, HostToolRegistration, HostToolVerdict, HostToolsAvailability } from '@qiaozhi/orkest-contracts'

import type { AdapterHostToolCall, AdapterOpenInput, ExecutorSession } from './types.ts'

/** 登记为空时回给模型的判定：不悬挂，也不假装记下了。 */
const NOT_ACCEPTED: HostToolVerdict = Object.freeze({ ok: false, text: '宿主未接收该工具' })
const FAILED: HostToolVerdict = Object.freeze({ ok: false, text: '宿主处理该工具时出错，本次调用未被记录' })

/** 一次待定的盖章：投递成功 `commit`，被拒 `undo`；都只作用于自己这一项，重复调用无效。 */
export interface TurnStamp {
  commit(): void
  undo(): void
}

export class HostToolRouter {
  #registration: HostToolRegistration | null = null
  /** 每个会话已受理的轮次（投递成功才固化到这里）。 */
  readonly #turn = new Map<string, string | undefined>()
  /** 每个会话待定的盖章（按盖章先后）：投递前压入，受理即固化、被拒即移除；当前盖章取最后一项，没有则取已受理的轮次。 */
  readonly #pending = new Map<string, { readonly executionId: string | undefined }[]>()
  readonly #seq = new Map<string, number>()
  readonly #availability = new Map<string, HostToolsAvailability>()
  readonly #log: ((message: string) => void) | undefined

  constructor(log?: (message: string) => void) {
    this.#log = log
  }

  set(registration: HostToolRegistration | null): void {
    this.#registration = registration
  }

  /** 给 `adapter.open` 的宿主工具入参；未登记时返回空对象（入参键集合与 F002 现状一致）。 */
  openInput(sessionId: string): Pick<AdapterOpenInput, 'hostTools' | 'onHostToolCall'> {
    const registration = this.#registration
    if (registration === null || registration.specs.length === 0) return {}
    return { hostTools: registration.specs, onHostToolCall: call => this.#route(sessionId, call) }
  }

  /** 进程拉起后：以它声明的工具初始化可用性（声明不了 → 清空，`hostToolsOf` 回 undefined）。 */
  opened(sessionId: string, session: ExecutorSession): void {
    const declared = session.hostToolsDeclared
    if (declared === undefined) this.#availability.delete(sessionId)
    else this.#availability.set(sessionId, { available: [...declared], ...(session.hostToolChannel === 'text_block' ? { channel: 'text_block' as const } : {}) })
  }

  /**
   * 新一轮开始：记下它的 executionId（非 Core 轮次传 undefined，盖章为空）。盖章必须先于投递——模型可能在受理返回前就调用。
   * 返回的盖章待定：投递成功调 `commit`（固化为已受理的轮次），被适配器当场拒绝（会话忙等）调 `undo`（只移除自己，
   * 当前盖章回到其余待定项或已受理的轮次）。多次被拒投递以任意顺序撤销都回到在飞轮次（F005-CODE-002 / 024）。
   */
  beginTurn(sessionId: string, executionId: string | undefined): TurnStamp {
    const mark = { executionId }
    const pending = this.#pending.get(sessionId) ?? []
    pending.push(mark)
    this.#pending.set(sessionId, pending)
    const remove = (inclusiveOlder: boolean): void => {
      const list = this.#pending.get(sessionId)
      const at = list?.indexOf(mark) ?? -1
      if (list === undefined || at < 0) return
      list.splice(inclusiveOlder ? 0 : at, inclusiveOlder ? at + 1 : 1)
      if (list.length === 0) this.#pending.delete(sessionId)
    }
    return {
      // 受理即固化；比它更早盖章的待定项不可能再是当前轮次（会话一次只受理一轮），一并清掉。
      commit: () => {
        if (!this.#pending.get(sessionId)?.includes(mark)) return
        remove(true)
        this.#turn.set(sessionId, executionId)
      },
      undo: () => { remove(false) },
    }
  }

  #current(sessionId: string): string | undefined {
    const pending = this.#pending.get(sessionId)
    return pending === undefined ? this.#turn.get(sessionId) : pending[pending.length - 1]!.executionId
  }

  /** CLI 报告了实际可用性：换成确认值。 */
  confirm(sessionId: string, availability: HostToolsAvailability): void {
    this.#availability.set(sessionId, availability)
  }

  of(sessionId: string): HostToolsAvailability | undefined {
    return this.#availability.get(sessionId)
  }

  /**
   * 会话事件里与宿主工具有关的两种：可用性报告 → 换成确认值；进程退出 → 当前进程的可用性作废（hostToolsOf 回 undefined，
   * 进程不在手里了；轮次与序号留给之后的接管 / 释放处理，F005-CODE-015）。
   */
  observe(sessionId: string, event: ExecutorEvent): void {
    const availability = hostToolsAvailabilityOf(event)
    if (availability !== undefined) this.confirm(sessionId, availability)
    if (event.kind === 'status' && event.state === 'exited') this.#availability.delete(sessionId)
  }

  forget(sessionId: string): void {
    this.#turn.delete(sessionId)
    this.#pending.delete(sessionId)
    this.#seq.delete(sessionId)
    this.#availability.delete(sessionId)
  }

  async #route(sessionId: string, call: AdapterHostToolCall): Promise<HostToolVerdict> {
    const registration = this.#registration
    if (registration === null) return NOT_ACCEPTED
    const callSeq = (this.#seq.get(sessionId) ?? 0) + 1
    this.#seq.set(sessionId, callSeq)
    const executionId = this.#current(sessionId)
    const stamped: HostToolCall = { ...call, callSeq, ...(executionId === undefined ? {} : { executionId }) }
    try {
      return await registration.onCall(stamped)
    } catch (error) {
      this.#log?.(`[orkest] 宿主工具 ${call.toolName} 的处理失败（${sessionId}）：${String(error)}`)
      return FAILED
    }
  }
}
