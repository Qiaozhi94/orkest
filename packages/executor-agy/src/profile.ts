/**
 * agy 档案（F047 design §2 `profile.ts`、§4）：executor-acp 协议层之外，agy 成员的全部差异都在这里。
 *
 * - 载体：`<agy> acp --disable-telemetry --gemini-dir <私有 HOME>/.gemini`（FR-002；只用 `agy acp --help` 列出的参数，NFR-004）；
 *   成员进程的 `HOME` 保持用户的；`cwd` 为派工工作目录。拉起前核验私有目录（`private-dir.ts`），不过即 `protocol`、不拉起。
 * - 探测：CLI 路径与版本（runner 探测）→ 私有目录 → 只读探测会话（`probe.ts`）：四态 + 能力形状 + 订阅等级 + 逐模型深度目录。
 * - 审批：三档一律 mode = default（`afterOpen` 里设定，T018 钩子；修复续接回执不含 configOptions）；严格档挂运行期闸；禁用子代理与定时任务。
 * - 交接：文本块通道（`hostToolChannel: 'text_block'`，`mcpServers` 为空，FR-009）。
 * 进程一律经 runner（底层 `ctx.subprocess`，#1），本文件没有 spawn；不读、不复制任何凭据（#9）。
 */

import { homedir } from 'node:os'

import { ExecutorServiceError, agyExecutorIdOf } from '@qiaozhi/orkest-contracts'
import type { AdapterProbe, AdapterRuntimeInfo, AuthState, ExecutorDescriptor, ExecutorEventDraft } from '@qiaozhi/orkest-contracts'
import type { AcpAgentProfile, AcpApprovalVerdict, AcpLaunchInput, AcpLaunchPlan, AcpOpenedConnection, AcpProcessLike, AcpSpawn, AcpToolCallFacts } from '@qiaozhi/orkest-executor-acp'
import { detectionToProbe, detectionToRuntimeInfo } from '@qiaozhi/orkest-cli-detection'
import type { CliDetection } from '@qiaozhi/orkest-cli-detection'
import type { LocalRunner } from '@qiaozhi/orkest-runner-local'

import { AGY_DESCRIPTOR, AGY_DISPLAY_NAME, AGY_EXECUTOR_ID, DECLARED, PERSISTENT_APPROVAL_UNAVAILABLE, STATIC_REASONS } from './capabilities.ts'
import { isForbiddenToolCall, unapprovedResult } from './forbidden.ts'
import { preparePrivateDir } from './private-dir.ts'
import { ONBOARDING_COPY, PROBE_STEP_MS, SIGNED_OUT_COPY, agentInfoMismatch, readProbe } from './probe.ts'
import type { AgyCatalog, ProbeReading } from './probe.ts'
import { USAGE_TIMEOUT_MS, readAgyUsage } from './usage.ts'
import type { AgyUsageReading } from './usage.ts'

/** 指向 agy 可执行文件的环境变量（同 `OPENCODE_BIN`）。 */
export const AGY_BIN_ENV = 'AGY_BIN'
/** 拉起参数（不含路径与私有目录）。 */
export const ACP_ARGS: readonly string[] = Object.freeze(['acp', '--disable-telemetry'])
/** 三档一律设定的 agy 会话模式（T001：shell 命令全部来问；不得使用自动档）。 */
export const MEMBER_MODE = 'default'
/** 额度行写的话（FR-008：agy 不提供额度接口）。 */
export const RATE_LIMITS_UNAVAILABLE = 'agy 不提供额度'
/** 拉起复用探测结论的时长（与 OpenCode / dsh 原生同口径）；`probe()` 总是重测。 */
export const DETECTION_TTL_MS = 60_000
const APPROVALS_ACTIVE_REASON = '只读探测通过：三档一律 mode = default，shell 命令与 /tmp 以外的编辑每次 session/request_permission 转交 Orkest'

/** 限额类错误的关键词（T001 未能触发真实样本，design §4「限额」）。 */
const RATE_LIMIT = /quota|credits|RESOURCE_EXHAUSTED|\b429\b|rate.?limit/iu

