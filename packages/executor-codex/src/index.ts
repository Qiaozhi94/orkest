/**
 * `@qiaozhi/orkest-executor-codex` —— codex `app-server` 协议族的执行器适配器
 * （F002 T016 / T017 / T018 / T019；spec FR-002 / FR-004 / FR-007 / FR-008 / FR-009）。
 *
 * 边界（design §2 的职责表，硬约束）：
 * - 本包**不 spawn 进程**：一律经 `ctx.orkestRunner`（→ `ctx.subprocess`），
 *   破了这条 `subprocess-ssh` 那条免费的远程路径会静默作废；
 * - 本包**不写 dsh session、不注册 agent**：那是 `executor-shared` 的事。适配器只交出
 *   描述符、探测结果与一个 `ExecutorSession` 句柄；
 * - 本包**不读不复制凭据文件、不改用户 CLI 的全局配置**：登录态只由 `account/read` 回答，
 *   API key 只经 `env` 注入。
 *
 * 插件行：`inject = ['orkestRunner', 'orkestExecutors']`，`apply()` 用工厂建适配器并注册，
 * 注销与进程回收挂到 `ctx.effect`。测试与真实 CLI 冒烟（T101）直接调 `createCodexAdapter`，
 * 绕过 dsh 容器。
 */

import type { Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { CODEX_DEFAULT_ACCOUNT_ID, codexAccountsOf, codexExecutorIdOf, codexPrivateHomeOf, configValue, withLive } from '@qiaozhi/orkest-contracts'
import type { LocalRunner } from '@qiaozhi/orkest-runner-local'

import { createCodexAdapter } from './adapter.ts'
import type { CodexAdapter, CodexAdapterOptions, ExecutorAdapter } from './types.ts'

export { createCodexAdapter } from './adapter.ts'
export { CodexSession } from './session.ts'
export { CodexConnection, CODEX_TIMEOUTS } from './protocol.ts'
export { CodexEventMapper, inputRequestDraft } from './mapping.ts'
export {
  approvalKindFor,
  approvalResultFor,
  classifyServerRequest,
  MCP_ELICITATION_METHOD,
  USER_INPUT_METHOD,
} from './approvals.ts'
export { approvalsActiveFor, codexDescriptor, codexProbe, CAPABILITY_REASONS, PER_TIER_NOTE } from './capabilities.ts'
export { detectCodex } from './detect.ts'
export { parseAuthState, parseAvailableModels, parseRateLimits, readAccountSnapshot, RATE_LIMITS_NOTE, windowLabel } from './account.ts'
export { CodexError, serviceError, toServiceError } from './errors.ts'
export { EventChannel } from './event-channel.ts'
export { asRecord, describeSandbox, textOf } from './json.ts'
export { resumeThread, startThread, startTurn } from './thread.ts'
export {
  accountReadParams,
  APPROVALS_REVIEWER,
  approvalPolicyFor,
  CLIENT_INFO,
  initializeParams,
  initializedNotification,
  initializeRequest,
  memberApprovalParams,
  modelListParams,
  needsTrustOverride,
  projectTrustConfig,
  rateLimitsReadParams,
  threadResumeParams,
  threadStartParams,
  turnInterruptParams,
  turnStartParams,
  turnSteerParams,
  userInput,
} from './frames.ts'
export {
  CODEX_BIN_ENV,
  CODEX_EXECUTOR_ID,
  CODEX_OWNER_PACKAGE,
  CODEX_VERIFIED_RANGE,
  DEFAULT_SANDBOX,
  DETECTION_TTL_MS,
} from './types.ts'
export type {
  AdapterOpenInput,
  CodexAdapter,
  CodexAdapterOptions,
  CodexApprovalPolicy,
  CodexSandbox,
  CodexTurnOverrides,
  ExecutorAdapter,
  ExecutorSession,
} from './types.ts'
export type { CodexSessionDeps } from './session.ts'
export type { CodexConnectionHooks } from './protocol.ts'
export type { ServerRequestClass } from './approvals.ts'
export type { ThreadDefaults, ThreadEvidence } from './thread.ts'
export type { AccountSnapshot, AccountQueryDeps } from './account.ts'

/** Cordis 插件名（与包名一致）。 */
export const name = '@qiaozhi/orkest-executor-codex'

/** 需要的宿主服务：没有 runner 就没有进程通道；没有注册表就没处注册。 */
export const inject = ['orkestRunner', 'orkestExecutors'] as const

/**
 * 插件行配置（F013 T010、F054 FR-001）：volatile 字段可经 dsh 设置更新。
 * 未经 schema 的普通值（测试与旧调用方）照样读得出（`configValue`）。
 */
export interface Config {
  cliPath?: Volatile<string | undefined> | string
  verifiedRange?: Volatile<string | undefined> | string
  /** stop 之后多久轮次仍未结束就结束进程（毫秒，缺省 10000）。 */
  stopEscalationMs?: Volatile<number | undefined> | number
  /** F054：只保存额外账号 ID。显式空列表关闭预登记。 */
  accounts?: Volatile<readonly string[] | undefined> | readonly string[]
}

export const Config = z.object({
  cliPath: z.string().description('Codex CLI 的绝对路径；留空 = 自动查找（CODEX_BIN → PATH）。下一次探测 / 拉起生效').volatile(),
  verifiedRange: z.string().description('已验证的 CLI 版本范围（semver）；超出只告警。下一次探测生效').volatile(),
  stopEscalationMs: z.natural().description('停止后多久轮次仍未结束就结束进程（毫秒，缺省 10000）。下一次停止生效').volatile(),
  accounts: z.array(z.string()).default([...codexAccountsOf(undefined).accounts])
    .description('额外 Codex 账号 ID。留空列表表示无额外账号').volatile(),
}) as unknown as z<Config>

/**
 * 插件上下文的最小结构视图。
 *
 * **不 augment `@deepseek-ai/cordis` 的 `Context`**：`orkestExecutors` 已由
 * `executor-shared` 声明为完整的 `ExecutorServiceHost`，同名声明必须类型完全一致，
 * 而本包只依赖它的 `register`——用结构化视图既避免合并冲突，也让本包不依赖共享层。
 */
export interface CodexPluginContext {
  readonly orkestRunner: LocalRunner
  readonly orkestExecutors: { register(adapter: ExecutorAdapter): () => void; accountChanged?(executorId: string): void }
  get?(name: 'profileContext'): unknown
  on?(name: 'loader/volatile-update', listener: () => void): unknown
  logger?(name: string): { warn(message: string): void }
  effect(callback: () => () => unknown, label?: string): void
}

/** F033 FR-012：卸载回收的等待上限（Orkest 各插件关闭不超过 3 秒；超限只放弃等待，seam 照样升级 SIGKILL）。 */
export const DISPOSE_BUDGET_MS = 2000

async function disposeWithinBudget(dispose: () => Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([dispose().catch(() => undefined), new Promise<void>(resolve => { timer = setTimeout(resolve, DISPOSE_BUDGET_MS) })])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 插件入口：保留默认适配器，配置变化时差量登记额外账号，卸载时注销并回收会话。
 * @param ctx - 宿主上下文（`inject` 保证两个服务已就绪）。
 * @param config - 执行器与账号配置。
 */
export function apply(ctx: CodexPluginContext, config: Config = {}): void {
  const cliPath = (): string | undefined => configValue<string>(config.cliPath)
  const verifiedRange = (): string | undefined => configValue<string>(config.verifiedRange)
  const logApproval = (line: string): void => { process.stdout.write(`${line}\n`) }
  // F013 T010：取值时现读（不展开这个对象，展开会把 getter 定格）。
  const options: CodexAdapterOptions = withLive({ runner: ctx.orkestRunner, logApproval }, {
    cliPath, verifiedRange, stopEscalationMs: () => configValue<number>(config.stopEscalationMs),
  })
  const adapter: CodexAdapter = createCodexAdapter(options)
  const profile = ctx.get?.('profileContext') as { dir?: unknown } | undefined
  const profileDir = typeof profile?.dir === 'string' && profile.dir.startsWith('/') ? profile.dir : undefined
  const logger = ctx.logger?.('orkest-executor-codex')
  const extra = new Map<string, () => Promise<void>>()
  let problems: readonly string[] = []
  const unregister = ctx.orkestExecutors.register(Object.assign(adapter, {
    descriptor: { ...adapter.descriptor, displayName: CODEX_DEFAULT_ACCOUNT_ID },
    effectiveConfig: () => [
      { label: 'CLI 路径', value: cliPath() ?? '自动查找（PATH）' },
      { label: '已验证版本范围', value: verifiedRange() ?? '缺省' },
      ...problems.map(value => ({ label: '账号配置问题', value })),
    ],
  })) // F014 FR-012；F013：getter，运行时页每次现取
  const syncAccounts = (): void => {
    const checked = codexAccountsOf(configValue(config.accounts))
    for (const problem of checked.problems) if (!problems.includes(problem)) logger?.warn(problem)
    problems = checked.problems
    const requested = new Set(checked.accounts)
    for (const [id, remove] of extra) {
      if (requested.has(id)) continue
      void remove()
      extra.delete(id)
    }
    for (const id of requested) {
      if (extra.has(id)) continue
      const home = profileDir === undefined ? undefined : codexPrivateHomeOf(profileDir, id)
      let current = true
      const handle = createCodexAdapter(withLive({
        runner: ctx.orkestRunner, logApproval, executorId: codexExecutorIdOf(id), privateAccount: { accountId: id, profileDir, isCurrent: () => current },
        onAccountChanged: () => { ctx.orkestExecutors.accountChanged?.(codexExecutorIdOf(id)) },
      }, { cliPath, verifiedRange, stopEscalationMs: () => configValue<number>(config.stopEscalationMs) }))
      const unregisterExtra = ctx.orkestExecutors.register(Object.assign(handle, {
        descriptor: { ...handle.descriptor, displayName: id },
        effectiveConfig: () => [
          { label: '账号 ID', value: id },
          { label: '私有目录', value: home ?? '不可用（读不到 profile 数据根）' },
        ],
      }))
      extra.set(id, async () => {
        current = false
        unregisterExtra()
        await disposeWithinBudget(() => handle.disposeAll())
      })
    }
  }
  syncAccounts()
  ctx.on?.('loader/volatile-update', syncAccounts)
  ctx.effect(() => async () => {
    const removals = [...extra.values()].map(remove => remove())
    extra.clear()
    unregister()
    await Promise.all([disposeWithinBudget(() => adapter.disposeAll()), ...removals])
  }, 'orkest-executor-codex.dispose')
}
