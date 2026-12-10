/**
 * dsh 原生档案（F041 design §2.2 / §4）：executor-acp 协议层之外，dsh 原生成员的全部差异都在这里。
 *
 * - 载体：`<node> <dsh bin> --profile orkest-member-<所属 profile> [--patch <档位…>] --patch <数据根>`——acp 组合的 profile
 *   直接以 ACP stdio 服务运行（不带 `acp` 子命令，开发前实测）；每个成员一个进程，工作目录 = 派工目录；
 * - 进程环境：`DSH_HOME` 与所属 profile 相同（凭据层共享，DQ-001；不注入、不复制凭据，#9）；
 * - 探测：dsh 入口与版本、私有 profile（不存在即创建）、provider 路由同步（每次拉起前从所属 profile 读，`provider-sync.ts`）、
 *   拉起前隔离核验（`isolation-gate.ts`，#50）、模型目录（只读探测会话读 `configOptions`，DQ-003；读完先 `session/close`、
 *   再结束进程并删掉私有数据根下该会话的痕迹）；
 * - 模型值：Orkest `<provider>/<model>` ↔ ACP 不透明值 `["<provider>","<model>"]`（{@link DshNativeProfile.toConfigValue}）。
 * 进程一律经 runner（底层 `ctx.subprocess`，#1），本文件没有 spawn。
 */

import { ExecutorServiceError } from '@qiaozhi/orkest-contracts'
import type { AdapterProbe, AdapterRuntimeInfo, CatalogState, ExecutorDescriptor } from '@qiaozhi/orkest-contracts'
import { createReadOnlyClient } from '@qiaozhi/orkest-executor-acp'
import type { AcpAgentProfile, AcpLaunchInput, AcpLaunchPlan, AcpProcessLike } from '@qiaozhi/orkest-executor-acp'
import { detectionToProbe, detectionToRuntimeInfo } from '@qiaozhi/orkest-cli-detection'
import type { CliDetection } from '@qiaozhi/orkest-cli-detection'
import type { LocalRunner } from '@qiaozhi/orkest-runner-local'

import { DECLARED, DSH_NATIVE_DESCRIPTOR, DSH_NATIVE_DISPLAY_NAME, DSH_NATIVE_EXECUTOR_ID, PERSISTENT_APPROVAL_UNAVAILABLE, STATIC_REASONS, STRICT_UNSUPPORTED_REASON } from './capabilities.ts'
import { acpModelValueOf, advertisedModelsOf, catalogOf } from './catalog.ts'
import type { NativeCatalog } from './catalog.ts'
import { VERSION_TIMEOUT_MS, judgeDshVersion, locateDsh, parseDshVersion } from './dsh-entry.ts'
import type { DshEntry, EntryInputs } from './dsh-entry.ts'
import { parseDump } from './dump-config.ts'
import { promptFailureOf } from './failure-map.ts'
import { DUMP_TIMEOUT_MS, createIsolationGate } from './isolation-gate.ts'
import type { MemberLaunchGate, MemberLaunchVerdict } from './launch-gate.ts'
import { writeLaunchFiles, writeProfilePatch } from './member-patches.ts'
import { ensureMemberProfile, memberArgvOf, memberEnvOf, memberPathsOf, ownerDumpArgvOf, removeProbeSession } from './member-profile.ts'
import type { MemberProfilePaths } from './member-profile.ts'
import { ENV_ONLY_KEY_NOTE, envOnlyKeyProviders, routesOf } from './provider-sync.ts'
import type { CredentialDescriber, RouteSync, SkippedProvider } from './provider-sync.ts'

/** ACP 应用的身份（`initialize` 回执的 `agentInfo.name`）：不是它即不是 dsh 的 ACP 应用。 */
export const DSH_ACP_AGENT_NAME = 'deepseek-harness-acp'
/** 宿主工具在 dsh 成员里的工具名前缀（MCP 服务 `orkest` → `mcp__orkest__handoff`，T002 实测）。 */
export const HOST_TOOL_PREFIX = 'mcp__orkest__'
/** 只读探测的每步时限（dsh 冷启动握手要几秒）。 */
export const PROBE_STEP_MS = 60_000
/** 拉起复用探测结论的时长（与 OpenCode / Codex 同口径）；`probe()` 总是重测。 */
export const DETECTION_TTL_MS = 60_000
export const RATE_LIMITS_NOTE = 'dsh 按量计费：没有额度窗口，撞限流按 rate_limited 处理'
/** `approvals_active` 为 true 的依据（探测时拉起前核验通过）。 */
export const APPROVALS_ACTIVE_REASON = '拉起前核验通过：审批档写进拉起时的档位补丁（标准 approval.policy = ask、自动 never；严格档不支持，F052），每次 session/request_permission 转交 Orkest'

