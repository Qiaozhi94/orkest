/**
 * F020 T004 — Cordis 服务 `orkestAttention`（服务端，通知插件 inject 它；spec IR-001 / DR-003，design §4「IR-001」）。
 *
 * 只读：提醒由 Core 派生（`orkestProjection.attention` 同一个 `attentionItems(snapshot, now)`，含 `weak`），插件不重算、不写 Core 记录。
 * 背后是 Core 的同一门控（`CoreGate`）：
 * - `current()` 就绪前 / 启动失败 / 关停后抛 `CoreGateError`——**不返回空数组**：空数组会被读成「全部提醒都消失了」，
 *   插件据此把未结束的出现全部结束掉，且不报错；
 * - `changes(signal)` 就绪前挂起（不抛），就绪后复用 `core.changes()` 的合并节拍（就绪时先产出一次）；`signal` 取消、
 *   Core 关闭、启动失败即结束（静默失效 #25）。
 */
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import type { AttentionItem } from '@qiaozhi/orkest-core-domain'

import { abortable } from './abortable.ts'
import type { CoreGate } from './gate.ts'

/**
 * 插件看到的一条提醒：`AttentionItem`（`taskId` 已是 Room 现属任务，`effectiveTaskOf`，#38）加任务 / 会话标题。
 * 任务标题与任务列表同一口径（没有标题取目标首行）；无任务时不带 `taskTitle`。
 */
/** F056 T031：提醒关联的具体待答请求身份（审批或提问）。 */
export interface AttentionRequestRef {
  readonly kind: 'approval' | 'input'
  readonly executionId: string
  readonly requestId: string
}

export type AttentionView = AttentionItem & {
  readonly taskTitle?: string
  readonly roomTitle?: string
}

/** `orkestAttention` 的接口（design §4 IR-001）。 */
export interface OrkestAttentionApi {
  /** 当前全部 Room 的提醒（与 taskList / watchRoom 同一派生，含 weak）；Core 未就绪时抛 `CoreGateError`。 */
  current(): readonly AttentionView[]
  /** F056 T031：当前各派工关联的具体待答请求身份（审批 / 提问），供通知收件箱请求级定位使用。 */
  requestsByDispatch?(): ReadonlyMap<string, readonly AttentionRequestRef[]>
  /** 提醒可能变化时产出；`signal` 取消或 Core 关闭即结束。 */
  changes(signal?: AbortSignal): AsyncIterable<void>
}

export class OrkestAttention extends Service implements OrkestAttentionApi {
  private readonly gate: Pick<CoreGate, 'core' | 'require' | 'settled'>

  constructor(ctx: Context, config: { readonly gate: Pick<CoreGate, 'core' | 'require' | 'settled'> }) {
    super(ctx, 'orkestAttention')
    this.gate = config.gate
  }

  current(): readonly AttentionView[] {
    return this.gate.require().projection.attentionViews()
  }

  requestsByDispatch(): ReadonlyMap<string, readonly AttentionRequestRef[]> {
    const core = this.gate.require()
    const inbox = typeof core.actionInbox === 'function' ? core.actionInbox() : []
    const byDispatch = new Map<string, AttentionRequestRef[]>()
    for (const entry of inbox) {
      if (entry.ref.kind !== 'dispatch') continue
      const list = byDispatch.get(entry.ref.id) ?? []
      for (const a of entry.approvals ?? []) list.push({ kind: 'approval', executionId: a.executionId, requestId: a.requestId })
      for (const inp of entry.inputs ?? []) list.push({ kind: 'input', executionId: inp.executionId, requestId: inp.requestId })
      if (list.length > 0) byDispatch.set(entry.ref.id, list)
    }
    return byDispatch
  }

  async *changes(signal?: AbortSignal): AsyncIterable<void> {
    if (!await settledOrAborted(this.gate.settled(), signal)) return
    const core = this.gate.core
    if (core === undefined) return // 启动失败 / 已关停：没有可等的变化
    if (typeof core.watchActionInbox === 'function') {
      for await (const _ of core.watchActionInbox(signal)) yield
      return
    }
    yield* abortable(core.changes(), signal)
  }
}

/** 等门控离开启动中；先被取消则返回 false。 */
async function settledOrAborted(settled: Promise<void>, signal: AbortSignal | undefined): Promise<boolean> {
  if (signal === undefined) { await settled; return true }
  if (signal.aborted) return false
  let onAbort: (() => void) | undefined
  const aborted = new Promise<false>(resolve => { onAbort = () => { resolve(false) }; signal.addEventListener('abort', onAbort, { once: true }) })
  try {
    return await Promise.race([settled.then(() => !signal.aborted), aborted])
  } finally {
    if (onAbort !== undefined) signal.removeEventListener('abort', onAbort)
  }
}
