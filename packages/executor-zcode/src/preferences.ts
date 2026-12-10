/**
 * 运行时偏好的应答体（F008 FR-003 / design §4 反向请求表）。
 *
 * 运行时在 `session/create`（scope `runtime-materialization`）与首次需要 shell 时（scope `user-execution`）反向请求
 * `session/requestRuntimePreferences`，15s 内不应答即 `-32022`；回 `-32601` 会退到缺省值——缺省值是静默陷阱：
 * - `askUserQuestionAutoResolutionEnabled` 缺省 true：提问 300s 无人作答即以空答案替用户结算（FR-006 静默失效）；
 * - `memoryEnabled` 缺省 true：每轮注入同工作区桌面会话写下的记忆（违反验证独立性与上下文有来源）。
 * 两种 scope 回同一份；单测按深相等锁定（多 / 少一个字段、改一个值都红）。CLI 升级时按 NFR-003 复核 strict schema 字段全集。
 */

export interface ZcodeRuntimePreferences {
  readonly askUserQuestionAutoResolutionEnabled: boolean
  readonly memoryEnabled: boolean
  readonly nativeSearchEnhancementsEnabled: boolean
  readonly modelContextBudgetStrategy: string
}

export const ZCODE_RUNTIME_PREFERENCES: ZcodeRuntimePreferences = Object.freeze({
  askUserQuestionAutoResolutionEnabled: false,
  memoryEnabled: false,
  nativeSearchEnhancementsEnabled: false,
  modelContextBudgetStrategy: 'preflight-v1',
})

/** 偏好请求的两种 scope（实测）。 */
export const PREFERENCE_SCOPES = ['runtime-materialization', 'user-execution'] as const
