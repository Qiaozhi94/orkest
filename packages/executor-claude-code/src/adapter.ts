/**
 * `claude-code` 适配器（T020–T023 的装配面）。
 *
 * 职责（design §2 的边界）：**只做协议**——探测、启动参数、帧的映射与会话状态机。
 * 进程来自 `runner`（`LocalRunner` → `ctx.subprocess`），dsh session 与 agent 注册归
 * `executor-shared`，本包一行都不碰。
 *
 * 装配只有一条路径：`apply()` 与 smoke 都调用 {@link createClaudeAdapter}，
 * 不存在第二份「插件里那样装、测试里这样装」的分叉。
 */

import { ExecutorServiceError, capabilityBits, executorFailure } from '@qiaozhi/orkest-contracts'
import type {
  AdapterProbe,
  AdapterRuntimeInfo,
  AuthState,
  CatalogState,
  ExecutorDescriptor,
} from '@qiaozhi/orkest-contracts'
import { detectionFailure, detectionToRuntimeInfo } from '@qiaozhi/orkest-cli-detection'
import type { CliDetection, CliSpec, RuntimeInfoExtras } from '@qiaozhi/orkest-cli-detection'
import type { ManagedProcess, RunSpec } from '@qiaozhi/orkest-runner-local'

import { AUTH_STATUS_ARGS, AUTH_TIMEOUT_MS, MODELS_CACHE_MS, parseAuthStatus } from './account.ts'
import { quotaExtras, type QuotaRead } from './quota.ts'
import { queryModelCatalog } from './models.ts'
import type { ModelCatalog } from './models.ts'
import { homedir } from 'node:os'
import { join } from 'node:path'

import type { HostToolSpec, ModelEfforts } from '@qiaozhi/orkest-contracts'
import { HOST_TOOLS_STUB_PATH, hostToolsStubLaunch } from '@qiaozhi/orkest-host-tools-stub'

import { buildClaudeArgs, buildSealedClaudeArgs } from './args.ts'
import { withCrossSessionIsolation } from './isolation.ts'
import { TIER_EXCEPTIONS, UNPROMPTED_TOOL_CLASSES, buildProbe } from './probe.ts'
import type { AllowSurface } from './settings.ts'
import { readAllowSurface } from './settings.ts'
import { ClaudeSession } from './session.ts'
import type { AdapterOpenInput, AdapterSealedOpenInput, ClaudeAdapterOptions, ExecutorAdapter } from './types.ts'

/** 适配器 id（注册表里叫 `claude-code`，与包名区分）。 */
export const CLAUDE_EXECUTOR_ID = 'claude-code'

/** 拥有该适配器的包（审计用）。 */
export const CLAUDE_OWNER_PACKAGE = '@qiaozhi/orkest-executor-claude-code'

/** 指向 CLI 可执行文件的环境变量（与 `detect()` 的候选顺序一致）。 */
export const CLAUDE_BIN_ENV = 'CLAUDE_BIN'

/**
 * 默认已验证范围。
 *
 * 依据：F001 T001 记录的本机版本 `claude 2.1.274`，以及该版本上实测的握手 / 流式 / 追加 /
 * 停止 / 审批 / resume 六项结论。超出该 minor 线只**显式告警**（`versionWarning`），
 * 不自动降级协议；配置可放宽。
 */
export const DEFAULT_VERIFIED_RANGE = '>=2.1.0 <2.2.0'

