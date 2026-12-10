/**
 * `@qiaozhi/orkest-runner-local` —— 本机运行时（F002 T006 / T007 / T007b / T008）。
 *
 * 一句话：**CLI 探测（路径 / 版本）留在本包，进程一律经 `ctx.subprocess`**；探测结论的契约映射与版本解析在库包
 * `orkest-cli-detection`（F033 D-015），本包与执行器都从那里取。
 * 自己 `child_process.spawn` 会让 `subprocess-ssh` 那条免费的远程路径静默作废
 * （ADR-0009 修订记录 P-SUBPROC、design §2 职责表），所以本包没有任何 spawn 代码。
 *
 * 对外三件套：插件身份（`name` / `inject` / `apply` / `Config`）、服务 `ctx.orkestRunner`
 * （`LocalRunner`）、以及不依赖 Cordis 的工厂 `createLocalRunner`（供测试与库内复用）。
 */
export { apply, inject, LocalRunnerService, name } from './service.ts'
// F013 T009：行配置 schema（dsh 设置据此写 volatile 字段；loader 按它校验）。
export { Config } from './config.ts'
export { createLocalRunner, DEFAULT_MAX_LINES, DEFAULT_TIMEOUT_MS, DISPOSE_ALL_BUDGET_MS } from './runner.ts'
export { detectCli } from './detect.ts'
export { DEFAULT_GRACE_MS } from './process.ts'

export type {
  CliDetection,
  CliSpec,
  LocalRunner,
  ManagedProcess,
  ReadableLike,
  RunResult,
  RunSpec,
  SpawnSpec,
  SubprocessHandleLike,
  SubprocessRuntimeLike,
  SubprocessSpawnOptionsLike,
  SubprocessStdioLike,
  WritableLike,
} from './types.ts'
export type { DetectDeps } from './detect.ts'
// F033 D-015：检测映射与版本解析迁到库包 `orkest-cli-detection`；这里只转出类型，**不 re-export 值**——
// 否则「从插件取值」的旧写法继续可用，门禁 `check:plugin-imports` 就失去意义（静默失效清单 #5）。
export type { AdapterRuntimeInfoWithWarning, ParsedVersion, RuntimeInfoExtras } from '@qiaozhi/orkest-cli-detection'
