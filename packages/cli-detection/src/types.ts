/**
 * CLI 探测的公共词汇（F033 D-015 自 `runner-local/src/types.ts` 迁入）。
 *
 * `runner-local` 的 `detectCli` 产出 {@link CliDetection}，各执行器按 {@link CliSpec} 描述自己的 CLI；
 * 两边共用本库包的映射与版本函数，不再从插件 `runner-local` 取值（静默失效清单 #5）。
 */

/** CLI 探测规格。 */
export interface CliSpec {
  readonly executorId: string
  /** 指向 CLI 可执行文件的环境变量名，例如 `'CODEX_BIN'`。 */
  readonly binEnv: string
  /** PATH 上的候选名，例如 `['codex']`。 */
  readonly binNames: readonly string[]
  /** 版本探测参数，默认 `['--version']`。 */
  readonly versionArgs?: readonly string[]
  /** 已验证版本范围，例如 `'>=0.150.0 <0.200.0'`。 */
  readonly verifiedRange?: string
}

/** CLI 探测结论（离线时 `reason` 必填；版本过低时 `versionWarning` 必须非空）。 */
export interface CliDetection {
  readonly executorId: string
  readonly state: 'online' | 'offline'
  /** 离线原因（缺二进制 / 版本探测失败），首段是失败分类词。 */
  readonly reason?: string
  readonly path?: string
  readonly version?: string
  /** 版本低于 `verifiedRange` 时的显式告警——不得静默按旧协议跑。 */
  readonly versionWarning?: string
  readonly observedAt: number
}
