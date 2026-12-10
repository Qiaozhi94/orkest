/**
 * 探测结论 → 契约形状（FR-001 / FR-009 / AC-013）。
 *
 * 本包不认识「能力位该不该是 true」——那是适配器的知识。这里只提供两件机械保证：
 * 1. `detectionToProbe` 拒绝「声明的探测专属能力位」：`approvals_active` 这类只能由探测得出，
 *    没有本机证据就必须抛，而不是让上层拿一个看起来已经探测过的值（`PROBE_ONLY_CAPABILITY_IDS`）；
 * 2. `detectionFailure` 把离线 / 版本告警翻译成契约的稳定失败分类，消费方不解析自然语言。
 */
import { PROBE_ONLY_CAPABILITY_IDS, executorFailure, isFailureClass } from '@qiaozhi/orkest-contracts'
import type {
  AdapterProbe,
  AdapterRuntimeInfo,
  AuthState,
  CatalogState,
  CapabilityId,
  ExecutorFailure,
  FailureClass,
  ModelEfforts,
  RateLimitWindow,
} from '@qiaozhi/orkest-contracts'

import type { CliDetection } from './types.ts'

/**
 * 运行时信息 + 版本告警。
 *
 * 原实现用一个追加字段承载版本告警；`AdapterRuntimeInfo` 已补上 `versionWarning?`
 * （2026-09-19），故这里退化为别名，保留导出面以免调用方改动。
 */
export type AdapterRuntimeInfoWithWarning = AdapterRuntimeInfo

/** 适配器账户探测（T019 / T023）在探测结论之上补齐的字段。 */
export interface RuntimeInfoExtras {
  readonly auth?: AuthState
  readonly rateLimits?: readonly RateLimitWindow[]
  readonly rateLimitsNote?: string
  /** F014：额度窗口实际读到的时刻（带缓存的适配器必须报，见 `AdapterRuntimeInfo.rateLimitsObservedAt`）。 */
  readonly rateLimitsObservedAt?: number
  readonly availableModels?: readonly string[]
  readonly modelEfforts?: ModelEfforts
  /** 模型目录状态（F033 FR-016）：适配器一律显式报告，见 `AdapterRuntimeInfo.catalog`。 */
  readonly catalog?: CatalogState
  readonly defaultModel?: string
  /** BUG-20261206003：模型显示名（见 `AdapterRuntimeInfo.modelLabels`）。 */
  readonly modelLabels?: Readonly<Record<string, string>>
  /** BUG-20261206003：模型所属 provider 显示名（见 `AdapterRuntimeInfo.modelProviders`）。 */
  readonly modelProviders?: Readonly<Record<string, string>>
  /** F047 FR-008：执行器明确不提供额度时额度行写的话（见 `AdapterRuntimeInfo.rateLimitsUnavailable`）。 */
  readonly rateLimitsUnavailable?: string
  /** F047 FR-008：订阅等级显示名（见 `AdapterRuntimeInfo.subscriptionTier`）。 */
  readonly subscriptionTier?: string
  /** F040 FR-011：文本交接块通道（见 `AdapterRuntimeInfo.hostToolChannel`）。 */
  readonly hostToolChannel?: 'text_block'
}

/** 从探测结论里读出失败分类（离线原因首段；版本告警单独成类）。 */
export function failureClassOf(detection: CliDetection): FailureClass | undefined {
  if (detection.state === 'offline') {
    const head = (detection.reason ?? '').split('：')[0] ?? ''
    return isFailureClass(head) ? head : 'protocol'
  }
  return detection.versionWarning === undefined ? undefined : 'incompatible_version'
}

/** 把探测结论翻译成结构化失败；在线且版本正常时为 `undefined`。 */
export function detectionFailure(detection: CliDetection): ExecutorFailure | undefined {
  const failureClass = failureClassOf(detection)
  if (failureClass === undefined) return undefined
  const message =
    detection.state === 'offline'
      ? (detection.reason ?? `${detection.executorId} 离线`)
      : (detection.versionWarning ?? `${detection.executorId} 版本不在已验证范围内`)
  return executorFailure({ class: failureClass, message })
}

/**
 * 探测结论 → FR-009 的运行时信息。
 * @param detection - `detect()` 的结论。
 * @param runtimeId - 运行时 id（v0.1 恒为 `local`）。
 * @param extras - 适配器账户探测补齐的登录态 / 额度 / 模型。
 */
export function detectionToRuntimeInfo(
  detection: CliDetection,
  runtimeId: string,
  extras: RuntimeInfoExtras = {},
): AdapterRuntimeInfoWithWarning {
  if (detection.state === 'offline') {
    return {
      executorId: detection.executorId,
      runtimeId,
      state: 'offline',
      reason: detection.reason ?? '未知离线原因',
      observedAt: detection.observedAt,
    }
  }
  return {
    executorId: detection.executorId,
    runtimeId,
    state: 'online',
    ...(detection.path === undefined ? {} : { cliPath: detection.path }),
    ...(detection.version === undefined ? {} : { cliVersion: detection.version }),
    ...(detection.versionWarning === undefined ? {} : { versionWarning: detection.versionWarning }),
    ...extras,
    observedAt: detection.observedAt,
  }
}

/**
 * 探测结论 + 适配器的能力探测 → `AdapterProbe`。
 * @throws 探测专属能力位（如 `approvals_active`）被赋值却没有对应证据时抛错。
 */
export function detectionToProbe(
  detection: CliDetection,
  capabilities: Partial<Record<CapabilityId, boolean>> = {},
  reasons: Partial<Record<CapabilityId, string>> = {},
): AdapterProbe {
  for (const id of PROBE_ONLY_CAPABILITY_IDS) {
    if (capabilities[id] !== undefined && reasons[id] === undefined) {
      throw new Error(`能力位 ${id} 只能由运行时探测置位：必须同时给出本机证据（reasons.${id}）`)
    }
  }
  return {
    executorId: detection.executorId,
    state: detection.state,
    ...(detection.state === 'offline' ? { offlineReason: detection.reason ?? '未知离线原因' } : {}),
    capabilities,
    reasons,
    observedAt: detection.observedAt,
  }
}