export interface AgyProfileOptions {
  readonly runner: LocalRunner
  /**
   * F050：额外账号 id（执行器 id `agy-<id>`、私有目录 `orkest/agy-accounts/<id>`）；省略 = 缺省账号（`agy`，F047 原样）。
   * id 由 contracts 的规则核验，不合规即构造失败。
   */
  readonly accountId?: string
  /** F050：用户给账号起的显示名（描述符显示名「agy（<显示名>）」；缺省账号不给即「agy」）。不来自探测。 */
  readonly label?: string
  /** dsh profile 数据根（`ProfileContext.dir`）；缺省 = 私有目录不可用、拒绝拉起。 */
  readonly profileDir: string | undefined
  /** agy 路径覆盖（插件配置 `binary`；取值时现读）。 */
  readonly binary?: string
  /** 用户家目录（缺省 `os.homedir()`）：只用于「私有目录不得在用户 `~/.gemini` 下」的核验。 */
  readonly userHome?: string
  readonly now?: () => number
  readonly probeStepMs?: number
}

interface Snapshot {
  readonly detection: CliDetection
  readonly auth: AuthState
  readonly tier?: string
  readonly catalog?: AgyCatalog
  readonly usage?: AgyUsageReading
}

const offline = (detection: CliDetection, reason: string): CliDetection => ({ ...detection, state: 'offline', reason })

/** `session/prompt` 被拒时的失败事件：额度类关键词 → `rate_limited`，其余原样 `protocol`。 */
export function promptFailureOf(error: unknown): ExecutorEventDraft {
  const message = error instanceof Error ? error.message : typeof error === 'object' && error !== null && typeof (error as { message?: unknown }).message === 'string' ? (error as { message: string }).message : JSON.stringify(error)
  return { kind: 'error', code: RATE_LIMIT.test(message) ? 'rate_limited' : 'protocol', message: `agy session/prompt 失败：${message}` }
}

/** 描述符显示名：缺省账号不给名字即「agy」，给了即「agy（<显示名>）」。 */
export function agyDisplayNameOf(label: string | undefined): string {
  const name = label?.trim() ?? ''
  return name === '' ? AGY_DISPLAY_NAME : `${AGY_DISPLAY_NAME}（${name}）`
}

export class AgyProfile implements AcpAgentProfile {
  /** 按账号的描述符（F050）：缺省账号 id `agy`，额外账号 `agy-<id>`；显示名可在线改（`setLabel`），id 不变（#8）。 */
  readonly descriptor: ExecutorDescriptor
  readonly displayName: string
  readonly accountId: string | undefined
  readonly #executorId: string
  /** F050 design §2「账号句柄与删除」：只读探测也经账号句柄的带闸拉起（删除账号关闸后在途探测不再起进程）；缺省用 `runner.spawn`。 */
  readonly #spawn: AcpSpawn | undefined
  /** ACP 的 `session/resume` 按 cwd 定位会话（同 OpenCode）。 */
  readonly requiresRecordedWorkspace = true
  readonly persistentApprovalUnavailable = PERSISTENT_APPROVAL_UNAVAILABLE
  readonly #o: AgyProfileOptions
  #snapshot: { readonly at: number; readonly value: Snapshot; readonly key: string } | undefined

