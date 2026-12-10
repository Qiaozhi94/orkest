/**
 * `@qiaozhi/orkest-executor-claude-code` —— claude `-p` stream-json 协议族适配器（F002 T020–T023）。
 *
 * 插件行：`name` / `inject` / `Config` / `apply(ctx, config?)`。
 * `apply()` 只做一件事——用 {@link createClaudeAdapter} 造适配器并注册到执行器注册表
 * （`ctx.orkestExecutors`），注销与进程回收挂 `ctx.effect`（F033 FR-012：卸载时回收本插件拉起的进程，有上限）。smoke 与测试直接调工厂，
 * 绕过 dsh 容器走的是**同一条装配路径**。
 *
 * 边界（design §2）：本包不写 dsh session、不注册 agent、不 spawn 进程——进程一律经
 * `ctx.orkestRunner`（`LocalRunner` → `ctx.subprocess`）。
 */

import type { Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { configValue, withLive } from '@qiaozhi/orkest-contracts'
import type { Context } from '@deepseek-ai/cordis'
import type { LocalRunner } from '@qiaozhi/orkest-runner-local'

import type { ClaudeCodeAdapter } from './adapter.ts'
import { createClaudeAdapter } from './adapter.ts'
import type { ExecutorAdapter } from './types.ts'
import { reclaimingRunner } from './reclaim.ts'
import { createClaudeQuotaReader } from './quota.ts'

export const name = '@qiaozhi/orkest-executor-claude-code'

/** 需要的宿主服务：没有 runner 就没有进程通道，没有注册表就无处交付适配器。 */
export const inject = ['orkestRunner', 'orkestExecutors'] as const

/** 插件配置。 */
export interface Config {
  /** CLI 绝对路径（缺省走 `CLAUDE_BIN` → PATH 查找）。热生效（F013 T010）。 */
  cliPath?: Volatile<string | undefined> | string
  /** 已验证版本范围（超出只告警，不自动降级协议）。热生效。 */
  verifiedRange?: Volatile<string | undefined> | string
  /** stop 之后多久轮次仍未结束就结束进程（毫秒，缺省 10000）。热生效。 */
  stopEscalationMs?: Volatile<number | undefined> | number
}

/** F013 T010：行配置 schema——三个字段都是 volatile，可在 dsh 设置「执行器」页改。 */
export const Config = z.object({
  cliPath: z.string().description('Claude Code CLI 的绝对路径；留空 = 自动查找（CLAUDE_BIN → PATH）。下一次探测 / 拉起生效').volatile(),
  verifiedRange: z.string().description('已验证的 CLI 版本范围（semver）；超出只告警。下一次探测生效').volatile(),
  stopEscalationMs: z.natural().description('停止后多久轮次仍未结束就结束进程（毫秒，缺省 10000）。下一次停止生效').volatile(),
}) as unknown as z<Config>

/**
 * 注册表的最小结构面。
 *
 * owner 是 `@qiaozhi/orkest-executor-shared`；本包的冻结依赖清单里没有它，因此按结构声明，
 * 而不是 value-import 共享库的实现（CLAUDE.md 静默失效清单第 5 条）。
 */
interface ExecutorRegistryLike {
  register(adapter: ExecutorAdapter): () => void
}

/**
 * 插件入口。
 * @param ctx - 宿主上下文（`inject` 保证 `orkestRunner` 与 `orkestExecutors` 已就绪）。
 * @param config - `cliPath` / `verifiedRange` / `stopEscalationMs`。
 */
export function apply(ctx: Context, config: Config = {}): void {
  const host = ctx as unknown as { orkestRunner: LocalRunner; orkestExecutors: ExecutorRegistryLike }
  // F033 FR-012：spawn 记账，卸载时回收本插件拉起、尚未退出的进程（经 runner → ctx.subprocess，有上限）。
  const reclaiming = reclaimingRunner(host.orkestRunner)
  const cliPath = (): string | undefined => configValue<string>(config.cliPath)
  const verifiedRange = (): string | undefined => configValue<string>(config.verifiedRange)
  const stopEscalationMs = (): number | undefined => configValue<number>(config.stopEscalationMs)
  // F013 T010：取值时现读（不展开这个对象，展开会把 getter 定格）。
  const adapter = createClaudeAdapter(withLive({
    runner: reclaiming.runner,
    // F014 FR-007：订阅额度只读读取（读之前不发任何请求；代理由 dsh 进程级策略决定）。
    quota: createClaudeQuotaReader({ log: line => (ctx as unknown as { logger?: (name: string) => { debug?(m: string): void } }).logger?.('orkest-executor-claude-code').debug?.(line) }),
  }, { cliPath, verifiedRange, stopEscalationMs }))
  const unregister = host.orkestExecutors.register(Object.assign(adapter, { effectiveConfig: () => [
    { label: 'CLI 路径', value: cliPath() ?? '自动查找（CLAUDE_BIN → PATH）' },
    { label: '已验证版本范围', value: verifiedRange() ?? '缺省' },
    { label: '停止后强制结束', value: `${String(stopEscalationMs() ?? 10_000)} 毫秒` },
  ] })) // F014 FR-012；F013：getter，运行时页每次现取
  ctx.effect(() => async () => {
    unregister()
    await reclaiming.reclaim()
  }, 'orkest-executor-claude-code.unregister')
}

export {
  CLAUDE_BIN_ENV,
  CLAUDE_EXECUTOR_ID,
  CLAUDE_OWNER_PACKAGE,
  ClaudeCodeAdapter,
  DEFAULT_VERIFIED_RANGE,
  claudeProjectDirFor,
  createClaudeAdapter,
  hostToolsMcpConfig,
} from './adapter.ts'
export {
  REQUIRED_CLAUDE_FLAGS,
  REQUIRED_PERMISSION_FLAGS,
  MODS_ISOLATION_FLAGS,
  STRICT_ASK_TOOLS,
  buildClaudeArgs,
  buildSealedClaudeArgs,
  containsSequence,
  hasApprovalSurface,
  memberSettingsFlags,
} from './args.ts'
export { AUTH_STATUS_ARGS, AUTH_TIMEOUT_MS, MODELS_QUERY_ARGS, MODELS_QUERY_REQUEST, MODELS_TIMEOUT_MS, RATE_LIMITS_NOTE, parseInitializeModels, authFromStatusJson, parseAuthStatus } from './account.ts'
export { claudeModelLabelOf, parseInitializeModelLabels } from './model-labels.ts'
export { CROSS_SESSION_ISOLATION_ENV, CROSS_SESSION_PROBE_TOOL, crossSessionBreach, MAINTAIN_WORKING_DIR_ENV, MEMBER_PROCESS_ENV, NO_BACKGROUND_TASKS_ENV, withCrossSessionIsolation } from './isolation.ts'
export { approvalKindForTool, approvalSubjectOf, mapClaudeFrame, toTokenUsage } from './mapping.ts'
export { TIER_EXCEPTIONS, UNPROMPTED_TOOL_CLASSES, buildProbe } from './probe.ts'
export {
  PROMPTABLE_TOOLS,
  SETTINGS_RELATIVE_PATH,
  coversAllPromptableTools,
  describeAllowSurface,
  entryCoversTool,
  readAllowSurface,
} from './settings.ts'
export { ClaudeSession, HANDSHAKE_TIMEOUT_MS } from './session.ts'
export { STOP_ESCALATION_MS } from './stop-escalation.ts'
export { RECLAIM_BUDGET_MS, reclaimingRunner } from './reclaim.ts'

/** 适配器类型（本包对冻结 `ExecutorAdapter` 的结构镜像，见 `types.ts` 的说明）。 */
export type ClaudeAdapter = ClaudeCodeAdapter
export type { AdapterOpenInput, AdapterSealedOpenInput, ClaudeAdapterOptions, ExecutorAdapter, ExecutorSession } from './types.ts'
export type { AllowSurface } from './settings.ts'