/** 一次探测的完整快照：CLI 结论 + 本机 allow 面 + 登录态（`runtimeInfo` 复用，不重复跑 CLI）。 */
interface ProbeSnapshot {
  readonly detection: CliDetection
  readonly allow: AllowSurface
  readonly auth: AuthState
  /** CLI 自己给的可用模型（initialize 应答）；读不出为 `undefined`。 */
  readonly models?: readonly string[]
  /** CLI 自己给的每模型可选深度（BUG-20260929003）；读不出为 `undefined`。 */
  readonly efforts?: ModelEfforts
  /** 模型目录状态（F033 FR-016）；离线时不查目录、为 `undefined`。 */
  readonly catalog?: CatalogState
  /** BUG-20261206003：模型显示名与 CLI 默认模型（initialize 应答）；读不出为 `undefined`。 */
  readonly labels?: Readonly<Record<string, string>>
  readonly defaultModel?: string
  /** F014 FR-007：本次读到的订阅额度；离线或未注入读取器时为 `undefined`。 */
  readonly quota?: QuotaRead
}

export class ClaudeCodeAdapter implements ExecutorAdapter {
  readonly descriptor: ExecutorDescriptor
  readonly #options: ClaudeAdapterOptions
  #snapshot: ProbeSnapshot | undefined
  /** 模型列表缓存（CLI 路径 + 版本 → 列表 + 取得时刻）：列表极少变，而探测每次都跑。 */
  #modelsCache: { readonly key: string; readonly at: number; readonly catalog: ModelCatalog } | undefined

  constructor(options: ClaudeAdapterOptions) {
    this.#options = options
    this.descriptor = {
      id: CLAUDE_EXECUTOR_ID,
      ownerPackage: CLAUDE_OWNER_PACKAGE,
      protocolFamily: 'claude_stream_json',
      capabilities: capabilityBits({
        resume: true,
        stream_events: true,
        approvals: true,
        steer_followup: true,
        stop: true,
        // F014 FR-007：额度经 oauth/usage 只读读取；读不出时探测为 false，「声明与探测不一致」如实给出原因（F014-DOC-015）。
        rate_limits: true,
        // 以下几位声明为 false：approvals_active（探测专属，由探测给出本机结论）/ queue_followup /
        // structured_output；per_turn_model / per_turn_effort 为 false 是因为模型与深度只随启动参数下发，续派换不了
        //（continue 带覆盖即 unsupported，见 probe.ts 的原因）
      }),
      unprompted_tool_classes: UNPROMPTED_TOOL_CLASSES,
      tier_exceptions: TIER_EXCEPTIONS,
      // F018 design §5.5：严格档的 permissions.ask 随进程启动注入，进程存活期间改不了
      process_bound_tiers: ['strict'],
    }
  }

  /** 探测：CLI 路径 / 版本 / 登录态 + 本机 allow 面 → 能力位与可读原因。 */
  async probe(options?: { readonly force?: boolean }): Promise<AdapterProbe> {
    const snapshot = await this.#refresh(options?.force === true)
    return buildProbe({ detection: snapshot.detection, allow: snapshot.allow, ...(snapshot.quota === undefined ? {} : { quota: snapshot.quota }) })
  }

