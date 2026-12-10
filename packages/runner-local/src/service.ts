/**
 * Cordis 插件面：`name` / `inject` / `apply` + `ctx.orkestRunner` 服务（T006–T008）。
 *
 * `inject = ['subprocess']` 让 Cordis 保证 seam 就绪后才激活本插件——本包的所有进程都来自它。
 *
 * **服务类不得使用 `#private` 字段**：Cordis 跨上下文访问服务时会给别的 ctx 一个 shadow 代理，
 * 代理下访问 `#` 私有字段会抛 `Cannot read private member … whose class did not declare it`
 * （本机 profile boot 实测）。upstream 的 Service 子类一律用 TS `private`，这里跟随同一约定。
 * `apply()` 里把 runner 的回收挂到插件 fiber 上：插件卸载或进程退出时 `disposeAll()`，
 * 不留孤儿进程（NFR-001）。
 */
import { cliPathsOf, defaultTimeoutOf } from './config.ts'
import type { Config } from './config.ts'
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
// 只取类型：既让 Cordis 的 `Context.subprocess` 服务合并在本包可见，也把「上游仍满足本包的
// 结构化最小形状」变成编译期断言（不 value-import 上游实现，见 types.ts 的说明）。
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'

import { detectCli } from './detect.ts'
import { createLocalRunner } from './runner.ts'
import type {
  CliDetection,
  CliSpec,
  LocalRunner,
  ManagedProcess,
  RunResult,
  RunSpec,
  SpawnSpec,
  SubprocessRuntimeLike,
} from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    orkestRunner: LocalRunner
  }
}

/** 插件身份（与包名一致）。 */
export const name = '@qiaozhi/orkest-runner-local'

/** 依赖的 seam：没有 `ctx.subprocess` 就没有进程通道，本插件不该被激活。 */
export const inject = ['subprocess'] as const

/** `ctx.orkestRunner`：本机运行时（探测 + 进程薄适配）。 */
export class LocalRunnerService extends Service implements LocalRunner {
  private readonly runner: LocalRunner
  private readonly structuralSeam: SubprocessRuntimeLike
  /** F013 T009：每次探测现读（设置里改了路径，下一次探测就用新的）。 */
  private readonly cliPaths: () => Readonly<Record<string, string>>

  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'orkestRunner')
    // 上游类型 → 本包的结构化最小类型：任一侧漂移都会让 `npm run typecheck` 变红。
    const upstreamSeam: SubprocessRuntime = ctx.subprocess
    this.structuralSeam = upstreamSeam
    this.cliPaths = () => cliPathsOf(config)
    this.runner = createLocalRunner(this.structuralSeam, {
      ...(config.runtimeId === undefined ? {} : { runtimeId: config.runtimeId }),
      defaultTimeoutMs: () => defaultTimeoutOf(config),
    })
  }

  get runtimeId(): string {
    return this.runner.runtimeId
  }

  spawn(spec: SpawnSpec): ManagedProcess {
    return this.runner.spawn(spec)
  }

  /** 插件级探测：额外认 `config.cliPaths`（每个 executorId 的绝对路径，优先级最高）。 */
  /** F013：`cliPaths.<executorId>` 的现值（见 `LocalRunner.cliPathOverride`）。 */
  cliPathOverride(executorId: string): string | undefined {
    const path = this.cliPaths()[executorId]
    return path === undefined || path === '' ? undefined : path
  }

  detect(spec: CliSpec): Promise<CliDetection> {
    const resolver = this.structuralSeam.resolveExecutable
    return detectCli(
      {
        run: runSpec => this.runner.run(runSpec),
        ...(resolver === undefined ? {} : { resolveExecutable: resolver.bind(this.structuralSeam) }),
        cliPaths: this.cliPaths(),
      },
      spec,
    )
  }

  run(spec: RunSpec): Promise<RunResult> {
    return this.runner.run(spec)
  }

  disposeAll(): Promise<void> {
    return this.runner.disposeAll()
  }
}

/**
 * 插件入口。
 * @param ctx - 宿主 Cordis 上下文（`inject` 保证 `ctx.subprocess` 已就绪）。
 * @param config - `runtimeId` / `cliPaths` / `defaultTimeoutMs`。
 */
export function apply(ctx: Context, config?: Config): void {
  const runner = new LocalRunnerService(ctx, config)
  ctx.effect(() => () => runner.disposeAll(), 'orkest-runner-local.dispose')
}
