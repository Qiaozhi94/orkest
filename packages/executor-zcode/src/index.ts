/**
 * `@qiaozhi/orkest-executor-zcode` —— zcode 执行器插件（F008，自有 app-server 协议族）。
 *
 * 插件行：`name` / `inject` / `Config` / `apply(ctx, config?)`。`apply()` 用 `orkestRunner.spawn` 造适配器，
 * 经 `ctx.orkestExecutors.register` 注册；启动时清理 7 天前残留的私有会话库；卸载时注销并回收本插件拉起的全部进程。
 * 进程一律经 runner（底层 `ctx.subprocess`）。
 */

import type { Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { configValue, withLive } from '@qiaozhi/orkest-contracts'
import { join } from 'node:path'

import type { Context } from '@deepseek-ai/cordis'
import type { LocalRunner } from '@qiaozhi/orkest-runner-local'

import { ZcodeAdapter } from './adapter.ts'
import type { ZcodeAdapterOptions } from './adapter.ts'
import { removePrivateDb, sweepPrivateDbs } from './isolation.ts'
import type { ZcodeProcessLike, ZcodeSpawn } from './transport.ts'
import type { ExecutorAdapter } from './types.ts'

export const name = '@qiaozhi/orkest-executor-zcode'

/** 需要的宿主服务（与其它执行器相同）。 */
export const inject = ['orkestRunner', 'orkestExecutors'] as const

/** 插件配置（namespace `orkest.executor-zcode`；不含任何凭据；改动对下一次拉起生效）。 */
export interface Config {
  /** zcode-app-cli shim 路径覆盖（仍须过 realpath 校验）。 */
  binary?: Volatile<string | undefined> | string
  /** 单轮无事件空闲超时（毫秒，缺省 900000 = 15 分钟）。 */
  turnIdleTimeoutMs?: Volatile<number | undefined> | number
  /** 私有会话库目录（缺省 profile 数据根下 `orkest/zcode-sessions/`）。 */
  sessionDbRoot?: string
  /** 已验证版本范围（超出上限只告警；低于下限拒绝启动）。 */
  verifiedRange?: Volatile<string | undefined> | string
}

/**
 * F013 T010：行配置 schema。`binary` / `verifiedRange` / `turnIdleTimeoutMs` 为 volatile（dsh 设置可改、现读）；
 * `sessionDbRoot` **不是**：设置写不进，私有会话库前提（#16）不在运行中漂移，改它要改 profile 并重启。
 */
export const Config = z.object({
  binary: z.string().description('zcode-app-cli shim 的路径覆盖（仍须过 realpath 校验）；留空 = 自动查找（PATH）。下一次探测 / 拉起生效').volatile(),
  turnIdleTimeoutMs: z.natural().min(1).description('单轮无事件的空闲超时（毫秒，缺省 900000 = 15 分钟）。下一次开会话生效').volatile(),
  sessionDbRoot: z.string().description('私有会话库目录（缺省 profile 数据根下 orkest/zcode-sessions/）；只在 profile 配置里改并重启'),
  verifiedRange: z.string().description('已验证的版本范围（超出上限只告警；低于下限拒绝启动）。下一次探测生效').volatile(),
}) as unknown as z<Config>

/** 卸载回收的等待上限（Orkest 各插件关闭不超过 3 秒；超限只放弃等待）。 */
export const DISPOSE_BUDGET_MS = 2000

/** 私有库目录相对 profile 数据根的位置（D3）。 */
export const SESSION_DB_SUBDIR = join('orkest', 'zcode-sessions')

interface ExecutorRegistryLike {
  register(adapter: ExecutorAdapter): () => void
}

export interface ZcodeAdapterHandle {
  readonly adapter: ZcodeAdapter
  disposeProcesses(): Promise<void>
}

/** 装配：runner.spawn → 适配器；spawn 经包装记账，卸载时回收。 */
export function createZcodeAdapter(options: Omit<ZcodeAdapterOptions, 'spawn'> & { readonly spawn?: ZcodeSpawn }): ZcodeAdapterHandle {
  const live = new Set<ZcodeProcessLike>()
  const base: ZcodeSpawn = options.spawn ?? (spec => options.runner.spawn({ argv: spec.argv, cwd: spec.cwd, ...(spec.env === undefined ? {} : { env: spec.env }) }))
  const spawn: ZcodeSpawn = spec => {
    const proc = base(spec)
    live.add(proc)
    void proc.exit.then(() => { live.delete(proc) }, () => { live.delete(proc) })
    return proc
  }
  // F013 T010：保留取值器（展开会把 getter 定格成当时的值）。
  const adapter = new ZcodeAdapter(Object.defineProperty(Object.defineProperties({}, Object.getOwnPropertyDescriptors(options)), 'spawn', { value: spawn, enumerable: true }) as ZcodeAdapterOptions)
  return {
    adapter,
    // 卸载 = 正常释放（含 dsh 正常关停）：回收进程后删掉它们的私有库（D3）；崩溃不走这里，库留给下次启动按 7 天清理。
    disposeProcesses: async () => {
      const dbs = [...adapter.live]
      await Promise.all([...live].map(p => p.terminate().catch(() => undefined)))
      await Promise.all(dbs.map(removePrivateDb))
    },
  }
}

/** 私有库目录：配置优先，其次 profile 数据根（`ProfileContext.dir`）；都没有返回 undefined（拉起成员时明确失败）。 */
export function sessionDbRootOf(ctx: Context, config: Config): string | undefined {
  if (config.sessionDbRoot !== undefined && config.sessionDbRoot.length > 0) return config.sessionDbRoot
  const profile = ctx.get('profileContext' as never) as { dir?: unknown } | undefined
  return typeof profile?.dir === 'string' ? join(profile.dir, SESSION_DB_SUBDIR) : undefined
}

/**
 * 插件入口。
 * @param ctx - 宿主上下文（`inject` 保证 `orkestRunner` 与 `orkestExecutors` 已就绪）。
 * @param config - 见 {@link Config}。
 */
export function apply(ctx: Context, config: Config = {}): void {
  const host = ctx as unknown as { orkestRunner: LocalRunner; orkestExecutors: ExecutorRegistryLike }
  const sessionDbRoot = sessionDbRootOf(ctx, config)
  const binary = (): string | undefined => configValue<string>(config.binary)
  const verifiedRange = (): string | undefined => configValue<string>(config.verifiedRange)
  const turnIdle = (): number | undefined => configValue<number>(config.turnIdleTimeoutMs)
  // F013 T010：取值时现读（不展开这个对象，展开会把 getter 定格）。
  const handle = createZcodeAdapter(withLive({
    runner: host.orkestRunner,
    ...(sessionDbRoot === undefined ? {} : { sessionDbRoot }),
  }, { binary, verifiedRange, timeouts: () => { const ms = turnIdle(); return ms === undefined ? undefined : { turnIdleMs: ms } } }))
  if (sessionDbRoot !== undefined) void sweepPrivateDbs(sessionDbRoot, { live: handle.adapter.live }).catch(() => undefined)
  const unregister = host.orkestExecutors.register(Object.assign(handle.adapter, { effectiveConfig: () => [
    { label: 'CLI 路径', value: binary() ?? '自动查找（PATH）' },
    { label: '单轮空闲超时', value: `${String(turnIdle() ?? 900_000)} 毫秒` },
    ...(sessionDbRoot === undefined ? [] : [{ label: '私有会话库目录', value: sessionDbRoot }]),
    { label: '已验证版本范围', value: verifiedRange() ?? '缺省' },
  ] })) // F014 FR-012；F013：getter，运行时页每次现取
  ctx.effect(() => async () => {
    unregister()
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([handle.disposeProcesses(), new Promise<void>(resolve => { timer = setTimeout(resolve, DISPOSE_BUDGET_MS) })])
    clearTimeout(timer)
  }, 'orkest-executor-zcode.unregister')
}

export { HOST_TOOLS_SERVER_NAME, ZcodeAdapter, launchFailure } from './adapter.ts'
export type { ZcodeAdapterOptions } from './adapter.ts'
export { DECLARED, HOOK_WARNING, LOW_RISK_NOTE, PERSISTENT_APPROVAL_UNAVAILABLE, STATIC_REASONS, UNPROMPTED_TOOL_CLASSES, ZCODE_DISPLAY_NAME, ZCODE_EXECUTOR_ID, ZCODE_OWNER_PACKAGE, tierExceptionsOf } from './capabilities.ts'
export { APP_SERVER_ARGS, SHIM_SUFFIX, isShimRealpath, resolveCarrier } from './carrier.ts'
export { MESSAGE_ENABLED_ENV, SESSION_DB_PATH_ENV, ZCODE_DENIED_TOOLS, mergeDenylist, withZcodeIsolation } from './isolation.ts'
export { ZCODE_RUNTIME_PREFERENCES } from './preferences.ts'
export { DEFAULT_VERIFIED_RANGE, MIN_VERIFIED_VERSION, ZCODE_BIN_ENV } from './probe.ts'
export { ZcodeSession } from './session.ts'
