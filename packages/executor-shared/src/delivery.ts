/**
 * 投递纪律（spec FR-007 / design §5、「静默失效清单」第 5 条的前置）。
 *
 * 不变量：**适配器与共享层都不缓存待投递消息**——收到追加时要么立即投递给 CLI，
 * 要么立即以结构化原因拒绝。一旦内部缓存，`inbox` 上报为空就成了假话：dsh 会显示
 * 「已发送」而消息其实还在我们内存里（spec Q-002 的决策）。
 *
 * 同步 / 异步的分界（dsh 的 `Agent.steer` 是同步签名，必须尊重）：
 * - **同步可判定**的拒绝（能力位为 false、没有活跃会话、会话不在运行）→ 立刻抛
 *   `ExecutorServiceError`，调用方（命令路径）能当场看到原因；
 * - 投递本身是异步的 → 由调用方 await；适配器返回的拒绝同样带结构化 code。
 * 两条路径都**不写「已接受」**（不 append 用户消息），所以不会留下幽灵行。
 */

import {
  ExecutorServiceError,
  type CapabilityBits,
  type CapabilityId,
  type ServiceRejection,
} from '@qiaozhi/orkest-contracts'

import type { TurnOverrides } from './types.ts'

/** dsh `UserMessage` 的结构化最小视图（不 import dsh 运行时类型，保持可单测）。 */
export interface UserMessageLike {
  readonly id?: string
  readonly source?: { readonly kind?: string; readonly rpcId?: string }
  readonly content?: readonly { readonly type?: string; readonly text?: string }[]
}

/** 从 dsh 用户消息里取纯文本（取不到时如实 JSON 化，便于排查）。 */
export function userMessageText(message: unknown): string {
  const content = (message as UserMessageLike | undefined)?.content
  if (Array.isArray(content)) {
    const text = content
      .filter(part => part?.type === 'text')
      .map(part => part.text ?? '')
      .join('')
    if (text.length > 0) return text
  }
  try {
    return JSON.stringify(message ?? null)
  } catch {
    return String(message)
  }
}

/** 从 dsh 用户消息里取幂等用的 `source.rpcId`（没有就不带去重键）。 */
export function userMessageRequestId(message: unknown): string | undefined {
  return (message as UserMessageLike | undefined)?.source?.rpcId
}

const EMPTY: readonly never[] = Object.freeze([])

/**
 * 最小 `inbox`：恒空。
 *
 * 恒空是**事实**而不是占位——投递纪律保证消息不在我们这里排队；dsh 的权威队列帧
 * 因此永远为空，客户端不会留下幽灵 steering 行（spec Q-002 已核对上游实现）。
 * 变更方法全部是 no-op：真正的排队语义属于 Dispatch 层（ADR-0009 §5），不在适配器里。
 */
export class MinimalInbox {
  /** 恒空：没有任何待执行轮次的消息。 */
  get nextTurn(): readonly never[] {
    return EMPTY
  }

  /** 恒空：没有任何待注入下一步的消息。 */
  get nextStep(): readonly never[] {
    return EMPTY
  }

  /** 没有待取消内容，恒为 no-op。 */
  clear(): void {}

  /** 不接受入队：排队追加在 v0.1 不存在（能力位 `queue_followup` 为 false）。 */
  append(): void {}

  /** 不接受插队：同上。 */
  prepend(): void {}

  /** 没有可替换的待投递消息。 */
  replace(): boolean {
    return false
  }
}

/** 投递目标：适配器会话的控制面（`steer` / `continue`）。 */
export interface DeliveryTarget {
  steer(text: string): Promise<void>
  continue(text: string, overrides?: TurnOverrides): Promise<void>
}

/** 投递结论：要么已投递，要么带结构化原因的拒绝。 */
export type DeliveryOutcome =
  | { readonly kind: 'delivered' }
  | { readonly kind: 'rejected'; readonly rejection: ServiceRejection }

/** 能力位不成立时的结构化拒绝（可读原因含执行器 id，供 UI 直接展示）。 */
export function unsupportedRejection(executorId: string, id: CapabilityId, action: string): ServiceRejection {
  return {
    code: 'unsupported',
    message: `${executorId} 不支持${action}：能力位 ${id} 为 false（以运行时探测为准）`,
    details: { executorId, capability: id },
  }
}

/**
 * 同步前置检查：能力位为 false 时立刻抛（dsh 的 `Agent.steer` 是同步签名）。
 * @param capabilities - 合并后的生效能力位。
 * @param id - 需要的能力位。
 * @param action - 给用户看的动作名（例如「引导追加」）。
 * @param executorId - 执行器 id。
 */
export function requireCapability(
  capabilities: CapabilityBits,
  id: CapabilityId,
  action: string,
  executorId: string,
): void {
  if (!capabilities[id]) throw new ExecutorServiceError(unsupportedRejection(executorId, id, action))
}

/** 引导追加：能投就投，投不出去就结构化拒绝——两条路都不写「已接受」。 */
export async function deliverSteer(
  target: DeliveryTarget,
  text: string,
  capabilities: CapabilityBits,
  executorId: string,
): Promise<DeliveryOutcome> {
  requireCapability(capabilities, 'steer_followup', '引导追加', executorId)
  try {
    await target.steer(text)
    return { kind: 'delivered' }
  } catch (error) {
    return { kind: 'rejected', rejection: toRejection(error) }
  }
}

/**
 * 起一轮（`followup` / `send` 到下一轮）。
 *
 * 这里**不设能力位闸**：能力词表里没有「能起一轮」这一位，而起一轮是所有适配器的
 * 基本盘（连不上就由适配器抛结构化拒绝）。`steer` 才需要闸——`steer_followup` 是
 * 真实的协议差异（zcode 实测为 false）。
 */
export async function deliverTurn(
  target: DeliveryTarget,
  text: string,
  overrides?: TurnOverrides,
): Promise<DeliveryOutcome> {
  try {
    await target.continue(text, overrides)
    return { kind: 'delivered' }
  } catch (error) {
    return { kind: 'rejected', rejection: toRejection(error) }
  }
}

/** 把任意异常折成结构化拒绝（不吞原始文本）。 */
export function toRejection(error: unknown): ServiceRejection {
  if (error instanceof ExecutorServiceError) return error.toRejection()
  const message = error instanceof Error ? error.message : String(error)
  return { code: 'protocol', message }
}
