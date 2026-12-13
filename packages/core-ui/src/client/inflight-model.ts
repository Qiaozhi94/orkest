/**
 * 在飞区三个入口（引导追加 / 排队追加 / 停止）的置灰原因（T026 / CODE-008）：纯判定，四种来源不得互相冒充——
 * - 执行器状态还没读到（页面刚打开，真实环境首次探测要几秒）→「正在读取执行器状态…」；
 * - 读到了但没有这个执行器 →「<id> 未加载：会话只读」；
 * - 能力位 false →「<执行器> 不支持<能力>：<原因>」（层二·执行器不支持，原因只取执行器给的）；
 * - 当前状态不允许（启动窗口内 / 状态未知 / 引导需要正在运行）。
 * @module @qiaozhi/orkest-core-ui/client/inflight-model
 */
import { codexAccountOfExecutor } from '@qiaozhi/orkest-contracts'
import type { ExecutorStatus } from '@qiaozhi/orkest-core-service/types'

import { capabilityReasonOf, capable, GREYOUT_COPY } from './copy.ts'

export interface InflightWhyInput {
  readonly cap: string
  readonly executorId: string
  readonly executor: ExecutorStatus | undefined
  readonly executorsLoaded: boolean
  readonly dispatchState: 'pending_start' | 'submitted'
  readonly observed: string | undefined
}

/**
 * 「本机不经审批」说明（F003 FR-010 / F007 UX-003）。Codex 的探测按缺省档评估，
 * `on-request` 无法预判是否来问时也会报告 false。这份诊断留在运行时能力表。
 */
export function approvalsNoteOf(executor: ExecutorStatus | undefined): string | undefined {
  if (executor === undefined || !capable(executor, 'approvals') || capable(executor, 'approvals_active')) return undefined
  if (codexAccountOfExecutor(executor.executorId) !== undefined) return undefined
  return `本机不经审批：${capabilityReasonOf(executor.capabilityReasons, 'approvals_active')}`
}

/** 入口不可用的原因；可用返回 undefined。 */
export function inflightWhy(input: InflightWhyInput): string | undefined {
  const { cap, executor } = input
  if (executor === undefined) {
    return input.executorsLoaded ? GREYOUT_COPY.state(`${input.executorId} 未加载：会话只读`) : GREYOUT_COPY.state('正在读取执行器状态…')
  }
  if (!capable(executor, cap)) return GREYOUT_COPY.unsupported(executor, cap)
  if (cap === 'queue_followup') return undefined
  if (input.dispatchState === 'pending_start') return GREYOUT_COPY.state('还在启动窗口内：可以撤销，交付后才能引导或停止')
  if (input.observed === undefined || input.observed === 'unknown') return GREYOUT_COPY.state('执行状态未知：先重新探测')
  if (cap === 'steer_followup' && input.observed !== 'running') return GREYOUT_COPY.state('引导需要一轮正在运行')
  return undefined
}