export interface DshNativeProfileOptions {
  readonly runner: LocalRunner
  /** 所属 profile（宿主的 `profileContext`）；没有 = 不可用（不猜私有 profile 放哪）。 */
  readonly owner?: { readonly name: string; readonly home: string }
  /** dsh CLI 入口覆盖（插件配置 `dshBin`；volatile，取值时现读）。 */
  readonly dshBin?: string
  /**
   * 宿主凭据服务的 describe 一半（`ctx.credentials`，取值时现读；没有 = 不判 key 来源）。只问生效层、不取值（#9）：
   * key 只在启动环境里的 provider 在运行时面写一条说明（成员进程读不到环境变量），不标成不可用。
   */
  readonly credentials?: () => CredentialDescriber | undefined
  /** 拉起前核验（缺省 = 真实核验 `createIsolationGate`；测试可注入替身）。 */
  readonly gate?: MemberLaunchGate
  /** 入口定位的其余输入（测试注入；缺省取本进程）。 */
  readonly entryInputs?: Omit<EntryInputs, 'configured'>
  readonly now?: () => number
  readonly probeStepMs?: number
}

/** 一次检测的结论（入口 / 版本 / 私有 profile / 核验）。 */
interface Detected {
  readonly detection: CliDetection
  readonly entry?: DshEntry
  readonly paths?: MemberProfilePaths
}

interface Snapshot extends Detected {
  readonly catalog?: NativeCatalog
  readonly catalogState?: CatalogState
  /** 因配置里写了字面密钥而没同步的 provider（运行时面写明）。 */
  readonly skipped?: readonly SkippedProvider[]
  /** key 只取自启动环境变量的已同步 provider（运行时面写明；仍可派）。 */
  readonly envOnlyKeys?: readonly string[]
}

const offline = (reason: string, at: number, extra: Partial<CliDetection> = {}): CliDetection => ({ executorId: DSH_NATIVE_EXECUTOR_ID, state: 'offline', reason, observedAt: at, ...extra })

export class DshNativeProfile implements AcpAgentProfile {
  readonly descriptor: ExecutorDescriptor = DSH_NATIVE_DESCRIPTOR
  readonly acpTransport = true as const
  readonly displayName = DSH_NATIVE_DISPLAY_NAME
  /** ACP 的 `session/resume` 按 cwd 定位会话（F007 FR-007 同口径）。 */
  readonly requiresRecordedWorkspace = true
  readonly persistentApprovalUnavailable = PERSISTENT_APPROVAL_UNAVAILABLE
  readonly hostToolPrefix = HOST_TOOL_PREFIX
  readonly #o: DshNativeProfileOptions
  readonly #gate: MemberLaunchGate
  #snapshot: Snapshot | undefined
  #detected: { readonly at: number; readonly value: Detected; readonly key: string } | undefined

  constructor(options: DshNativeProfileOptions) {
    this.#o = options
    this.#gate = this.#o.gate ?? createIsolationGate(spec => this.#o.runner.run(spec))
  }

  async probe(): Promise<AdapterProbe> {
    const detected = await this.#detect()
    const snapshot = detected.detection.state === 'online' ? await this.#withCatalog(detected) : detected
    this.#snapshot = snapshot
    const down = snapshot.detection.state === 'offline'
    return detectionToProbe(
      snapshot.detection,
      { ...DECLARED, approvals_active: !down },
      { ...STATIC_REASONS, approvals_active: down ? `离线（${snapshot.detection.reason ?? '未给原因'}）：approvals_active 按 false 处理` : APPROVALS_ACTIVE_REASON },
    )
  }

