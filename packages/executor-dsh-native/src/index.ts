/**
 * `@qiaozhi/orkest-executor-dsh-native` —— dsh 原生成员执行器插件（F041）。
 *
 * 插件行：`name` / `inject` / `Config` / `apply(ctx, config?)`。`apply()` 只做一件事：用 dsh 原生档案与 `orkestRunner.spawn`
 * 造 ACP 适配器（协议在无 `apply` 的库包 `executor-acp`，以参数注入差异，不复制），经 `ctx.orkestExecutors.register` 注册；
 * 卸载时注销并回收本插件拉起的全部进程。进程一律经 runner（底层 `ctx.subprocess`，#1）。
 * 随 Core bundle 装载（spec Q-002，T019）；每次拉起私有 profile 进程之前过隔离核验（`isolation-gate.ts`，#50），不过即不可用。
 */

import type { Context, Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { configValue, withLive } from '@qiaozhi/orkest-contracts'
import { AcpAdapter, disposeWithinBudget, trackedSpawn } from '@qiaozhi/orkest-executor-acp'
import type { AcpTimeouts, ExecutorAdapter } from '@qiaozhi/orkest-executor-acp'
import type { LocalRunner } from '@qiaozhi/orkest-runner-local'

import { DshNativeProfile } from './profile.ts'
import type { DshNativeProfileOptions } from './profile.ts'
import type { CredentialDescriber } from './provider-sync.ts'
import { hostEntryOf } from './dsh-entry.ts'

export const name = '@qiaozhi/orkest-executor-dsh-native'

/** 需要的宿主服务：runner 与执行器注册表（与其它执行器相同）。 */
export const inject = ['orkestRunner', 'orkestExecutors'] as const

/** 插件配置（不含任何凭据）。`dshBin` 为 volatile（dsh 设置可改、现读，下一次探测 / 拉起生效）。 */
export interface Config {
  /** dsh CLI 入口（`bin.js`）覆盖；缺省 `DSH_BIN` → 宿主自己的 dsh 安装。 */
  dshBin?: Volatile<string | undefined> | string
}

export const Config = z.object({
  dshBin: z.string().description('dsh CLI 入口（bin.js）的路径；留空 = 用宿主自己的 dsh 安装（或环境变量 DSH_BIN）。下一次探测 / 拉起生效').volatile(),
}) as unknown as z<Config>

export { DISPOSE_BUDGET_MS } from '@qiaozhi/orkest-executor-acp'

/** 注册表的最小结构面（owner 是插件 `executor-shared`，按结构声明、不 value-import，#5）。 */
interface ExecutorRegistryLike {
  register(adapter: ExecutorAdapter): () => void
}

/** 造好的适配器 + 回收入口（插件行与测试共用同一条装配路径）。 */
export interface DshNativeAdapterHandle {
  readonly adapter: AcpAdapter
  readonly profile: DshNativeProfile
  /** 回收本适配器拉起、尚未退出的全部进程。 */
  disposeProcesses(): Promise<void>
}

/** 装配：档案 + runner.spawn → ACP 适配器；spawn 经包装记账，卸载时回收。 */
export function createDshNativeAdapter(options: DshNativeProfileOptions & { readonly timeouts?: Partial<AcpTimeouts> }): DshNativeAdapterHandle {
  const { spawn, disposeProcesses } = trackedSpawn(spec => options.runner.spawn(spec))
  const profile = new DshNativeProfile(options)
  const adapter = new AcpAdapter({ profile, spawn, ...(options.timeouts === undefined ? {} : { timeouts: options.timeouts }) })
  return {
    adapter,
    profile,
    disposeProcesses,
  }
}

/**
 * 插件入口。
 * @param ctx - 宿主上下文（`inject` 保证 `orkestRunner` 与 `orkestExecutors` 已就绪）。
 * @param config - `dshBin`。
 */
export function apply(ctx: Context, config: Config = {}): void {
  const host = ctx as unknown as { orkestRunner: LocalRunner; orkestExecutors: ExecutorRegistryLike }
  const profileContext = ctx.get('profileContext' as never) as { name?: unknown; home?: unknown; installAnchor?: unknown } | undefined
  const owner = typeof profileContext?.name === 'string' && typeof profileContext.home === 'string' ? { name: profileContext.name, home: profileContext.home } : undefined
  const hostEntry = hostEntryOf(typeof profileContext?.installAnchor === 'string' ? profileContext.installAnchor : undefined) ?? process.argv[1]
  const dshBin = (): string | undefined => configValue<string>(config.dshBin)
  // 宿主凭据服务（dsh base 组合的 credentials-local）：只用 describe 判 key 的生效层，取值时现读；没有就不判（#9）。
  const credentials = (): CredentialDescriber | undefined => ctx.get('credentials' as never) as CredentialDescriber | undefined
  // F013 T010：取值时现读（不展开这个对象，展开会把 getter 定格）。
  const handle = createDshNativeAdapter(withLive({
    runner: host.orkestRunner,
    ...(owner === undefined ? {} : { owner }),
    entryInputs: { hostEntry },
    credentials,
  }, { dshBin }))
  const unregister = host.orkestExecutors.register(Object.assign(handle.adapter, { effectiveConfig: () => [
    { label: 'dsh 入口', value: dshBin() ?? `自动（DSH_BIN → 宿主安装${hostEntry === undefined ? '' : `：${hostEntry}`}）` },
    ...(owner === undefined ? [] : [{ label: '私有成员 profile', value: `orkest-member-${owner.name}` }]),
  ] }))
  ctx.effect(() => async () => {
    unregister()
    await disposeWithinBudget(handle.disposeProcesses)
  }, 'orkest-executor-dsh-native.unregister')
}

export { DECLARED, DSH_NATIVE_DESCRIPTOR, DSH_NATIVE_DISPLAY_NAME, DSH_NATIVE_EXECUTOR_ID, DSH_NATIVE_OWNER_PACKAGE, PERSISTENT_APPROVAL_UNAVAILABLE, PROCESS_BOUND_TIERS, STATIC_REASONS, STRICT_UNSUPPORTED_REASON, TIER_EXCEPTIONS, UNPROMPTED_TOOL_CLASSES, UNSUPPORTED_TIERS } from './capabilities.ts'
export { acpModelValueOf, advertisedModelsOf, orkestModelOf, catalogOf, currentModelOf, effortsOf, nativeModelLabelOf } from './catalog.ts'
export type { AdvertisedModel, NativeCatalog } from './catalog.ts'
export { DSH_BIN_ENV, DSH_CLI_PACKAGE, VERIFIED_DSH_VERSIONS, VERSION_TIMEOUT_MS, hostEntryOf, isDshCli, judgeDshVersion, locateDsh, parseDshVersion } from './dsh-entry.ts'
export type { DshEntry, EntryInputs } from './dsh-entry.ts'
export { DUMP_TIMEOUT_MS, SETTINGS_PENDING_REASON, createIsolationGate, expectedConfigOf, loadRowsSnapshot } from './isolation-gate.ts'
export type { RowsSnapshot, VersionSnapshot } from './isolation-gate.ts'
export { ENV_ONLY_KEY_NOTE, ENV_SOURCE, LITERAL_KEY_REASON, envOnlyKeyProviders, hasLiteralSecret, keyRefsOf, routesOf } from './provider-sync.ts'
export type { CredentialDescriber, RouteSync, SkippedProvider } from './provider-sync.ts'
export type { MemberLaunchCheck, MemberLaunchGate, MemberLaunchVerdict } from './launch-gate.ts'
export { CREATE_TIMEOUT_MS, DATA_ROOTS_PATCH, MEMBER_PROFILE_PREFIX, PROBE_DIR, STAGING_INFIX, dataRootsPatchOf, ensureMemberProfile, missingPackageJsonReason, memberArgvOf, memberEnvOf, memberPathsOf, memberProfileNameOf, ownerDumpArgvOf, removeProbeSession } from './member-profile.ts'
export type { MemberProfilePaths, RunLike } from './member-profile.ts'
export { APPROVALS_ACTIVE_REASON, DETECTION_TTL_MS, DSH_ACP_AGENT_NAME, DshNativeProfile, HOST_TOOL_PREFIX, PROBE_STEP_MS, RATE_LIMITS_NOTE } from './profile.ts'
export type { DshNativeProfileOptions } from './profile.ts'
export { JS_TAG, JsExpr, canonicalOf, configOf, differingPaths, duplicateIdsOf, enabledRowsOf, parseDump, yamlOf } from './dump-config.ts'
export type { DumpRow } from './dump-config.ts'
export { ACP_TEMPLATE_DEFAULT, DISABLED_ROWS, SANDBOX_MODE, approvalConfigOf, guardedFilesOf, memberProfilePatchOf, sandboxPolicyConfigOf, sha256Of, tierPatchOf, writeLaunchFiles, writeProfilePatch } from './member-patches.ts'
export type { MemberRoutes } from './member-patches.ts'
export { promptFailureOf, resetsAtOf } from './failure-map.ts'
