/**
 * `@qiaozhi/orkest-cli-detection` —— CLI 探测结论的契约映射与版本解析（F033 D-015）。
 *
 * 库包：**不导出 `apply`、不注册服务、不持有状态**（同 `orkest-host-tools-stub`，架构 §3）。这些纯函数原在插件
 * `runner-local` 里，三个执行器从插件取值违反纪律三（静默失效清单 #5）；迁到这里后 `runner-local` 与执行器都从本包取。
 * `detectCli` 本体（碰 `node:fs`、经 runner 跑版本探测）留在 `runner-local`。
 */
export { formatVersion, parseVersion, satisfiesVersionRange, versionWarningFor, VERSION_PROBE_TIMEOUT_MS } from './version.ts'
export { detectionFailure, detectionToProbe, detectionToRuntimeInfo, failureClassOf } from './contract-bridge.ts'

export type { CliDetection, CliSpec } from './types.ts'
export type { AdapterRuntimeInfoWithWarning, RuntimeInfoExtras } from './contract-bridge.ts'
export type { ParsedVersion } from './version.ts'
