/**
 * F033 T058（`FR-017`、`UX-002`，D-022）—— 输入框发送键的四种形态（纯判定，供 composer 与测试共用）。
 *
 * | 条件 | 形态 |
 * |---|---|
 * | 唯一 @ 的成员在飞（已交付且执行为 running / waiting_approval），输入为空 | 「■ 停止」（执行器不支持停止则置灰带原因） |
 * | 唯一 @ 的成员还在启动窗口（pending_start），输入为空 | 「撤销」 |
 * | 未 @ 任何人、有成员在跑、输入为空 | 「■ 停止」，点开在跑成员列表 |
 * | 其它（含有字时；@ 的成员在飞且有字 = 发送即由 Core 分流为引导；状态未知照常发送） | 「发送 ▸」 |
 *
 * 状态未知的「重新探测 / 放弃」不在这里，在该派工的消息头（`member-header-ops.tsx`）。排队不提供入口（能力位矩阵不变）。
 * @module @qiaozhi/orkest-core-ui/client/send-key-model
 */
import type { Dispatch, ExecutionRef, ExecutorStatus } from '@qiaozhi/orkest-core-service/types'

import { memberNameOf } from './copy.ts'
import { inflightWhy } from './inflight-model.ts'

export interface InflightItem { readonly dispatch: Dispatch; readonly execution?: ExecutionRef }

export interface StopTarget {
  readonly dispatchId: string
  readonly label: string
  /** 停不了的原因（执行器不支持停止等）；undefined = 可停。 */
  readonly disabledReason?: string
}

export type SendKey =
  | { readonly kind: 'send' }
  | { readonly kind: 'stop'; readonly target: StopTarget }
  | { readonly kind: 'undo'; readonly dispatchId: string }
  | { readonly kind: 'stop_menu'; readonly targets: readonly StopTarget[] }

const RUNNING = new Set(['running', 'waiting_approval', 'waiting_input'])

/** 正在跑（可谈停止）的派工：已交付、执行为 running / waiting_approval / waiting_input（F008）。状态未知不算——它的处置在消息头。 */
export function isRunning(item: InflightItem): boolean {
  return item.dispatch.state === 'submitted' && item.execution !== undefined && RUNNING.has(item.execution.observed_state)
}

function stopTargetOf(item: InflightItem, executors: readonly ExecutorStatus[], executorsLoaded: boolean): StopTarget {
  const executorId = item.execution?.executor_id ?? item.dispatch.combo_snapshot.executor_id ?? '执行器'
  const why = inflightWhy({
    cap: 'stop', executorId, executor: executors.find(e => e.executorId === executorId), executorsLoaded,
    dispatchState: 'submitted', observed: item.execution?.observed_state,
  })
  return { dispatchId: item.dispatch.dispatch_id, label: memberNameOf(item.dispatch.combo_snapshot), ...(why === undefined ? {} : { disabledReason: why }) }
}

/**
 * @param pickedParticipantIds - 输入框当前 @ 的成员（已有成员的 participant id；组合目标没有 id 时不计）。
 * @param pickedCount - 当前 @ 的目标总数（含组合目标）。
 */
export function sendKeyOf(input: {
  readonly body: string
  readonly pickedParticipantIds: readonly string[]
  readonly pickedCount: number
  readonly inflight: readonly InflightItem[]
  readonly executors: readonly ExecutorStatus[]
  readonly executorsLoaded: boolean
}): SendKey {
  if (input.body.trim().length > 0) return { kind: 'send' }
  if (input.pickedCount === 0) {
    const running = input.inflight.filter(isRunning)
    return running.length === 0 ? { kind: 'send' } : { kind: 'stop_menu', targets: running.map(i => stopTargetOf(i, input.executors, input.executorsLoaded)) }
  }
  if (input.pickedCount !== 1 || input.pickedParticipantIds.length !== 1) return { kind: 'send' }
  const pid = input.pickedParticipantIds[0]
  const mine = input.inflight.filter(i => i.dispatch.target_participant_id === pid)
  const pending = mine.find(i => i.dispatch.state === 'pending_start')
  if (pending !== undefined) return { kind: 'undo', dispatchId: pending.dispatch.dispatch_id }
  const running = mine.find(isRunning)
  return running === undefined ? { kind: 'send' } : { kind: 'stop', target: stopTargetOf(running, input.executors, input.executorsLoaded) }
}

/** 输入法组字中的按键的 `keyCode`（WebKit 下输入法确认候选的回车 `isComposing` 可能已是 false，只剩它可认）。 */
export const IME_KEY_CODE = 229

/**
 * 输入框里这一下按键是否该发送：回车、未按 Shift、且不在输入法组字中——`isComposing` 为真或 `keyCode` 为 229
 * 都算组字（F033-CODE-025：只判 `isComposing` 时，WebKit 输入法确认候选的回车会被当成发送）。
 */
export function isSendEnter(e: { readonly key: string; readonly shiftKey: boolean; readonly isComposing: boolean; readonly keyCode: number }): boolean {
  return e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== IME_KEY_CODE
}
