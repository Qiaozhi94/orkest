/**
 * OpenCode 档案（F007 design §2「档案接口」）：executor-acp 协议层之外，OpenCode 的全部差异都在这里。
 *
 * - 载体：`opencode acp --pure --hostname 127.0.0.1`（`--pure` 不加载外部插件，裁决 #4；不传 `--port`，P9）；
 * - 进程环境：审批注入（每次拉起都在工作目录里先跑一次 `agent list --pure` 取 agent 名与 mode）+ 隔离项最后合并；
 * - 每次执行的核验：与拉起并行、以同 env（口令除外）跑带注入的 `agent list --pure` 得规则表，会话 agent 按判据核验；
 * - 探测：版本 / 登录态（`auth list`）/ 模型（`opencode models`）/ 执行器级 `approvals_active`（Orkest 自有临时目录）。
 * - 子进程开销（F007-CODE-016）：拉起复用 {@link DETECTION_TTL_MS} 内的在线检测（与 Codex 同口径），不在首响关键路径上
 *   重跑版本与 `auth list`；执行器级审批探测按「载体 + 版本 + 环境里的配置内容」缓存（`v1/agent-list.ts`）。
 *   每次拉起的两次 `agent list` 不缓存（项目配置随时可改，核验必须看当下）。
 * 进程一律经 runner（底层 `ctx.subprocess`），本文件没有 spawn。
 */

import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import { ExecutorServiceError } from '@qiaozhi/orkest-contracts'
import type { AdapterProbe, AdapterRuntimeInfo, AuthState, CatalogState, ExecutorDescriptor, ModelEffortsRefresh } from '@qiaozhi/orkest-contracts'
import type { AcpAgentProfile, AcpLaunchInput, AcpLaunchPlan } from '@qiaozhi/orkest-executor-acp'
import { detectionToProbe, detectionToRuntimeInfo, parseVersion } from '@qiaozhi/orkest-cli-detection'
import type { CliDetection } from '@qiaozhi/orkest-cli-detection'
import type { LocalRunner } from '@qiaozhi/orkest-runner-local'

import { ACCOUNT_TIMEOUT_MS, AUTH_LIST_ARGS, MODELS_ARGS, MODELS_CACHE_MS, RATE_LIMITS_NOTE, USER_MCP_NOTE_V2, parseAuthList, parseModels } from './account.ts'
import type { ModelsResult } from './account.ts'
import { DECLARED, OPENCODE_DISPLAY_NAME, OPENCODE_EXECUTOR_ID, OPENCODE_OWNER_PACKAGE, PERSISTENT_APPROVAL_UNAVAILABLE, STATIC_REASONS, TIER_EXCEPTIONS, UNPROMPTED_TOOL_CLASSES, V2_CAPABILITY_OVERRIDES, V2_REASON_OVERRIDES } from './capabilities.ts'
import { verifySessionAgent } from './criterion.ts'
import { SCRIPT_SHIM, UNRECOGNIZED_ARGS, channelMismatch, fingerprintOf, launchFailure, v2Approvals } from './launch-support.ts'
import type { ApprovalsSummary } from './criterion.ts'
import { forbiddenToolReason, newServerPassword, withMemberIsolation } from './isolation.ts'
import { CONFIG_CONTENT_ENV, buildInjection, mergeConfigContent } from './permission-config.ts'
import { EffortDirectory } from './effort/directory.ts'
import type { EffortTarget } from './effort/directory.ts'
import type { EffortStore } from './effort/store.ts'
import { V1AgentList } from './v1/agent-list.ts'
import { ACP_ARGS_V2, STANDALONE_FLAG, planV2, prepareV2Isolation, withV2Isolation } from './v2/launch.ts'
import { savedRulesGate } from './saved-rules.ts'
import { locateUserConfig } from './v2/config-sources.ts'
import { PROBE_DIR, sweepKeepingCurrent } from './v2/private-dir.ts'
import type { V2Isolation } from './v2/launch.ts'
import { judgeVersion } from './version.ts'
import type { OpencodeMajor } from './version.ts'

export const OPENCODE_BIN_ENV = 'OPENCODE_BIN'
/** 1.x 载体参数（F007 FR-002；2.x 已删 `--pure / --hostname`，见 F040 `v2/`）。 */
export const ACP_ARGS_V1 = ['acp', '--pure', '--hostname', '127.0.0.1'] as const
/** 拉起复用在线检测的时长（与 Codex `DETECTION_TTL_MS` 同值）；`probe()` 总是重测并刷新它。 */
export const DETECTION_TTL_MS = 60_000