  /**
   * @param options - 档案选项（可带现读 getter，不展开）。
   * @param wiring.spawn - 账号句柄的带闸拉起（`createAgyAdapter` 给）。
   */
  constructor(options: AgyProfileOptions, wiring: { readonly spawn?: AcpSpawn } = {}) {
    this.#o = options
    this.#spawn = wiring.spawn
    this.accountId = options.accountId
    this.#executorId = agyExecutorIdOf(options.accountId)
    this.displayName = AGY_DISPLAY_NAME
    // 不冻结：改名在同一个句柄上改显示名（AcpAdapter 持有同一个对象），注册表重新登记即推送变化。
    this.descriptor = { ...AGY_DESCRIPTOR, id: this.#executorId, displayName: agyDisplayNameOf(options.label) }
  }

  /** F050：在线改名——只换描述符显示名，不换 id、目录与组合引用。 */
  setLabel(label: string | undefined): void {
    (this.descriptor as { displayName?: string }).displayName = agyDisplayNameOf(label)
  }

  async probe(): Promise<AdapterProbe> {
    const snapshot = await this.#probeUncached()
    this.#snapshot = { at: this.#now(), value: snapshot, key: this.#settingsKey() }
    const down = snapshot.detection.state === 'offline'
    const usage = snapshot.usage
    const rateLimitsActive = !down && usage?.kind === 'ok'
    const rateLimitsReason = down
      ? `离线（${snapshot.detection.reason ?? '未给原因'}）：rate_limits 按 false 处理`
      : (usage?.kind === 'ok' ? STATIC_REASONS.rate_limits! : (usage?.reason ?? RATE_LIMITS_UNAVAILABLE))
    const probe = detectionToProbe(
      snapshot.detection,
      { ...DECLARED, approvals_active: !down, rate_limits: rateLimitsActive },
      { ...STATIC_REASONS, approvals_active: down ? `离线（${snapshot.detection.reason ?? '未给原因'}）：approvals_active 按 false 处理` : APPROVALS_ACTIVE_REASON, rate_limits: rateLimitsReason },
    )
    const detail = down ? offlineDetailOf(snapshot) : undefined
    return detail === undefined ? probe : { ...probe, offlineDetail: detail }
  }

  async runtimeInfo(probe: AdapterProbe): Promise<AdapterRuntimeInfo> {
    void probe
    const snapshot = this.#snapshot?.value ?? (await this.#detectBinary())
    const { detection, auth, tier, catalog, usage } = snapshot
    const quota = usage?.kind === 'ok'
      ? { rateLimits: usage.windows, rateLimitsObservedAt: usage.observedAt, rateLimitsNote: usage.note }
      : usage?.kind === 'unsupported'
        ? { rateLimitsUnavailable: RATE_LIMITS_UNAVAILABLE, rateLimitsNote: usage.reason }
        : usage?.kind === 'failed'
          ? { rateLimitsNote: usage.reason }
          : {}
    const info = detectionToRuntimeInfo(detection, this.#o.runner.runtimeId, {
      auth,
      ...quota,
      ...(tier === undefined ? {} : { subscriptionTier: tier }),
      hostToolChannel: 'text_block' as const,
      ...(catalog === undefined ? { catalog: { state: 'unknown' as const, reason: '尚未读到模型目录' } } : {
        catalog: { state: 'verified' as const },
        availableModels: catalog.availableModels,
        modelEfforts: catalog.modelEfforts,
        ...(catalog.defaultModel === undefined ? {} : { defaultModel: catalog.defaultModel }),
      }),
    })
    // 离线时 detectionToRuntimeInfo 只带原因：补上探测可信的离线详情（与探测结果的 offlineDetail 同一来源，聚合层实际用的是后者）。
    return info.state === 'offline' ? { ...info, ...offlineDetailOf(snapshot) } : info
  }

  /** 握手核对服务名（NFR-004）。 */
  checkAgentInfo(info: { readonly name?: string; readonly version?: string } | undefined): string | undefined {
    return agentInfoMismatch(info)
  }

  /** 禁用工具（FR-005.3）：三档都生效。 */
  isForbiddenToolCall(call: AcpToolCallFacts): string | undefined {
    return isForbiddenToolCall(call)
  }

  /** T018 钩子：建会话 / 续接之后设 mode = default，返回其 configOptions（续接回执不含 configOptions，DQ-003）。 */
  async afterOpen(conn: AcpOpenedConnection, sessionId: string): Promise<unknown> {
    const result = await conn.setSessionConfigOption({ sessionId, configId: 'mode', value: MEMBER_MODE })
    return result.configOptions
  }