  async runtimeInfo(probe: AdapterProbe): Promise<AdapterRuntimeInfo> {
    void probe
    const snapshot = this.#snapshot ?? (await this.#detect())
    const catalog = (snapshot as Snapshot).catalog
    const state: CatalogState = (snapshot as Snapshot).catalogState ?? { state: 'unknown', reason: '尚未查询模型目录（未经 probe）' }
    const skipped = (snapshot as Snapshot).skipped ?? []
    const envOnly = (snapshot as Snapshot).envOnlyKeys ?? []
    const info = detectionToRuntimeInfo(snapshot.detection, this.#o.runner.runtimeId, {
      auth: { mode: 'api_key', state: 'unknown' },
      rateLimitsNote: RATE_LIMITS_NOTE,
      catalog: state,
      ...(catalog === undefined ? {} : { availableModels: catalog.availableModels }),
      ...(catalog?.modelEfforts === undefined ? {} : { modelEfforts: catalog.modelEfforts }),
      ...(catalog?.defaultModel === undefined ? {} : { defaultModel: catalog.defaultModel }),
      ...(catalog?.displayLabels === undefined || Object.keys(catalog.displayLabels).length === 0 ? {} : { modelLabels: catalog.displayLabels }), // BUG-20261206003
      ...(catalog?.providers === undefined || Object.keys(catalog.providers).length === 0 ? {} : { modelProviders: catalog.providers }),
    })
    // 跳过的 provider 与 key 只在启动环境里的 provider 写在运行时面原生页（执行器级说明，不阻塞派工；design §2.3 第 (1) 项、「凭据」）。
    // 不借 userMcpNote：那是「用户 MCP 不可用」。
    const notes = [...skipped.map(s => `跳过 provider ${s.provider}：${s.reason}`), ...envOnly.map(ENV_ONLY_KEY_NOTE)]
    return info.state === 'online' && notes.length > 0 ? { ...info, executorNotes: notes } : info
  }

  /** Orkest 模型 id → 广告里的 ACP 原值（深度原样）。 */
  toConfigValue(category: 'model' | 'thought_level', value: string, configOptions: unknown): string | undefined {
    return category === 'model' ? acpModelValueOf(value, configOptions) : value
  }

  /** 握手核对：不是 dsh 的 ACP 应用即不建会话（如 `DSH_BIN` 指错了包）。 */
  checkAgentInfo(info: { readonly name?: string; readonly version?: string } | undefined): string | undefined {
    return info?.name === DSH_ACP_AGENT_NAME ? undefined : `握手回执的 agent 不是 ${DSH_ACP_AGENT_NAME}（收到 ${info?.name ?? '未给出'}）：dsh 入口不对，不建会话`
  }

  async prepareLaunch(input: AcpLaunchInput): Promise<AcpLaunchPlan> {
    const started = Date.now()
    if (input.expectedHostToolChannel === 'text_block') throw new ExecutorServiceError({ code: 'incompatible_version', message: 'dsh 成员只走 MCP 宿主工具通道，不接受文本交接块（#43）' })
    // F052 FR-011（fail closed）：严格档不支持——不探测、不写文件、不拉起。Core 在入口与交付前段已先以 tier_unsupported 拒绝。
    if (input.approvalTier === 'strict') throw new ExecutorServiceError({ code: 'unsupported', message: `dsh 原生成员不支持严格档：${STRICT_UNSUPPORTED_REASON}（不拉起）` })
    const { detection, entry, paths } = await this.#detectionForLaunch()
    if (detection.state === 'offline' || entry === undefined || paths === undefined) throw new ExecutorServiceError({ code: 'not_deliverable', message: `dsh 不可用：${detection.reason ?? '未给原因'}` })
    const detectMs = Date.now() - started
    // provider 路由每次拉起前从所属 profile 同步（provider 被删 → 该 provider 的组合消失，design §2.3 第 (1) 项）。
    const routes = await this.#syncRoutes(entry, paths).catch((error: unknown) => { throw new ExecutorServiceError({ code: 'not_deliverable', message: `dsh 不可用：${error instanceof Error ? error.message : String(error)}` }) })
    // 档位在交付开始时冻结（#27）：共享层总会带来；缺省按标准档（与 executor-shared 的缺省一致）。
    const tier = input.approvalTier ?? 'standard'
    const patches = await writeLaunchFiles(paths, tier)
    const argv = memberArgvOf(entry, paths, patches)
    // 隔离项最后合并：调用方 env 顶不掉 DSH_HOME（凭据层与所属 profile 同一个）。
    const env = { ...input.callerEnv, ...memberEnvOf(paths) }
    const gateStarted = Date.now()
    const verdict = await this.#gate.verify({ argv, env, tier, purpose: 'member', version: detection.version ?? '', paths, routes })
    // 隔离核验不过是 protocol（与 OpenCode 2.x 隔离预检同口径），不是 not_deliverable / incompatible_version。
    if (!verdict.ok) throw new ExecutorServiceError({ code: 'protocol', message: `dsh 成员拉起前核验不通过：${verdict.reason}` })
    // 拉起前最后一刻（此后到适配器 spawn 之间没有 I/O 等待）：dump 期间出现的旧版 settings.yaml 也不让成员吃掉（#50）。
    const late = verdict.beforeSpawn?.()
    if (late !== undefined) throw new ExecutorServiceError({ code: 'protocol', message: `dsh 成员拉起前核验不通过：${late}` })
    return {
      argv,
      env,
      redact: [],
      // 握手之后、建会话之前：身份核对（incompatible_version）；拉起后复核补丁 / hook 文件（protocol，消除核验与拉起之间的时间差，#50）。
      checkAgentInfo: info => this.checkAgentInfo(info),
      postLaunchCheck: () => recheckOf(verdict),
      timings: { detectMs, gateMs: Date.now() - gateStarted, ...verdict.timings },
      // dsh 的 request_permission 只带 toolCallId，bash 每条命令从会话目录（= 派工目录）或 workdir 起跑：审批摘要按首帧入参与会话目录推导
      // （F018 IR-001；不开时 bash 卡判「摘要缺失」、「记住」置灰）。
      approvalSubjectFromToolCall: true,
      // FR-009：dsh ACP 的轮次失败只有文本，保守分类（只认明确的限流），其余原样展示（T016a）。
      promptFailure: error => promptFailureOf(error),
    }
  }

  #now(): number { return (this.#o.now ?? Date.now)() }

  #settingsKey(): string { return `${this.#o.dshBin ?? ''}|${this.#o.owner?.home ?? ''}|${this.#o.owner?.name ?? ''}` }

  /** 拉起用的检测：TTL 内的在线结论直接复用（设置改了不等 TTL）。 */
  async #detectionForLaunch(): Promise<Detected> {
    const cached = this.#detected
    if (cached !== undefined && cached.value.detection.state === 'online' && this.#now() - cached.at < DETECTION_TTL_MS && cached.key === this.#settingsKey()) return cached.value
    return this.#detect()
  }

  /** 入口 → 版本 → 私有 profile（不存在即创建、写数据根补丁）。 */
  async #detect(): Promise<Detected> {
    const at = this.#now()
    const value = await this.#detectUncached(at)
    this.#detected = { at, value, key: this.#settingsKey() }
    return value
  }

  async #detectUncached(at: number): Promise<Detected> {
    const owner = this.#o.owner
    if (owner === undefined) return { detection: offline('protocol：读不到所属 dsh profile（profileContext）：不知道私有成员 profile 放在哪', at) }
    const located = locateDsh({ ...this.#o.entryInputs, configured: this.#o.dshBin })
    if (!located.ok) return { detection: offline(`missing_binary：${located.reason}`, at) }
    const entry = located.entry
    let version: string | undefined
    try {
      const result = await this.#o.runner.run({ argv: [entry.node, entry.bin, '--version'], cwd: owner.home, env: { DSH_HOME: owner.home }, timeoutMs: VERSION_TIMEOUT_MS })
      version = result.timedOut ? undefined : parseDshVersion(result.lines)
    } catch (error) {
      return { detection: offline(`protocol：dsh --version 失败：${error instanceof Error ? error.message : String(error)}（${entry.bin}）`, at, { path: entry.bin }), entry }
    }
    const verdict = judgeDshVersion(version)
    if (!verdict.ok) return { detection: offline(`${verdict.reason}（${entry.bin}）`, at, { path: entry.bin }), entry }
    let paths: MemberProfilePaths
    try {
      paths = memberPathsOf(owner.home, owner.name)
      await ensureMemberProfile(paths, entry, spec => this.#o.runner.run(spec))
    } catch (error) {
      return { detection: offline(`protocol：私有成员 profile 起不来：${error instanceof Error ? error.message : String(error)}`, at, { path: entry.bin, ...(version === undefined ? {} : { version }) }), entry }
    }
    const detection: CliDetection = { executorId: DSH_NATIVE_EXECUTOR_ID, state: 'online', path: entry.bin, ...(version === undefined ? {} : { version }), ...(verdict.warning === undefined ? {} : { versionWarning: verdict.warning }), observedAt: at }
    return { detection, entry, paths }
  }

  /** 模型目录：拉起前核验 → 只读探测会话（`session/new` + 逐个切模型）→ close → 删会话痕迹。列不出任何模型即不可用。 */
  async #withCatalog(detected: Detected): Promise<Snapshot> {
    const { entry, paths, detection } = detected
    if (entry === undefined || paths === undefined) return detected
    const at = { path: entry.bin, ...(detection.version === undefined ? {} : { version: detection.version }) }
    let routes: RouteSync
    try {
      routes = await this.#syncRoutes(entry, paths)
    } catch (error) {
      return { ...detected, detection: offline(`protocol：${error instanceof Error ? error.message : String(error)}`, detection.observedAt, at) }
    }
    // 只读探测按标准档补丁拉起（与成员同一套核验；探测会话从不发对话）。
    const argv = memberArgvOf(entry, paths, await writeLaunchFiles(paths, 'standard'))
    const env = memberEnvOf(paths)
    const verdict = await this.#gate.verify({ argv, env, tier: 'standard', purpose: 'probe', version: detection.version ?? '', paths, routes })
    const refused = verdict.ok ? verdict.beforeSpawn?.() : verdict.reason
    if (refused !== undefined) return { ...detected, detection: offline(refused, detection.observedAt, at), skipped: routes.skipped }
    let readings: unknown[]
    try {
      readings = await this.#readConfigOptions(argv, env, paths, verdict)
    } catch (error) {
      const reason = `protocol：读私有 profile 的模型目录失败：${error instanceof Error ? error.message : String(error)}`
      return { ...detected, detection: offline(reason, detection.observedAt, at), catalogState: { state: 'unknown', reason }, skipped: routes.skipped }
    }
    const catalog = catalogOf(readings)
    if (catalog.availableModels.length === 0) {
      return { ...detected, detection: offline('not_signed_in：私有 profile 列不出任何 provider 的模型：在 dsh 设置里配置 provider 与模型', detection.observedAt, at), catalogState: { state: 'verified' }, skipped: routes.skipped }
    }
    const envOnlyKeys = await envOnlyKeyProviders(routes, this.#o.credentials?.())
    return { ...detected, catalog, catalogState: { state: 'verified' }, skipped: routes.skipped, envOnlyKeys }
  }

  /** 所属 profile 的生效配置（`--dump-config`，只在内存里解析）→ 私有 profile 的路由；补丁层内容不同才重写。 */
  async #syncRoutes(entry: DshEntry, paths: MemberProfilePaths): Promise<RouteSync> {
    const result = await this.#o.runner.run({ argv: ownerDumpArgvOf(entry, paths.owner), cwd: paths.home, env: { DSH_HOME: paths.home }, timeoutMs: DUMP_TIMEOUT_MS })
    if (result.timedOut || result.code !== 0 || result.truncated) throw new Error(`读所属 profile ${paths.owner} 的配置失败（${result.timedOut ? '超时' : result.truncated ? '输出被截断' : `退出码 ${String(result.code)}`}）`)
    const routes = routesOf(parseDump(result.lines.join('\n')))
    await writeProfilePatch(paths, routes)
    return routes
  }

  /** 只读探测：只经只读客户端（发不出对话）；会话不论成败都 close 并删痕迹。 */
  async #readConfigOptions(argv: readonly string[], env: Readonly<Record<string, string>>, paths: MemberProfilePaths, verdict: MemberLaunchVerdict): Promise<unknown[]> {
    const proc: AcpProcessLike = this.#o.runner.spawn({ argv, cwd: paths.probeCwd, env })
    const client = createReadOnlyClient(proc, this.#o.probeStepMs ?? PROBE_STEP_MS, `${DSH_NATIVE_DISPLAY_NAME}模型目录探测`)
    let sessionId: string | undefined
    try {
      const init = await client.initialize()
      const mismatch = this.checkAgentInfo(init.agentInfo) ?? recheckOf(verdict)
      if (mismatch !== undefined) throw new Error(mismatch)
      const created = await client.newSession(paths.probeCwd)
      sessionId = created.sessionId
      const readings: unknown[] = [created.configOptions]
      const configId = modelConfigIdOf(created.configOptions)
      const current = readings[0]
      for (const model of advertisedModelsOf(current)) {
        if (configId === undefined || readings.some(r => isCurrent(r, model.value))) continue
        readings.push(await client.setConfigOption(sessionId, configId, model.value))
      }
      return readings
    } finally {
      // DQ-003：先 session/close（只读客户端补的唯一一个会话方法，仍发不出对话，#42），再结束进程、删痕迹。
      if (sessionId !== undefined) await client.closeSession(sessionId).catch(() => undefined)
      await client.close()
      if (sessionId !== undefined) await removeProbeSession(paths, sessionId).catch(() => 0)
    }
  }
}

/** 核验结论的拉起后复核（没有复核项 = 通过）。 */
function recheckOf(verdict: MemberLaunchVerdict): string | undefined {
  return verdict.ok ? verdict.recheck?.() : verdict.reason
}

function modelConfigIdOf(configOptions: unknown): string | undefined {
  if (!Array.isArray(configOptions)) return undefined
  const hit = (configOptions as { id?: unknown; category?: unknown }[]).find(o => o.category === 'model' && typeof o.id === 'string')
  return hit?.id as string | undefined
}

function isCurrent(configOptions: unknown, value: string): boolean {
  if (!Array.isArray(configOptions)) return false
  return (configOptions as { category?: unknown; currentValue?: unknown }[]).some(o => o.category === 'model' && o.currentValue === value)
}