export interface OpencodeProfileOptions {
  readonly runner: LocalRunner
  /** opencode 路径覆盖（缺省 `OPENCODE_BIN` → PATH）。 */
  readonly binary?: string
  readonly verifiedRange?: string
  /** 执行器级探测用的临时目录根（测试注入；缺省系统临时目录）。 */
  readonly tempRoot?: string
  /** 时钟（测试注入；缺省 `Date.now`）。 */
  readonly now?: () => number
  /** 2.x 私有配置根目录（插件配置 `configRoot` 或 profile 数据根下 `orkest/opencode-config/`；缺省 = 2.x 不可用）。 */
  readonly configRoot?: string
  /** 宿主环境（测试注入；缺省 `process.env`）：只用于定位用户配置，调用方 env 不参与。 */
  readonly hostEnv?: Readonly<Record<string, string | undefined>>
  /** 用户家目录（测试注入；缺省 `os.homedir()`）。 */
  readonly home?: string
  /** 深度目录的持久化（插件行传执行器自有 domain；缺省只在进程内）。 */
  readonly effortStore?: Promise<EffortStore>
  /** 运行日志出口（缺省 stdout）。 */
  readonly log?: (message: string) => void
  /** 探测后自动读缺的深度（F040 FR-003）：插件行开启；单测缺省关，免得后台探测进程干扰进程计数。 */
  readonly effortAutoRead?: boolean
}

interface Snapshot {
  readonly detection: CliDetection
  /** 在线且版本受支持时的主版本（F040 FR-001）。 */
  readonly major?: OpencodeMajor
  /** 2.x 隔离预检的产物（探测命令同样在隔离环境里跑，F040 T019）。 */
  readonly v2?: V2Isolation
  readonly auth: AuthState
  readonly models?: readonly string[]
  /** 模型目录状态（F033 FR-016）；只在 `probe()` 查过目录后才有。 */
  readonly catalog?: CatalogState
  readonly approvals?: ApprovalsSummary
}

export class OpencodeProfile implements AcpAgentProfile {
  readonly descriptor: ExecutorDescriptor = {
    id: OPENCODE_EXECUTOR_ID,
    ownerPackage: OPENCODE_OWNER_PACKAGE,
    protocolFamily: 'acp',
    capabilities: DECLARED,
    unprompted_tool_classes: UNPROMPTED_TOOL_CLASSES,
    tier_exceptions: TIER_EXCEPTIONS,
  }
  readonly displayName = OPENCODE_DISPLAY_NAME
  readonly requiresRecordedWorkspace = true
  readonly persistentApprovalUnavailable = PERSISTENT_APPROVAL_UNAVAILABLE
  readonly hostToolPrefix = 'orkest_'
  readonly #o: OpencodeProfileOptions
  #snapshot: Snapshot | undefined
  #detected: { readonly at: number; readonly snapshot: Snapshot; readonly fingerprint?: string; readonly key?: string } | undefined
  readonly #v1: V1AgentList
  readonly #efforts: EffortDirectory
  #sweeping: Promise<unknown> = Promise.resolve()
  /** 模型目录缓存：只存已验证结论（F033 FR-016：未知结论不进任何复用缓存）。 */
  #models: { readonly key: string; readonly at: number; readonly models: readonly string[] } | undefined

  constructor(options: OpencodeProfileOptions) {
    this.#o = options
    this.#v1 = new V1AgentList({ runner: options.runner, ...(options.tempRoot === undefined ? {} : { tempRoot: options.tempRoot }), now: () => this.#now() })
    this.#efforts = new EffortDirectory({ runner: options.runner, ...(options.effortStore === undefined ? {} : { store: options.effortStore }), ...(options.log === undefined ? {} : { log: options.log }) })
  }

  isForbiddenToolCall(toolCall: { readonly title?: string; readonly kind?: string }): string | undefined { return forbiddenToolReason(toolCall) }

