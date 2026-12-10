/**
 * `@qiaozhi/orkest-runner-local` 的公共词汇表（spec T006–T008）。
 *
 * 这里的形状是**冻结的公共 API**：下游适配器（`executor-codex` / `executor-claude-code`）按它调用。
 * 包内不 import dsh-subprocess 的实现，只声明它被用到的那几个字段（`SubprocessRuntimeLike`），
 * 这样同一个 runner 换 provider（local / ssh）时调用代码一行不改，且不需要把上游内部实现
 * value-import 进来（CLAUDE.md 静默失效清单第 5 条）。
 */

import type { CliDetection, CliSpec } from '@qiaozhi/orkest-cli-detection'

/** CLI 探测规格与结论：F033 D-015 起由库包 `orkest-cli-detection` 定义，这里只转出类型（不 re-export 值）。 */
export type { CliDetection, CliSpec }

/** 插件配置（`apply(ctx, config)`）：F013 T009 起是 Schemastery 声明，见 `config.ts`。 */
export type { Config } from './config.ts'

/** 拉起一个进程的完整入参（无默认、无隐式）。 */
export interface SpawnSpec {
  /** argv[0] 是可执行文件；不经 shell 解释。 */
  readonly argv: readonly string[]
  readonly cwd: string
  /**
   * 显式注入的环境变量（合并到 seam 清洗过的父环境之上）。
   * API key 只走这条通道：不读、不复制任何 CLI 凭据文件（DR-002 / NFR-003）。
   */
  readonly env?: Readonly<Record<string, string>>
  /** Remove inherited environment entries after applying explicit values. */
  readonly unsetEnv?: readonly string[]
  /** `terminate()` 的宽限，默认 2000。 */
  readonly graceMs?: number
}

/** 一个经 seam 托管的进程。 */
export interface ManagedProcess {
  /**
   * 子进程 pid。**本机 provider 不上报 pid**（探针实测 `SubprocessHandle` 无该字段），
   * 因此实际恒为 `undefined`；需要 pid 的调用方请让被测进程自报（结论自带「谁在跑」的证据）。
   */
  readonly pid: number | undefined
  /** 写 stdin（是否补 `\n` 由调用方决定）。 */
  write(data: string): void
  /**
   * 关闭 stdin（发 EOF）。`run({ stdinLines })` 用它把有界输入交给 CLI；
   * 常驻协议进程不要调用它。这是对冻结 API 的**追加**成员（冻结面没有 EOF 通道）。
   */
  endStdin(): void
  /** stdout 按行分隔；不丢行、不重排、utf8 解码跨 chunk。 */
  readonly lines: AsyncIterable<string>
  /** stderr 按行分隔。 */
  readonly stderr: AsyncIterable<string>
  /** 回收 managed range（含孙进程）。幂等，已死之上调用不抛。 */
  terminate(): Promise<void>
  /** 等 managed range 空掉；`signal` 先中止则返回 false。 */
  waitForExit(signal?: AbortSignal): Promise<boolean>
  /** 进程退出（正常或被杀）。provider 无法观测时 reject，不伪装成正常退出。 */
  readonly exit: Promise<{ code: number | null }>
  readonly exited: boolean
}

/** 有界运行规格。 */
export interface RunSpec {
  readonly argv: readonly string[]
  readonly cwd: string
  readonly env?: Readonly<Record<string, string>>
  readonly unsetEnv?: readonly string[]
  readonly timeoutMs?: number
  /** 逐行写入 stdin，写完后关闭（有界运行的输入通道）。 */
  readonly stdinLines?: readonly string[]
  /** stdout 行的保留上限，超出即 `truncated`。 */
  readonly maxLines?: number
}

/** 有界运行结论。 */
export interface RunResult {
  readonly code: number | null
  readonly lines: readonly string[]
  readonly stderr: string
  readonly timedOut: boolean
  /** 输出被截断（`maxLines` 上限或退出后未在宽限内读完）。 */
  readonly truncated: boolean
}