  async prepareLaunch(input: AcpLaunchInput): Promise<AcpLaunchPlan> {
    const started = Date.now()
    if (input.expectedHostToolChannel === 'tool') throw new ExecutorServiceError({ code: 'incompatible_version', message: 'agy 成员只走文本交接块通道（不挂 MCP 桩），与调用方选定的工具通道不符' })
    const dir = await preparePrivateDir(this.#dirInput())
    if (!dir.ok) throw new ExecutorServiceError({ code: 'protocol', message: `agy 成员拉起前核验不通过：${dir.reason}` })
    const { detection } = await this.#detectionForLaunch()
    if (detection.state === 'offline' || detection.path === undefined) throw new ExecutorServiceError({ code: 'not_deliverable', message: `agy 不可用：${detection.reason ?? '未给原因'}` })
    const tier = input.approvalTier ?? 'standard'
    return {
      argv: [detection.path, ...ACP_ARGS, '--gemini-dir', dir.geminiDir],
      // 隔离项在参数里（--gemini-dir 最后由档案定下）；成员进程的 HOME 保持用户的，调用方 env 原样传入。
      env: { ...input.callerEnv },
      redact: [],
      checkAgentInfo: info => this.checkAgentInfo(info),
      hostToolChannel: 'text_block',
      // 子代理 / 定时任务在本轮之外异步运行（T014）：命中禁用工具即结束进程，不只取消本轮。
      forbiddenEndsProcess: true,
      // F047-CODE-016：会话 mode 须保持 default（审批映射的前提）——首轮之前、以及 agy 报 mode 变更后的下一轮之前核验，不是即不发 prompt
      approvalGate: Promise.resolve(memberModeGate),
      ...(tier === 'strict' ? { unapprovedResult } : {}),
      promptFailure: error => promptFailureOf(error),
      timings: { prepareMs: Date.now() - started },
    }
  }

  #now(): number { return (this.#o.now ?? Date.now)() }

  #userHome(): string { return this.#o.userHome ?? homedir() }

  #dirInput(): { readonly profileDir: string | undefined; readonly userHome: string; readonly accountId?: string } {
    return { profileDir: this.#o.profileDir, userHome: this.#userHome(), ...(this.#o.accountId === undefined ? {} : { accountId: this.#o.accountId }) }
  }

  #settingsKey(): string { return `${this.#o.runner.cliPathOverride?.(AGY_EXECUTOR_ID) ?? ''}|${this.#o.binary ?? ''}|${this.#o.profileDir ?? ''}` }

  /** 拉起用的检测：TTL 内的探测结论直接复用（离线即拒绝拉起；设置改了不等 TTL）；没有就只测 CLI 路径与版本。 */
  async #detectionForLaunch(): Promise<Snapshot> {
    const cached = this.#snapshot
    if (cached !== undefined && this.#now() - cached.at < DETECTION_TTL_MS && cached.key === this.#settingsKey()) return cached.value
    return this.#detectBinary()
  }

  async #detectBinary(): Promise<Snapshot> {
    const names = this.#o.binary === undefined || this.#o.binary.length === 0 ? ['agy'] : [this.#o.binary, 'agy']
    // CLI 路径设置共用缺省账号那一份（runner 的 cliPaths.agy）；检测结论里的执行器 id 盖成本账号的（F050 T015：运行时 / 组合按注册 id）。
    const detected = await this.#o.runner.detect({ executorId: AGY_EXECUTOR_ID, binEnv: AGY_BIN_ENV, binNames: names, versionArgs: ['--version'] })
    const detection = detected.executorId === this.#executorId ? detected : { ...detected, executorId: this.#executorId }
    return { detection, auth: { mode: 'cli_login', state: 'unknown' } }
  }