  /**
   * 探测结果 → FR-009 的运行时信息（额度口径写进 `rateLimitsNote`）。
   *
   * `probe` 只用于触发一次新鲜探测（若调用方还没探测过）；结论一律取自本适配器的快照，
   * 因为 `AdapterProbe` 不含路径 / 版本 / 登录态——那是 `AdapterRuntimeInfo` 的字段。
   */
  async runtimeInfo(probe: AdapterProbe): Promise<AdapterRuntimeInfo> {
    void probe
    const snapshot = this.#snapshot ?? (await this.#refresh())
    const extras: RuntimeInfoExtras = { auth: snapshot.auth, ...quotaExtras(snapshot.quota), ...(snapshot.models === undefined ? {} : { availableModels: snapshot.models }), ...(snapshot.efforts === undefined ? {} : { modelEfforts: snapshot.efforts }), ...(snapshot.catalog === undefined ? {} : { catalog: snapshot.catalog }), ...(snapshot.labels === undefined ? {} : { modelLabels: snapshot.labels }), ...(snapshot.defaultModel === undefined ? {} : { defaultModel: snapshot.defaultModel }) }
    return detectionToRuntimeInfo(snapshot.detection, this.#options.runner.runtimeId, extras)
  }

  /**
   * 起会话并受理第一轮。
   *
   * 返回即「已受理」：不等待握手完成、更不等待轮次结束（R-001 回灌第 2 条）。
   * 离线（缺二进制 / 未登录 / 版本探测失败）在启动**之前**以结构化失败抛出（不挂起、不吞错）。
   */
  async open(input: AdapterOpenInput): Promise<ClaudeSession> {
    const snapshot = await this.#refreshOrFail()
    const failure = detectionFailure(snapshot.detection)
    if (failure !== undefined) {
      throw new ExecutorServiceError({
        code: failure.class,
        message: failure.message,
        ...(failure.detail === undefined ? {} : { details: failure.detail }),
      })
    }
    const binary = snapshot.detection.path
    if (binary === undefined) {
      throw new ExecutorServiceError({
        code: 'missing_binary',
        message: '探测结论为在线却没有 CLI 路径，拒绝启动（不回退到自建查找）',
      })
    }

    const args = buildClaudeArgs({
      ...(input.model === undefined ? {} : { model: input.model }),
      ...(input.effort === undefined ? {} : { effort: input.effort }),
      ...(input.resumeSessionId === undefined ? {} : { resumeSessionId: input.resumeSessionId }),
      ...(this.#options.extraArgs === undefined ? {} : { extraArgs: this.#options.extraArgs }),
      ...(input.hostTools === undefined || input.hostTools.length === 0 ? {} : { mcpConfig: hostToolsMcpConfig(input.hostTools) }),
      ...(input.approvalTier === undefined ? {} : { approvalTier: input.approvalTier }),
    })
    // 隔离项最后合并，调用方 env 顶不掉（ADR-0012 决策 2）；因此 env 恒非空、总是注入。
    const env = withCrossSessionIsolation(this.#options.env, input.env)
    let process: ManagedProcess
    try {
      process = this.#options.runner.spawn({ argv: [binary, ...args], cwd: input.workspace, env })
    } catch (error) {
      // 未分类异常一律落 protocol 并**保留原文**（TR-003 / design §7），不得吞。
      throw this.#asFailure(error)
    }
    const session = new ClaudeSession({
      executorId: CLAUDE_EXECUTOR_ID,
      executionId: input.executionId,
      process,
      prompt: input.prompt,
      workspace: input.workspace,
      ...(input.resumeSessionId === undefined ? {} : { resumeSessionId: input.resumeSessionId }),
      ...(input.hostTools === undefined || input.hostTools.length === 0 ? {} : { hostTools: input.hostTools }),
      ...(input.onHostToolCall === undefined ? {} : { onHostToolCall: input.onHostToolCall }),
      ...(this.#options.stopEscalationMs === undefined ? {} : { stopEscalationMs: this.#options.stopEscalationMs }),
    })
    // 握手 / 首轮在后台推进：`open()` 不承诺轮次终态（终态只由 turn_completed / error 给出）。
    void session.start()
    return session
  }

  /**
   * 一次性封闭执行（F005 T007）：进程在共享层新建的空临时 cwd 里拉起；init 帧的工具核验在运行期完成
   * （init 在首条 user 消息之后才到），越界报 `SEALED_VIOLATION_CODE`，共享层据此判 `sealed_failed`。
   */
  async openSealed(input: AdapterSealedOpenInput): Promise<ClaudeSession> {
    const snapshot = await this.#refreshOrFail()
    const failure = detectionFailure(snapshot.detection)
    if (failure !== undefined) {
      throw new ExecutorServiceError({ code: failure.class, message: failure.message, ...(failure.detail === undefined ? {} : { details: failure.detail }) })
    }
    const binary = snapshot.detection.path
    if (binary === undefined) {
      throw new ExecutorServiceError({ code: 'missing_binary', message: '探测结论为在线却没有 CLI 路径，拒绝启动（不回退到自建查找）' })
    }
    const args = buildSealedClaudeArgs({
      ...(input.model === undefined ? {} : { model: input.model }),
      ...(input.effort === undefined ? {} : { effort: input.effort }),
      mcpConfig: hostToolsMcpConfig(input.hostTools),
    })
    const env = withCrossSessionIsolation(this.#options.env)
    let process: ManagedProcess
    try {
      process = this.#options.runner.spawn({ argv: [binary, ...args], cwd: input.workspace, env })
    } catch (error) {
      throw this.#asFailure(error)
    }
    const session = new ClaudeSession({
      executorId: CLAUDE_EXECUTOR_ID,
      executionId: 'sealed',
      process,
      prompt: input.prompt,
      workspace: input.workspace,
      hostTools: input.hostTools,
      onHostToolCall: input.onHostToolCall,
      sealed: { projectDir: claudeProjectDirFor(input.workspace, this.#options.claudeProjectsDir) },
      ...(this.#options.stopEscalationMs === undefined ? {} : { stopEscalationMs: this.#options.stopEscalationMs }),
    })
    void session.start()
    return session
  }

  /** 探测本身抛了（seam 不可用等）：分类后抛出，不把裸异常漏给调用方。 */
  async #refreshOrFail(): Promise<ProbeSnapshot> {
    try {
      return await this.#refresh()
    } catch (error) {
      throw this.#asFailure(error)
    }
  }

  /** 任意异常 → 结构化失败（未分类落 protocol，保留原始文本）。 */
  #asFailure(error: unknown): ExecutorServiceError {
    if (error instanceof ExecutorServiceError) return error
    const failure = executorFailure(error)
    return new ExecutorServiceError({
      code: failure.class,
      message: failure.message,
      ...(failure.detail === undefined ? {} : { details: failure.detail }),
    })
  }

  /** CLI 探测规格；适配器级 `cliPath` 作为 PATH 候选里的**首选**（由 seam 解析成 canonical 路径）。 */
  #cliSpec(): CliSpec {
    const names = this.#options.cliPath === undefined ? ['claude'] : [this.#options.cliPath, 'claude']
    return {
      executorId: CLAUDE_EXECUTOR_ID,
      binEnv: CLAUDE_BIN_ENV,
      binNames: names,
      versionArgs: ['--version'],
      verifiedRange: this.#options.verifiedRange ?? DEFAULT_VERIFIED_RANGE, // F013 T010：每次现读
    }
  }

  /** 重新探测（CLI 可能刚被装上、刚掉登录，或刚升级——不复用上一次的结论）。 */
  async #refresh(force = false): Promise<ProbeSnapshot> {
    const detected = await this.#options.runner.detect(this.#cliSpec())
    const { detection, auth } = await this.#withAuth(detected)
    // F014：额度与模型目录并行读（额度有 60 秒缓存；离线或未注入读取器时不读）。
    const [{ models, efforts, catalog, labels, defaultModel }, quota] = await Promise.all([this.#models(detection), this.#quota(detection, auth, force)])
    const snapshot: ProbeSnapshot = { detection, allow: readAllowSurface(), auth, ...(models === undefined ? {} : { models }), ...(efforts === undefined ? {} : { efforts }), ...(catalog === undefined ? {} : { catalog }), ...(labels === undefined ? {} : { labels }), ...(defaultModel === undefined ? {} : { defaultModel }), ...(quota === undefined ? {} : { quota }) }
    this.#snapshot = snapshot
    return snapshot
  }

  /** F014 FR-007：在线且注入了读取器才读；读取器自己负责缓存、合流与失败降级（不会抛）。 */
  async #quota(detection: CliDetection, auth: AuthState, force: boolean): Promise<QuotaRead | undefined> {
    if (detection.state !== 'online' || this.#options.quota === undefined) return undefined
    if (auth.mode === 'api_key') return { ok: true, windows: [], observedAt: Date.now() }
    return await this.#options.quota.read(force ? { force: true } : undefined)
  }

  /**
   * 可用模型：只在线时问 CLI 自己（initialize 应答）；失败 / 超时 / 解析不出报 `catalog: unknown` + 原因，不影响探测。
   * 只有读到模型清单（`verified`）才进 10 分钟缓存——未知结论不进任何复用缓存（F033 FR-016）。
   */
  async #models(detection: CliDetection): Promise<ModelCatalog> {
    if (detection.state !== 'online' || detection.path === undefined) return {}
    const key = `${detection.path}@${detection.version ?? ''}`
    const cached = this.#modelsCache
    if (cached !== undefined && cached.key === key && Date.now() - cached.at < MODELS_CACHE_MS) return cached.catalog
    const catalog = await queryModelCatalog(this.#options.runner, detection.path)
    if (catalog.catalog?.state === 'verified') this.#modelsCache = { key, at: Date.now(), catalog }
    return catalog
  }

  /**
   * 登录态：只跑 CLI 自身命令 `claude auth status`（不读凭据文件）。
   *
   * - `signed_out` → 该 adapter 离线（`not_signed_in`）：不可派工，状态必须如实；
   * - 读不出来（命令失败 / 输出解析不了）→ 仍在线，登录态落 `unknown`：CLI 本身可用，
   *   谎报离线或谎报已登录都是错的。
   */
  async #withAuth(detection: CliDetection): Promise<{ detection: CliDetection; auth: AuthState }> {
    const unknown: AuthState = { mode: 'cli_login', state: 'unknown' }
    if (detection.state !== 'online' || detection.path === undefined) {
      return { detection, auth: unknown }
    }
    const spec: RunSpec = {
      argv: [detection.path, ...AUTH_STATUS_ARGS],
      cwd: process.cwd(),
      timeoutMs: AUTH_TIMEOUT_MS,
    }
    let auth = unknown
    try {
      const result = await this.#options.runner.run(spec)
      auth = (result.timedOut ? undefined : parseAuthStatus(result.lines.join('\n'))) ?? unknown
    } catch {
      // 走 unknown 默认值：探测本身不得因为账户查询失败而失败。
    }
    if (auth.state !== 'signed_out') return { detection, auth }
    return {
      detection: {
        ...detection,
        state: 'offline',
        reason: `not_signed_in：claude auth status 报告未登录（${detection.path}）`,
      },
      auth,
    }
  }
}

/**
 * Claude 按 cwd 推算的项目目录：cwd 里非字母数字一律替换为 `-`（spike L9 实测口径）。
 * 封闭执行结束后只删这一个目录，且仅当为空（F005 T007 / DQ-014）。
 */
export function claudeProjectDirFor(cwd: string, projectsRoot: string = join(homedir(), '.claude', 'projects')): string {
  return join(projectsRoot, cwd.replace(/[^A-Za-z0-9]/gu, '-'))
}

/** 宿主工具桩（F007 起迁入无 `apply` 的库包 `host-tools-stub`，Claude 与 OpenCode 共用；裁决 #2）。 */
export { HOST_TOOLS_STUB_PATH }

/**
 * 宿主工具的 `--mcp-config`（内联 JSON，F005 T006）：桩以 `process.execPath` 拉起（Windows 不依赖 shebang），
 * 工具定义经环境变量传入；`--resume` 与接管拉起的进程同样下发（L3）。
 */
export function hostToolsMcpConfig(tools: readonly HostToolSpec[]): string {
  const launch = hostToolsStubLaunch(tools)
  return JSON.stringify({ mcpServers: { orkest: { type: 'stdio', command: launch.command, args: [...launch.args], env: { ...launch.env } } } })
}

/** 造一个适配器（插件行与 smoke 共用这一条装配路径）。 */
export function createClaudeAdapter(options: ClaudeAdapterOptions): ClaudeCodeAdapter {
  return new ClaudeCodeAdapter(options)
}