/** 本机运行时（`ctx.orkestRunner`）。 */
export interface LocalRunner {
  readonly runtimeId: string
  spawn(spec: SpawnSpec): ManagedProcess
  detect(spec: CliSpec): Promise<CliDetection>
  /**
   * F013：本机运行时配置给某执行器指定的 CLI 路径（`cliPaths.<id>`，现读；没设为 undefined）。探测时它优先于执行器自己的路径；
   * 带「拉起复用探测结论」缓存的适配器把它并进缓存键——设置里改了 runner 的路径，下一次拉起就按新路径重测，不等缓存过期。
   */
  cliPathOverride?(executorId: string): string | undefined
  /**
   * 有界运行；spawn / provider 退出观测失败或 stdout / stderr 读取失败时拒绝。
   * 读取失败先完成既有有界回收尝试；无法确认范围为空时不伪造退出事实。
   * 普通非零退出、无读取错误的 timeout / maxLines 截断仍返回 RunResult。
   */
  run(spec: RunSpec): Promise<RunResult>
  /** 插件卸载 / 进程退出时回收自己拉起的全部进程。 */
  disposeAll(): Promise<void>
}

/** 可写流（seam 的 `SubprocessHandle.stdin` 的最小形状）。 */
export interface WritableLike {
  write(data: string): unknown
  end?(): unknown
  /** 只用于挂一个 error 监听：子进程先死时写 stdin 会异步报错，不接住会掀掉宿主进程。 */
  on?(event: 'error', listener: (error: unknown) => void): unknown
}

/** 可读流（seam 的 `SubprocessHandle.stdout` / `.stderr` 的最小形状）。 */
export interface ReadableLike {
  on(event: 'data', listener: (chunk: unknown) => void): unknown
  on(event: 'end' | 'close', listener: () => void): unknown
  on(event: 'error', listener: (error: unknown) => void): unknown
}

/** 一次 spawn 的同步结论（seam 的 `SubprocessHandle` 的最小形状）。 */
export interface SubprocessHandleLike {
  readonly pid?: number
  readonly stdin?: WritableLike
  readonly stdout?: ReadableLike
  readonly stderr?: ReadableLike
  /** 退出事实（seam 的 `SubprocessOutcome`：`{ exitCode, signal }`）。 */
  readonly done: Promise<unknown>
  terminate(): void
  waitForExit(signal?: AbortSignal): Promise<boolean>
}

/** stdio 布局：三个 pipe（流式协议的唯一形态）。 */
export interface SubprocessStdioLike {
  readonly stdin: 'pipe'
  readonly stdout: 'pipe'
  readonly stderr: 'pipe'
}

/**
 * spawn 入参（seam 的 `SubprocessSpawnSpec` 的最小形状）。
 *
 * `graceMs` 在这里是**必填**：seam 明示「applies no defaults」，每个取值都由调用方决定。
 * 公开面的 `SpawnSpec.graceMs?` 仍是可选的——默认值由 `spawnManaged` 补齐后再交给 seam。
 */
export interface SubprocessSpawnOptionsLike {
  readonly argv: readonly string[]
  readonly cwd: string
  readonly stdio: SubprocessStdioLike
  readonly graceMs: number
  readonly env?: Readonly<Record<string, string | undefined>>
}

/**
 * `ctx.subprocess` seam 的结构化最小类型。
 *
 * 不 value-import `@deepseek-ai/dsh-subprocess` 的任何实现：类型方向只在插件边界
 * （`service.ts`）以 `import type` 引入一次，用于锚定「上游仍满足本形状」。
 */
export interface SubprocessRuntimeLike {
  spawn(options: SubprocessSpawnOptionsLike): SubprocessHandleLike
  /** 可执行文件查找（seam 自带，含远程 provider 的 PATH）。 */
  resolveExecutable?(
    command: string,
    env?: Readonly<Record<string, string>>,
    signal?: AbortSignal,
  ): Promise<string>
}
