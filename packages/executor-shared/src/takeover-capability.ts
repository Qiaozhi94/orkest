/**
 * 显式接管的能力闸（F008 FR-007 / F008-DOC-031，design §4 接管行）。
 *
 * `registry.takeover` 的**第一步**，排在 #19 同实例复活之前：会话所属执行器的生效能力位 `resume` 为 false
 * （zcode：新进程里 `session/resume` 后续派被拒，Q-006）时抛 `unsupported`·`resume`——不复活、不拉起进程、不登记 agent。
 * Core 两个调用方各自处理：续派（`chooseSession`）换会话；重启对账 / 重新探测（`recoverExecution`）只读日志按锚点结算。
 * 只看能力位，不按协议族分支（本包的硬约束）；执行器未注册（卸载）或会话无记录时不在这里判，交给后续接管给出各自的拒绝。
 */

import { ExecutorServiceError } from '@qiaozhi/orkest-contracts'
import type { CapabilityBits, ExecutorId } from '@qiaozhi/orkest-contracts'

import { unsupportedRejection } from './delivery.ts'
import type { OwnedSessionStore } from './owned-session.ts'

export interface ResumeGateDeps {
  /** 本实例里该会话的执行器（agent 在时）。 */
  readonly executorOf: (sessionId: string) => ExecutorId | undefined
  /** 所有权记录（跨实例接管时的唯一来源）。 */
  readonly store: Pick<OwnedSessionStore, 'get'>
  /** 生效能力位（声明 × 探测）；未注册返回 undefined。 */
  readonly capability: (executorId: ExecutorId, id: keyof CapabilityBits) => boolean | undefined
}

/**
 * 能力位 `resume` 为 false 即抛。
 * @throws ExecutorServiceError `unsupported`，`details: { executorId, capability: 'resume' }`（Core 只认这两个结构化字段）。
 */
export async function requireResume(sessionId: string, deps: ResumeGateDeps): Promise<void> {
  const executorId = deps.executorOf(sessionId) ?? (await deps.store.get(sessionId).catch(() => undefined))?.executorId
  if (executorId === undefined) return
  if (deps.capability(executorId, 'resume') === false) throw new ExecutorServiceError(unsupportedRejection(executorId, 'resume', '接管续接（续派会换新会话）'))
}