  async #probeUncached(): Promise<Snapshot> {
    const base = await this.#detectBinary()
    const detected = base.detection
    if (detected.state !== 'online' || detected.path === undefined) return base
    const dir = await preparePrivateDir(this.#dirInput())
    if (!dir.ok) return { ...base, detection: offline(detected, `protocol：${dir.reason}`) }
    let proc: AcpProcessLike | undefined
    try {
      // F050：经账号句柄的带闸拉起——删除账号关闸后，挂在 detect / 核验上的探测到这里即被拒，不再起进程。
      const spawn: AcpSpawn = this.#spawn ?? (spec => this.#o.runner.spawn(spec))
      proc = spawn({ argv: [detected.path, ...ACP_ARGS, '--gemini-dir', dir.geminiDir], cwd: dir.home })
      const reading = await readProbe(proc, dir.geminiDir, dir.home, this.#o.probeStepMs ?? PROBE_STEP_MS)
      const baseSnapshot = snapshotOf(reading, detected, dir.geminiDir)
      if (reading.kind !== 'online') return baseSnapshot
      const usage = await readAgyUsage({
        runner: this.#o.runner,
        cliPath: detected.path,
        home: dir.home,
        timeoutMs: Math.min(this.#o.probeStepMs ?? PROBE_STEP_MS, USAGE_TIMEOUT_MS),
        now: () => this.#now(),
      })
      return { ...baseSnapshot, usage }
    } catch (error) {
      return { ...base, detection: offline(detected, `protocol：agy 只读探测失败：${error instanceof Error ? error.message : String(error)}`) }
    } finally {
      if (proc !== undefined && !proc.exited) await proc.terminate().catch(() => undefined)
    }
  }
}

/**
 * 离线也可信的详情（F047 T023，AC-003 / AC-007）：只有「未登录」「需要完成首次引导」两态——探测真的读到了登录态（signed_out / signed_in）；
 * 缺二进制、私有目录不可用、能力形状不符等没有可信登录态的离线不带。聚合层原样并入，运行时页据此显示登录态、版本与「agy 不提供额度」。
 */
function offlineDetailOf(snapshot: Snapshot): AdapterProbe['offlineDetail'] {
  const { detection, auth } = snapshot
  if (auth === undefined || auth.state === 'unknown') return undefined
  return {
    auth,
    ...(detection.version === undefined ? {} : { cliVersion: detection.version }),
    ...(detection.path === undefined ? {} : { cliPath: detection.path }),
  }
}

/** 探测读数 → 快照（四态 + 能力形状不符）。 */
function snapshotOf(reading: ProbeReading, detected: CliDetection, geminiDir: string): Snapshot {
  const unknown: AuthState = { mode: 'cli_login', state: 'unknown' }
  switch (reading.kind) {
    case 'online': return { detection: detected, auth: { mode: 'cli_login', state: 'signed_in' }, tier: reading.tier, catalog: reading.catalog }
    case 'not_signed_in': return { detection: offline(detected, `not_signed_in：${SIGNED_OUT_COPY}（${geminiDir}）`), auth: { mode: 'cli_login', state: 'signed_out' } }
    case 'needs_onboarding': return { detection: offline(detected, `${ONBOARDING_COPY}：登录的账号读不到订阅等级（账号尚未开通 Antigravity），换已开通的账号重新登录，或先用这个账号在 Antigravity 里完成一次首次使用（${geminiDir}）`), auth: { mode: 'cli_login', state: 'signed_in' } }
    case 'incompatible': return { detection: offline(detected, `incompatible_version：agy ${detected.version ?? '版本未知'} 的 ACP 能力形状不符，缺 ${reading.missing.join('、')}（${detected.path ?? ''}）`), auth: unknown }
  }
}

/**
 * 会话 mode 闸（F047-CODE-016，FR-005「三档一律 mode = default」）：读不到 mode 或不是 default 即不通过——agent 自行把 mode 切到
 * auto / accept-edits 时命令与编辑不再来问，标准档与自动档的审批策略层都看不见。
 */
export function memberModeGate(sessionAgent: string | undefined): AcpApprovalVerdict {
  return sessionAgent === MEMBER_MODE ? { ok: true } : { ok: false, reason: `agy 会话 mode 为 ${sessionAgent ?? '（读不到）'}，不是 ${MEMBER_MODE}：Orkest 的审批映射以 default 为前提` }
}

/** 档案工厂（验收轨定义的入口）。 */
export function agyProfile(options: AgyProfileOptions): AgyProfile {
  return new AgyProfile(options)
}
