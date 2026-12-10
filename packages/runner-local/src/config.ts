/**
 * F013 T009（`FR-005`、`IR-003`；design §3 表）—— 本机运行时的行配置（Schemastery）。
 *
 * dsh 设置只写 volatile 字段：`cliPaths` 是 `Record`，settings 只沿 object 字段找 volatile（`settings/src/schema.ts:37-47`），
 * 所以**整个字段**声明为 volatile，写入路径 `cliPaths.<executorId>` 才在它下面（F013-DOC-026）。`defaultTimeoutMs` 同为 volatile。
 * 都在使用时现读（下一次探测 / 下一次 `run()`）。`runtimeId`（恒为 local）非 volatile。未经 schema 的普通值照样读得出。
 */
import type { Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'

/** 插件配置（`apply(ctx, config)`）。 */
export interface Config {
  /** 本机运行时 id（v0.1 恒为 `local`）。 */
  runtimeId?: string
  /** 每个 executorId 对应的 CLI 绝对路径（探测时优先于执行器自己的路径、`binEnv` 与 PATH 查找）。热生效。 */
  cliPaths?: Volatile<Record<string, string> | undefined> | Record<string, string>
  /** `run()` 的默认超时（毫秒）。热生效。 */
  defaultTimeoutMs?: Volatile<number | undefined> | number
}

export const Config = z.object({
  runtimeId: z.string().description('本机运行时 id（v0.1 恒为 local）'),
  cliPaths: z.dict(z.string()).default({})
    .description('每个执行器的 CLI 绝对路径（按执行器 id）；设了它，执行器自己的路径设置不起作用。下一次探测 / 拉起生效')
    .volatile(),
  defaultTimeoutMs: z.natural().min(1)
    .description('一次性命令（版本探测等）的默认超时（毫秒）；留空 = 内置缺省。下一次运行生效')
    .volatile(),
}) as unknown as z<Config>

function read<T>(v: unknown): T | undefined {
  return typeof v === 'object' && v !== null && typeof (v as { get?: unknown }).get === 'function' ? (v as { get(): T | undefined }).get() : (v as T | undefined)
}

export function cliPathsOf(config: Config): Readonly<Record<string, string>> {
  return read<Record<string, string>>(config.cliPaths) ?? {}
}

export function defaultTimeoutOf(config: Config): number | undefined {
  const v = read<number>(config.defaultTimeoutMs)
  return v === undefined || !Number.isFinite(v) || v <= 0 ? undefined : v
}
