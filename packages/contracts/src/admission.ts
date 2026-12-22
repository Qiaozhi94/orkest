/**
 * F055（design §4「派工与在途控制入口」；F055-DOC-002）：统一派工与直接续派准入服务契约。
 * 位于纯契约包 `@qiaozhi/orkest-contracts`，供 `core-service` 提供实现、`executor-shared` 通过 Cordis 注入消费，
 * 遵守静默失效 #5（跨插件不得 value-import 内部实现）。
 */

import { ExecutorServiceError } from './service-api.ts'

export const ADMISSION_REJECTION_CODES = [
  'family_disabled',
  'family_draining',
  'family_cleaning',
  'family_removed',
  'account_reauth_required',
  'account_exiting',
  'account_unregistered',
  'management_corrupted',
  'management_not_ready',
  'binding_mismatch',
] as const

export type AdmissionRejectionCode = typeof ADMISSION_REJECTION_CODES[number]

export type AdmissionKind =
  | 'dispatch'
  | 'steer'
  | 'direct_followup'
  | 'direct_steer'
  | 'takeover_resume'
  | 'reconcile_readonly'

export interface AdmissionTarget {
  readonly executorId: string
  readonly familyId?: string
  readonly accountId?: string
  readonly sessionId?: string
  readonly executionId?: string
  readonly kind: AdmissionKind
  /** Core 已授予占位时透传同一操作 ID，executor-shared 复用而不重复记账。 */
  readonly operationId?: string
  /** 历史会话绑定的生命周期代次（可选）。 */
  readonly generation?: number
}

export interface AdmissionLease {
  readonly leaseId: string
  readonly executorId: string
  readonly familyId: string
  readonly accountId: string
  readonly operationId?: string
  /** F055-CODE-007：授予占位时当前受管家族的生命周期代次（供 executor-shared 写入历史会话所有权）。 */
  readonly generation?: number
  readonly reused: boolean
  release(): void
}

export interface ActiveAdmissionLease {
  readonly leaseId: string
  readonly executorId: string
  readonly familyId: string
  readonly accountId: string
  readonly sessionId?: string
  readonly executionId?: string
  readonly kind: AdmissionKind
  readonly operationId?: string
  readonly acquiredAt: string
}

export type AdmissionDecision =
  | { readonly ok: true; readonly lease: AdmissionLease }
  | { readonly ok: false; readonly code: AdmissionRejectionCode; readonly reason: string }

export interface AdmissionSyncStatus {
  readonly allowed: boolean
  readonly code?: AdmissionRejectionCode
  readonly reason?: string
}

/**
 * Cordis 服务名：`orkestAdmission`。
 * Core 管理能力启用时注册本服务；独立使用 `executor-shared`（无 Core）时不存在该服务。
 */
export interface OrkestAdmissionService {
  acquire(target: AdmissionTarget): Promise<AdmissionDecision>
  checkSync(executorId: string): AdmissionSyncStatus
  activeLeasesOf(familyId: string): readonly ActiveAdmissionLease[]
  /** 历史会话控制校验（停止/审批/提问按已登记执行绑定放行）。 */
  checkControlSync?(binding: { readonly executorId: string; readonly sessionId?: string; readonly executionId?: string }): AdmissionSyncStatus
}

export function admissionRejectionError(code: AdmissionRejectionCode, reason: string, executorId: string): ExecutorServiceError {
  return new ExecutorServiceError({
    code: 'not_ready',
    message: reason,
    details: { kind: 'orkest_admission_denied', admissionCode: code, executorId, reason },
  })
}

export function isAdmissionRejectionError(error: unknown): error is ExecutorServiceError {
  return error instanceof ExecutorServiceError
    && (error.details as { kind?: unknown } | null | undefined)?.kind === 'orkest_admission_denied'
}