  async probe(): Promise<AdapterProbe> {
    const base = await this.#detectWithAuth()
    const online = base.detection.state === 'online' && base.detection.path !== undefined
    const listed = online ? await this.#modelsOf(base.detection, base.v2) : undefined
    const approvals = online ? (base.v2 === undefined ? await this.#v1.approvalsOf(base.detection) : v2Approvals(base.v2)) : undefined
    const snapshot: Snapshot = { ...base, ...(listed?.models === undefined ? {} : { models: listed.models }), ...(listed === undefined ? {} : { catalog: listed.catalog }), ...(approvals === undefined ? {} : { approvals }) }
    this.#snapshot = snapshot
    // F040 FR-003：当前主版本还没有缓存深度的模型，后台读一次（不阻塞探测与派工）。
    const target = this.#effortTarget(snapshot)
    if (target !== undefined && this.#o.effortAutoRead === true) void this.#efforts.autoRead(target).catch(() => undefined)
    const offline = snapshot.detection.state === 'offline'
    const v2 = snapshot.major === 2
    return detectionToProbe(
      snapshot.detection,
      { ...DECLARED, ...(v2 ? V2_CAPABILITY_OVERRIDES : {}), approvals_active: !offline && snapshot.approvals?.active === true },
      { ...STATIC_REASONS, ...(v2 ? V2_REASON_OVERRIDES : {}), approvals_active: offline ? `离线（${snapshot.detection.reason ?? '未给原因'}）：approvals_active 按 false 处理` : snapshot.approvals?.reason ?? '未能完成审批探测' },
    )
  }

  async runtimeInfo(probe: AdapterProbe): Promise<AdapterRuntimeInfo> {
    void probe
    const snapshot = this.#snapshot ?? (await this.#detectWithAuth())
    // 只做过检测、没查过目录（未经 probe）：目录是「未查询」，报未知而不是「不报目录」（F033 FR-016）。
    const catalog: CatalogState = snapshot.catalog ?? { state: 'unknown', reason: '尚未查询模型目录（未经 probe）' }
    const known = snapshot.major === undefined || snapshot.detection.state === 'offline' ? undefined : await this.#efforts.efforts(snapshot.major, snapshot.models)
    const modelEfforts = known === undefined || Object.keys(known).length === 0 ? undefined : known
    const info = detectionToRuntimeInfo(snapshot.detection, this.#o.runner.runtimeId, { auth: snapshot.auth, rateLimitsNote: RATE_LIMITS_NOTE, ...(snapshot.models === undefined ? {} : { availableModels: snapshot.models }), ...(modelEfforts === undefined ? {} : { modelEfforts }), catalog })
    // F040 UX-001：深度目录可按需重读（界面在深度子菜单末尾给「不准？」）；FR-011：2.x 成员经文本交接块提交 handoff。
    return info.state === 'online' ? { ...info, modelEffortsRefreshable: true, ...(snapshot.approvals?.surface === undefined ? {} : { approvalSurface: snapshot.approvals.surface }), ...(snapshot.major === 2 ? { hostToolChannel: 'text_block' as const, userMcpNote: USER_MCP_NOTE_V2 } : {}) } : info
  }

  /** F040 FR-006 / IR-001：手动重新读取深度（`model` 缺省 = 全部）；读取中再调用合并到同一次。 */
  async refreshModelEfforts(model?: string): Promise<ModelEffortsRefresh> {
    const snapshot = this.#snapshot ?? (await this.probe().then(() => this.#snapshot))
    const target = snapshot === undefined ? undefined : this.#effortTarget(snapshot)
    if (target === undefined) return { status: 'failed', read: 0, failed: 0, reason: snapshot?.detection.state === 'offline' ? `OpenCode 不可用：${snapshot.detection.reason ?? '离线'}` : this.#o.configRoot === undefined ? '没有私有配置目录（profile 数据根），不做深度探测' : 'OpenCode 模型目录还没读到，稍后再试' }
    return this.#efforts.refresh(target, model)
  }

  /** F040 FR-005：成员会话回执带回当前模型的 `thought_level` 可选值。 */
  onSessionEfforts(model: string, values: readonly string[], launchMajor: number | undefined): void {
    if (launchMajor === 1 || launchMajor === 2) void this.#efforts.fromSession(launchMajor, model, values).catch(() => undefined)
  }

  /** 深度目录能读的对象：在线、版本受支持、模型目录已读到。 */
  #effortTarget(snapshot: Snapshot): EffortTarget | undefined {
    const { detection, major, models } = snapshot
    const cwd = this.#probeCwd()
    if (detection.state === 'offline' || detection.path === undefined || major === undefined || models === undefined || cwd === undefined) return undefined
    const binary = detection.path
    return { major, models, launch: async () => ({ major, binary, cwd, ...(major === 2 ? await this.#v2ProbeLaunch(binary) : { argv: [binary, ...ACP_ARGS_V1], env: withMemberIsolation(newServerPassword()) }) }) }
  }

  /** 只读探测的 2.x 拉起参数：与成员同一套隔离环境。 */
  async #v2ProbeLaunch(binary: string): Promise<{ argv: string[]; env: Record<string, string> }> { return { argv: [binary, ...ACP_ARGS_V2], env: withV2Isolation((await this.#v2Isolation()).env) } }

  /** 只读探测的工作目录：私有配置根目录下的 `.probe`（F040-CODE-015：没有根目录就不探测，不退回共享的临时目录固定名）。 */
  #probeCwd(): string | undefined { return this.#o.configRoot === undefined ? undefined : join(this.#o.configRoot, PROBE_DIR) }

  /** F040-CODE-027：拉起前与每轮之前只读查已保存的「总是允许」（严格档有即不可用），1.x / 2.x 同样查。 */
  async prepareLaunch(input: AcpLaunchInput): Promise<AcpLaunchPlan> {
    // 先查后备计划：严格档被拒时不留在飞的 agent list / 核验器。
    const beforeTurn = await savedRulesGate({ workspace: input.workspace, env: { ...(this.#o.hostEnv ?? process.env), ...input.callerEnv }, home: this.#o.home ?? homedir(), tier: input.approvalTier, major: async () => (await this.#detectionForLaunch()).major })
    return { ...(await this.#plan(input)), beforeTurn }
  }

  async #plan(input: AcpLaunchInput): Promise<AcpLaunchPlan> {
    const started = Date.now()
    const { detection, major } = await this.#detectionForLaunch()
    const failure = launchFailure(detection)
    if (failure !== undefined) throw failure
    const binary = detection.path as string
    const detectMs = Date.now() - started
    // F040 T031（B）：提示按交付选定的通道渲染，与本次计划不一致即不拉起（T020 同一模式）。
    const mismatch = channelMismatch(input.expectedHostToolChannel, major, detection.version)
    if (mismatch !== undefined) { this.#redetect(); throw new ExecutorServiceError({ code: 'incompatible_version', message: mismatch }) }
    if (major === 2) return this.#prepareV2(binary, input, { detectMs })
    if (major !== 1) throw new ExecutorServiceError({ code: 'incompatible_version', message: `opencode ${detection.version ?? '?'}：不支持的 OpenCode 版本` })
    const existing = input.callerEnv?.[CONFIG_CONTENT_ENV] ?? process.env[CONFIG_CONTENT_ENV]
    // 第一次 agent list：取 agent 名与 mode（每次拉起都跑，不缓存——项目配置随时可改）。
    const listStarted = Date.now()
    const base = await this.#v1.listOrFail(binary, input.workspace, withMemberIsolation(undefined, input.callerEnv))
    const agentListMs = Date.now() - listStarted
    const content = mergeConfigContent(existing, buildInjection(base))
    const password = newServerPassword()
    const timings: Record<string, number> = { detectMs, agentListMs }
    // 第二次 agent list（带注入、同 env 除口令）：与拉起并行，得规则表 → 核验器。
    const tableStarted = Date.now()
    const approvalGate = this.#v1.listOrFail(binary, input.workspace, withMemberIsolation(undefined, input.callerEnv, { [CONFIG_CONTENT_ENV]: content })).then(table => {
      timings['ruleTableMs'] = Date.now() - tableStarted
      return (agent: string | undefined) => verifySessionAgent(table, agent)
    })
    return {
      argv: [binary, ...ACP_ARGS_V1],
      env: withMemberIsolation(password, input.callerEnv, { [CONFIG_CONTENT_ENV]: content }),
      redact: [password],
      approvalGate,
      isForbiddenToolCall: forbiddenToolReason,
      ...this.#versionGuards(1),
      launchMajor: 1,
      timings,
    }
  }

  /** 版本已变：作废检测缓存并后台重测（T020 / T031 共用）。 */
  #redetect(): void { this.#detected = undefined; void this.#detectWithAuth().catch(() => undefined) }

  /**
   * 本次拉起所按主版本的两道核对（F040 FR-001 / T020）：握手回执的 agent 版本不符、启动期参数不被认（打印帮助即退出）
   * → 作废检测缓存、后台重测，本次以 incompatible_version 结束；同一派工不重试。
   */
  #versionGuards(major: OpencodeMajor): Pick<AcpLaunchPlan, 'checkAgentInfo' | 'explainEarlyExit'> {
    const changed = (detail: string): string => {
      this.#redetect()
      return `OpenCode 版本已变化（${detail}），已重新识别，请重新派工`
    }
    return {
      checkAgentInfo: info => {
        const actual = info?.version === undefined ? undefined : parseVersion(info.version)?.major
        return actual === undefined || actual === major ? undefined : changed(`按 ${String(major)}.x 拉起，实际是 ${info?.version ?? '?'}`)
      },
      explainEarlyExit: lines => {
        const hit = lines.find(line => UNRECOGNIZED_ARGS.test(line))
        return hit === undefined ? undefined : changed(`按 ${String(major)}.x 的拉起参数不被认：${hit}`)
      },
    }
  }

  /** 2.x 拉起（F040 FR-002）：每次拉起都重做隔离预检（用户配置随时可改）；不设口令，会话 agent 闸代替规则表核验。 */
  async #prepareV2(binary: string, input: AcpLaunchInput, timings: Record<string, number>): Promise<AcpLaunchPlan> {
    const started = Date.now()
    const callerEnv = input.callerEnv
    const isolation = await this.#v2Isolation(callerEnv)
    timings['isolationMs'] = Date.now() - started
    return planV2(binary, input, isolation, this.#versionGuards(2), timings)
  }

  /** F040-CODE-002：插件行启动时调用一次（保留当前摘要）；之后的 2.x 准备先等它完成，不与拉起并发。 */
  startupSweep(): Promise<string[]> {
    const hostEnv = this.#o.hostEnv ?? process.env
    const home = this.#o.home ?? homedir()
    const run = sweepKeepingCurrent(this.#o.configRoot, async () => (await locateUserConfig(hostEnv, home)).dir, home)
    this.#sweeping = run.catch(() => undefined)
    return run
  }

  async #v2Isolation(callerEnv?: Readonly<Record<string, string>>): Promise<V2Isolation> {
    await this.#sweeping
    const hostEnv = this.#o.hostEnv ?? process.env
    const callerContent = callerEnv?.[CONFIG_CONTENT_ENV] ?? hostEnv[CONFIG_CONTENT_ENV]
    return prepareV2Isolation({ root: this.#o.configRoot, hostEnv, home: this.#o.home ?? homedir(), ...(callerContent === undefined ? {} : { callerContent }) })
  }

  #now(): number {
    return (this.#o.now ?? Date.now)()
  }

  /**
   * 拉起用的检测：{@link DETECTION_TTL_MS} 内的在线结论直接复用；离线、过期或载体文件变了（升级 / 降级会换掉二进制，
   * F040 T020）即重测（刚装好 / 刚登录的 CLI 立即可用）。
   */
  async #detectionForLaunch(): Promise<Snapshot> {
    const cached = this.#detected
    // F013 T010：缓存以当前路径与版本范围为键，设置改了不等 TTL。
    if (cached !== undefined && cached.snapshot.detection.state !== 'offline' && this.#now() - cached.at < DETECTION_TTL_MS && cached.key === this.#settingsKey()) {
      const path = cached.snapshot.detection.path
      const now = path === undefined ? undefined : await fingerprintOf(path)
      // F040-CODE-023：脚本 shim 不随底层二进制变——另跑一次 --version（约 0.1 s），与缓存的版本一致才复用。
      const shimOk = path === undefined || !(now ?? '').startsWith(SCRIPT_SHIM) || (await this.#o.runner.run({ argv: [path, '--version'], cwd: tmpdir(), timeoutMs: 10_000 }).then(r => r.lines.join(' ').includes(cached.snapshot.detection.version ?? '\0'), () => false))
      if (shimOk && (cached.fingerprint === undefined || now === undefined || now === cached.fingerprint)) return cached.snapshot
    }
    return this.#detectWithAuth()
  }

  #settingsKey(): string { return `${this.#o.runner.cliPathOverride?.(OPENCODE_EXECUTOR_ID) ?? ''}|${this.#o.binary ?? ''}|${this.#o.verifiedRange ?? ''}` }

  async #detectWithAuth(): Promise<Snapshot> {
    const snapshot = await this.#detectAuthUncached()
    const fingerprint = snapshot.detection.path === undefined ? undefined : await fingerprintOf(snapshot.detection.path)
    this.#detected = { at: this.#now(), snapshot, key: this.#settingsKey(), ...(fingerprint === undefined ? {} : { fingerprint }) }
    return snapshot
  }

  async #detectAuthUncached(): Promise<Snapshot> {
    const names = this.#o.binary === undefined ? ['opencode'] : [this.#o.binary, 'opencode']
    const detected = await this.#o.runner.detect({ executorId: OPENCODE_EXECUTOR_ID, binEnv: OPENCODE_BIN_ENV, binNames: names, versionArgs: ['--version'] })
    const unknown: AuthState = { mode: 'cli_login', state: 'unknown' }
    if (detected.state !== 'online' || detected.path === undefined) return { detection: detected, auth: unknown }
    // F040 FR-001：不支持的版本即不可用（离线 + incompatible_version），不跑任何子命令。
    const verdict = judgeVersion(detected.version, this.#o.verifiedRange)
    if (!verdict.ok) return { detection: { ...detected, state: 'offline', reason: `incompatible_version：${verdict.reason}（${detected.path}）` }, auth: unknown }
    const detection: CliDetection = verdict.warning === undefined ? detected : { ...detected, versionWarning: `incompatible_version：${verdict.warning}` }
    const major = verdict.major
    // F040 FR-002 / T019：2.x 先做隔离预检，不成立即不可用；探测命令带 --standalone、在同一隔离环境里跑（不连用户后台服务）。
    let v2: V2Isolation | undefined
    if (major === 2) {
      try {
        v2 = await this.#v2Isolation()
      } catch (error) {
        return { detection: { ...detection, state: 'offline', reason: `protocol：${error instanceof Error ? error.message : String(error)}` }, auth: unknown }
      }
    }
    let auth = unknown
    try {
      const result = await this.#o.runner.run({ argv: [detected.path, ...AUTH_LIST_ARGS, ...(v2 === undefined ? [] : [STANDALONE_FLAG])], cwd: process.cwd(), timeoutMs: ACCOUNT_TIMEOUT_MS, ...(v2 === undefined ? {} : { env: withV2Isolation(v2.env) }) })
      auth = (result.timedOut ? undefined : parseAuthList(result.lines.join('\n'))) ?? unknown
    } catch {
      /* 账户查询失败不让探测失败：落 unknown */
    }
    if (auth.state !== 'signed_out') return { detection, auth, major, ...(v2 === undefined ? {} : { v2 }) }
    return { detection: { ...detection, state: 'offline', reason: `not_signed_in：opencode auth list 没有任何凭据（${detection.path}）` }, auth }
  }

  /** 模型目录：读到清单才 `verified` 并缓存 {@link MODELS_CACHE_MS}；超时 / 异常 / 解析不出 → `unknown` + 原因，不缓存。 */
  async #modelsOf(detection: CliDetection, v2: V2Isolation | undefined): Promise<ModelsResult> {
    const key = `${detection.path ?? ''}@${detection.version ?? ''}#${v2?.env['OPENCODE_CONFIG'] ?? ''}`
    if (this.#models !== undefined && this.#models.key === key && this.#now() - this.#models.at < MODELS_CACHE_MS) return { models: this.#models.models, catalog: { state: 'verified' } }
    let result: Awaited<ReturnType<LocalRunner['run']>>
    try {
      result = await this.#o.runner.run({ argv: [detection.path as string, ...MODELS_ARGS, ...(v2 === undefined ? [] : [STANDALONE_FLAG])], cwd: process.cwd(), timeoutMs: ACCOUNT_TIMEOUT_MS, ...(v2 === undefined ? {} : { env: withV2Isolation(v2.env) }) })
    } catch (error) {
      return { catalog: { state: 'unknown', reason: `opencode models 失败：${error instanceof Error ? error.message : String(error)}` } }
    }
    if (result.timedOut) return { catalog: { state: 'unknown', reason: `opencode models 超时（${String(ACCOUNT_TIMEOUT_MS)}ms）` } }
    const models = parseModels(result.lines)
    if (models === undefined) {
      const stderr = result.stderr.trim().slice(0, 200)
      return { catalog: { state: 'unknown', reason: `opencode models 没有读到模型清单（退出码 ${String(result.code)}${stderr === '' ? '' : `：${stderr}`}）` } }
    }
    this.#models = { key, at: this.#now(), models }
    return { models, catalog: { state: 'verified' } }
  }
}
