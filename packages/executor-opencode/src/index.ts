/**
 * `@qiaozhi/orkest-executor-opencode` —— OpenCode 执行器插件（F007，ACP 族第一个实现）。
 *
 * 插件行：`name` / `inject` / `Config` / `apply(ctx, config?)`。`apply()` 只做一件事：用 OpenCode 档案与
 * `orkestRunner.spawn` 造 ACP 适配器，经 `ctx.orkestExecutors.register` 注册；卸载时注销并回收本插件拉起的全部进程。
 * 协议在 `executor-acp`（无 `apply` 的库），本包只含档案。进程一律经 runner（底层 `ctx.subprocess`）。
 */

import type { Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { configValue, withLive } from '@qiaozhi/orkest-contracts'
import { join } from 'node:path'

import type { Context } from '@deepseek-ai/cordis'
import { AcpAdapter, disposeWithinBudget, profileDataDirOf, trackedSpawn } from '@qiaozhi/orkest-executor-acp'
import type { ExecutorAdapter } from '@qiaozhi/orkest-executor-acp'
import type { LocalRunner } from '@qiaozhi/orkest-runner-local'

import { OpencodeProfile } from './profile.ts'
import type { OpencodeProfileOptions } from './profile.ts'
import { openEffortStore } from './effort/store.ts'
import type { DomainFacilityLike } from './effort/store.ts'

export const name = '@qiaozhi/orkest-executor-opencode'

/** 需要的宿主服务：runner 与执行器注册表（与 Claude / Codex 相同）+ 存储域（F040 深度目录的自有 domain）。 */
export const inject = ['orkestRunner', 'orkestExecutors', 'storageDomain'] as const

/** 插件配置（不含任何凭据；改动对下一次拉起生效）。F013 T010：`binary` / `verifiedRange` 为 volatile（dsh 设置可改、现读）。 */
export interface Config {
  /** opencode 路径覆盖（缺省 `OPENCODE_BIN` → PATH）。 */
  binary?: Volatile<string | undefined> | string
  /** 已验证版本范围：只覆盖与其下界同主版本的那一档（缺省 1.x `>=1.18.34 <2.0.0`、2.x `>=2.0.32 <2.3.0`，只覆盖实测过的小版本；超出上界只告警，低于下限不可用）。 */
  verifiedRange?: Volatile<string | undefined> | string
  /** OpenCode 2.x 的私有配置根目录（缺省 profile 数据根下 `orkest/opencode-config/`；都没有则 2.x 不可用，不退回临时目录）。 */
  configRoot?: string
}

/**
 * F013 T010：行配置 schema。`configRoot` **不是** volatile：设置写不进，2.x 隔离前提（#15）不在运行中漂移；改它要改 profile 并重启。
 */
export const Config = z.object({
  binary: z.string().description('OpenCode CLI 的路径；留空 = 自动查找（OPENCODE_BIN → PATH）。下一次探测 / 拉起生效').volatile(),
  verifiedRange: z.string().description('已验证的版本范围：只覆盖与其下界同主版本的那一档；超出上界只告警。下一次探测生效').volatile(),
  configRoot: z.string().description('OpenCode 2.x 的私有配置根目录（缺省 profile 数据根下 orkest/opencode-config/）；只在 profile 配置里改并重启'),
}) as unknown as z<Config>

/** 私有配置根目录在 profile 数据根下的相对位置。 */
export const CONFIG_ROOT_SUBDIR = join('orkest', 'opencode-config')

/** 私有配置根目录：配置优先，其次 profile 数据根（`ProfileContext.dir`）；都没有返回 undefined（2.x 明确不可用）。 */
export function configRootOf(ctx: Context, config: Config): string | undefined {
  if (config.configRoot !== undefined && config.configRoot.length > 0) return config.configRoot
  const dir = profileDataDirOf(ctx)
  return dir === undefined ? undefined : join(dir, CONFIG_ROOT_SUBDIR)
}

export { DISPOSE_BUDGET_MS } from '@qiaozhi/orkest-executor-acp'

/** 注册表的最小结构面（owner 是插件 `executor-shared`，按结构声明、不 value-import）。 */
interface ExecutorRegistryLike {
  register(adapter: ExecutorAdapter): () => void
}

/** 造好的适配器 + 回收入口（插件行与冒烟共用同一条装配路径）。 */
export interface OpencodeAdapterHandle {
  readonly adapter: AcpAdapter
  readonly profile: OpencodeProfile
  /** 回收本适配器拉起、尚未退出的全部进程。 */
  disposeProcesses(): Promise<void>
}

/** 装配：档案 + runner.spawn → ACP 适配器；spawn 经包装记账，卸载时回收。 */
export function createOpencodeAdapter(options: OpencodeProfileOptions & { readonly timeouts?: ConstructorParameters<typeof AcpAdapter>[0]['timeouts'] }): OpencodeAdapterHandle {
  const { spawn, disposeProcesses } = trackedSpawn(spec => options.runner.spawn(spec))
  const profile = new OpencodeProfile(options)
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
 * @param config - `binary` / `verifiedRange`。
 */
export function apply(ctx: Context, config: Config = {}): void {
  const host = ctx as unknown as { orkestRunner: LocalRunner; orkestExecutors: ExecutorRegistryLike; storageDomain: DomainFacilityLike }
  const configRoot = configRootOf(ctx, config)
  const binary = (): string | undefined => configValue<string>(config.binary)
  const verifiedRange = (): string | undefined => configValue<string>(config.verifiedRange)
  // F013 T010：取值时现读（不展开这个对象，展开会把 getter 定格）。
  const handle = createOpencodeAdapter(withLive({
    runner: host.orkestRunner,
    ...(configRoot === undefined ? {} : { configRoot }),
    effortStore: openEffortStore(host.storageDomain, message => { process.stdout.write(`${message}\n`) }),
    effortAutoRead: true,
  }, { binary, verifiedRange }))
  // 启动清扫：只删超过 7 天、全部条目都是符号链接的旧摘要目录（F040-DOC-018）；跳过的写告警。
  if (configRoot !== undefined) {
    void handle.profile.startupSweep().then(skipped => {
      // 与 executor-shared 同口径：dsh web 下 ctx.logger 不刷新到控制台，同时写 stdout。
      for (const note of skipped) process.stdout.write(`[orkest] OpenCode 私有配置目录清扫跳过 ${note}\n`)
    }, () => undefined)
  }
  const unregister = host.orkestExecutors.register(Object.assign(handle.adapter, { effectiveConfig: () => [
    { label: 'CLI 路径', value: binary() ?? '自动查找（OPENCODE_BIN → PATH）' },
    { label: '已验证版本范围', value: verifiedRange() ?? '缺省' },
    ...(configRoot === undefined ? [] : [{ label: '私有配置目录', value: configRoot }]),
  ] })) // F014 FR-012；F013：getter，运行时页每次现取
  ctx.effect(() => async () => {
    unregister()
    // F033 FR-012：可等待、有上限（原来 `void` 发起即返回，卸载不等回收）。
    await disposeWithinBudget(handle.disposeProcesses)
  }, 'orkest-executor-opencode.unregister')
}

export { ACCOUNT_TIMEOUT_MS, AUTH_LIST_ARGS, MODELS_ARGS, RATE_LIMITS_NOTE, parseAuthList, parseModels } from './account.ts'
export { DECLARED, V2_CAPABILITY_OVERRIDES, V2_REASON_OVERRIDES, OPENCODE_DISPLAY_NAME, OPENCODE_EXECUTOR_ID, OPENCODE_OWNER_PACKAGE, PERSISTENT_APPROVAL_UNAVAILABLE, STATIC_REASONS, TIER_EXCEPTIONS, UNPROMPTED_TOOL_CLASSES } from './capabilities.ts'
export { VERIFIED_PERMISSIONS, judgeAgent, judgePermission, summarizeApprovals, verifySessionAgent } from './criterion.ts'
export { CODE_MODE_TOOL_NAME, QUESTION_TOOL_ENV, QUESTION_TOOL_NAME, SERVER_PASSWORD_ENV, forbiddenToolReason, forbiddenToolReasonV2, newServerPassword, withMemberIsolation } from './isolation.ts'
export { CONFIG_CONTENT_ENV, INJECTED_PERMISSION, buildInjection, mergeConfigContent, parseAgentList } from './permission-config.ts'
export { ACP_ARGS_V1, DETECTION_TTL_MS, OPENCODE_BIN_ENV, OpencodeProfile } from './profile.ts'
export { AGENT_LIST_ARGS_V1, AGENT_LIST_ATTEMPTS, AGENT_LIST_TIMEOUT_MS, APPROVALS_CACHE_MS, V1AgentList } from './v1/agent-list.ts'
export { UNRECOGNIZED_ARGS, launchFailure, v2Approvals } from './launch-support.ts'
export { VERIFIED_RANGES, effectiveRanges, judgeVersion } from './version.ts'
export { ACP_ARGS_V2, STANDALONE_FLAG, SYSTEM_CONFIG_DIR, V2_BUILTIN_AGENTS, V2_CODE_MODE_OFF, V2_CONTROLLED_ENV, V2_INJECTED_PERMISSION, buildInjectionV2, injectionAgents, prepareV2Isolation, sessionAgentGate, withV2Isolation } from './v2/launch.ts'
export { CONTENT_FORBIDDEN_KEYS, buildContentV2 } from './v2/content.ts'
export { agentRules, effectOf, executeHidden, globMatch, permissionRules, verifyInjectedContent } from './v2/effective-rules.ts'
export type { V2Isolation } from './v2/launch.ts'
export { LINKED_ASSETS, PROBE_DIR, SWEEP_AGE_MS, ensureProbeDir, frontmatterMode, markdownAgentsOf, preparePrivateConfigDir, privateDirDigestOf, sweepKeepingCurrent, sweepPrivateConfigDirs } from './v2/private-dir.ts'
export type { PrivateConfigDir } from './v2/private-dir.ts'
export { USER_CONFIG_FILE_NAMES, declaredAgents, locateUserConfig, readUserConfigFacts } from './v2/config-sources.ts'
export type { DeclaredAgent, UserConfigLocation } from './v2/config-sources.ts'
export { parseJsonc } from './v2/jsonc.ts'
export { DEFAULT_SENTINEL, EFFORT_DOMAIN_SPEC, EFFORT_UNIT, effortRecordSchemas, memoryEffortStore, openEffortStore, stripDefault } from './effort/store.ts'
export type { EffortStore } from './effort/store.ts'
export { EFFORT_PROBE_STEP_MS, EFFORT_PROBE_TOTAL_MS, EffortCatalog, PROBE_DELETE_MAX_ATTEMPTS, sessionDeleteArgs } from './effort/catalog.ts'
export type { ProbeLaunch } from './effort/catalog.ts'
export { EFFORT_AUTOREAD_COOLDOWN_MS, EffortDirectory } from './effort/directory.ts'
export type { OpencodeMajor, VersionVerdict } from './version.ts'
export type { OpencodeProfileOptions } from './profile.ts'
export { openReadOnly, opencodeDbPath, projectRootOf, readSavedAllowRules, savedRulesGate, savedRulesUnavailable } from './saved-rules.ts'
export { clearCommandsOf } from './saved-rules-clear.ts'
export type { ReadOnlyDb } from './saved-rules.ts'
