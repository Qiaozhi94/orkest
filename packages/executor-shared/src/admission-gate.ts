/**
 * F055（design §4「派工与在途控制入口」；F055-DOC-002 / F055-CODE-007）：执行器共享层统一准入闸。
 *
 * - 当 Core 注入 `OrkestAdmissionService` 时，所有 start / continue / steer / 直接 followup / 直接 steer / 非只读 takeover
 *   均通过本闸按稳定身份取得或按 `operationId` 复用占位；
 * - 直接续派/引导使用 `withTurnLease`，受理后持续保留占位直至轮次到达终态空闲（whenIdle），绝不在受理返回时提前释放；
 * - 当 profile 声明启用 Core 管理但服务尚未就绪时（`required === true` 且 `service === undefined`）fail closed 拒绝新轮；
 * - 独立使用 `executor-shared`（无 Core）时直接放行，保持向后兼容。
 */

import { admissionRejectionError } from '@qiaozhi/orkest-contracts'
import type { AdmissionLease, AdmissionTarget, OrkestAdmissionService } from '@qiaozhi/orkest-contracts'

export class AdmissionGate {
  private service: OrkestAdmissionService | undefined
  private required = false

  set(service: OrkestAdmissionService | undefined, options?: { readonly required?: boolean }): void {
    this.service = service
    if (options?.required !== undefined) this.required = options.required
  }

  get active(): boolean {
    return this.service !== undefined || this.required
  }

  async withLease<T>(target: AdmissionTarget, fn: (lease?: AdmissionLease) => Promise<T>): Promise<T> {
    if (this.service === undefined) {
      if (!this.required || target.kind === 'reconcile_readonly') return fn(undefined)
      throw admissionRejectionError('management_not_ready', 'CLI 生命周期管理服务尚未就绪，暂不允许开启新轮次', target.executorId)
    }
    const decision = await this.service.acquire(target)
    if (!decision.ok) throw admissionRejectionError(decision.code, decision.reason, target.executorId)
    const lease: AdmissionLease = decision.lease
    try {
      return await fn(lease)
    } finally {
      if (!lease.reused) lease.release()
    }
  }

  /**
   * F055-CODE-007：取得占位后执行受理动作 `fn`；若受理成功且占位非复用，交由 `bindTurnEnd` 持有至轮次终态空闲再释放；
   * 若 `fn` 抛错则立即释放占位。
   */
  async withTurnLease<T>(target: AdmissionTarget, fn: (lease?: AdmissionLease) => Promise<T>, bindTurnEnd: (release: () => void) => void): Promise<T> {
    if (this.service === undefined) {
      if (!this.required || target.kind === 'reconcile_readonly') return fn(undefined)
      throw admissionRejectionError('management_not_ready', 'CLI 生命周期管理服务尚未就绪，暂不允许开启新轮次', target.executorId)
    }
    const decision = await this.service.acquire(target)
    if (!decision.ok) throw admissionRejectionError(decision.code, decision.reason, target.executorId)
    const lease: AdmissionLease = decision.lease
    try {
      const result = await fn(lease)
      if (!lease.reused) bindTurnEnd(() => { lease.release() })
      return result
    } catch (error) {
      if (!lease.reused) lease.release()
      throw error
    }
  }
}
