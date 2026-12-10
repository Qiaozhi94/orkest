/**
 * 探测（F008 FR-001 / FR-002 / FR-010 / design §2 `probe.ts`）。
 *
 * - 载体：进程内 `PATH` 扫描 + realpath 选 shim（`carrier.ts`），版本经 runner（底层 `ctx.subprocess`）跑 `--version`；
 *   runner 的候选覆盖（`cliPaths` / 环境变量）解析出的路径同样过 realpath 校验，不是 shim 即不可用。
 * - 登录态与当前默认模型：在**只读探测进程**里调 `workspace/readState`（模型目录非空即视为 provider 已配置）；
 *   zcode 本机用量 `usage/stats` 同在该进程里读（用户默认库，不含成员）。只读探测进程不设私有库、不建会话、
 *   不发消息，只经 `spawnReadOnlyProbe()` 拿到的 {@link ZcodeReadOnlyClient}（静默失效第 16 条的唯一例外）。
 * - `approvals_active`：只读解析本机放行面（`settings.ts`）。
 * 探测不调用模型、不写 `~/.zcode`、不改配置。
 */

import { homedir } from 'node:os'

import { CLI_DEFAULT_MODEL } from '@qiaozhi/orkest-contracts'
import type { AdapterProbe, AdapterRuntimeInfo, AuthState, CatalogState, LocalUsage, ModelEfforts } from '@qiaozhi/orkest-contracts'
import { detectionToProbe, detectionToRuntimeInfo } from '@qiaozhi/orkest-cli-detection'
import type { CliDetection } from '@qiaozhi/orkest-cli-detection'
import type { LocalRunner } from '@qiaozhi/orkest-runner-local'

import { DECLARED, STATIC_REASONS, ZCODE_EXECUTOR_ID } from './capabilities.ts'
import { NODE_FS, isShimRealpath, resolveCarrier } from './carrier.ts'
import type { CarrierFs } from './carrier.ts'
import { readApprovals } from './settings.ts'
import type { ApprovalsSummary } from './settings.ts'
import { spawnReadOnlyProbe } from './transport.ts'
import type { ZcodeReadOnlyClient, ZcodeReadState, ZcodeSpawn } from './transport.ts'

/** 门前探针与开工复查所用版本（T005：3.11.2-22 / 运行时 0.16.5）；低于下限即 `incompatible_version`，高于上限只告警。 */
export const MIN_VERIFIED_VERSION = '3.11.2'
export const DEFAULT_VERIFIED_RANGE = '>=3.11.2 <3.12.0'
/** runner 的环境变量覆盖名（同样要过 realpath 校验）。 */
export const ZCODE_BIN_ENV = 'ORKEST_ZCODE_BIN'
/** 拉起复用在线检测的时长（与 OpenCode / Codex 同值）。 */
export const DETECTION_TTL_MS = 60_000
/** 额度口径（Q-002）。 */
export const RATE_LIMITS_NOTE = 'zcode 没有额度窗口与重置时间：只有本机用量统计（不含 Orkest 成员），额度不可读'
/** 本机用量的统计区间。 */
export const USAGE_RANGE = '7d'

/**
 * F014 T017（FR-012；F008 FR-010）：`usage/stats` → 本机用量。读的是用户默认库，**不含** Orkest 成员（成员各用私有库）；与成员用量
 * 不相加、各注口径。形状取自门前探针 Q14（`totalSessions` / `totalTurns` / `totalTokens`）；一个数值都没有就不报。
 */
export function localUsageOf(usage: unknown): LocalUsage | undefined {
  if (usage === null || typeof usage !== 'object') return undefined
  const u = usage as Record<string, unknown>
  const num = (key: string) => (typeof u[key] === 'number' ? u[key] : undefined)
  const sessions = num('totalSessions'), turns = num('totalTurns'), totalTokens = num('totalTokens')
  if (sessions === undefined && turns === undefined && totalTokens === undefined) return undefined
  return {
    label: 'zcode 本机用量（默认库，不含 Orkest 成员）', window: USAGE_RANGE,
    ...(sessions === undefined ? {} : { sessions }), ...(turns === undefined ? {} : { turns }), ...(totalTokens === undefined ? {} : { totalTokens }),
  }
}

export interface ZcodeProbeOptions {
  readonly runner: LocalRunner
  readonly spawn: ZcodeSpawn
  readonly binary?: string
  readonly verifiedRange?: string
  readonly fs?: CarrierFs
  readonly pathEnv?: string
  readonly home?: string
  readonly now?: () => number
}

/** 一次 `workspace/readState` 的结论。 */
export interface ModelState {
  /** 模型目录条目数（0 = 未配置 provider）。 */
  readonly catalogSize: number
  /** 当前默认模型（`settings.model.current`）。 */
  readonly currentModel?: string
  /** 当前默认模型的显示名（模型目录里的 `label`）。 */
  readonly currentLabel?: string
  /** 当前默认模型可选的深度（`settings.thoughtLevel.available`）。 */
  readonly efforts: readonly string[]
  readonly defaultEffort?: string
}

interface Snapshot {
  readonly detection: CliDetection
  readonly models?: ModelState
  readonly usage?: unknown
  readonly approvals?: ApprovalsSummary
  readonly catalog?: CatalogState
}

/** `workspace/readState` → 模型结论。 */
export function modelStateOf(state: ZcodeReadState): ModelState {
  const catalog = Array.isArray(state.modelCatalog?.available) ? state.modelCatalog.available : []
  const current = state.settings?.model?.current
  const currentModel = typeof current?.modelId === 'string' ? current.modelId : undefined
  const entry = catalog.find(e => {
    const ref = (e as { ref?: { modelId?: unknown; providerId?: unknown } }).ref
    return ref?.modelId === current?.modelId && ref?.providerId === current?.providerId
  }) as { label?: unknown } | undefined
  const thought = (state.settings as { thoughtLevel?: { available?: unknown; defaultLevel?: unknown } } | undefined)?.thoughtLevel
  const efforts = Array.isArray(thought?.available) ? thought.available.map(l => (typeof l === 'object' && l !== null ? (l as { value?: unknown }).value : undefined)).filter((v): v is string => typeof v === 'string') : []
  return {
    catalogSize: catalog.length,
    ...(currentModel === undefined ? {} : { currentModel }),
    ...(typeof entry?.label === 'string' ? { currentLabel: entry.label } : {}),
    efforts,
    ...(typeof thought?.defaultLevel === 'string' ? { defaultEffort: thought.defaultLevel } : {}),
  }
}

export class ZcodeProbe {
  readonly #o: ZcodeProbeOptions
  #snapshot: Snapshot | undefined
  #detected: { readonly at: number; readonly detection: CliDetection; readonly key?: string } | undefined

  constructor(options: ZcodeProbeOptions) {
    this.#o = options
  }

  /** 最近一次探测得到的模型结论（组合展示名用）。 */
  get models(): ModelState | undefined {
    return this.#snapshot?.models
  }

  async probe(): Promise<AdapterProbe> {
    const detection = await this.detect()
    let snapshot: Snapshot = { detection }
    if (detection.state === 'online' && detection.path !== undefined) {
      const read = await this.#readOnly(detection.path)
      snapshot = { ...read, approvals: readApprovals(this.#o.home === undefined ? {} : { home: this.#o.home }) }
    }
    this.#snapshot = snapshot
    this.#detected = { at: this.#now(), detection: snapshot.detection, key: this.#settingsKey() }
    const offline = snapshot.detection.state === 'offline'
    return detectionToProbe(
      snapshot.detection,
      { ...DECLARED, approvals_active: !offline && snapshot.approvals?.active === true },
      { ...STATIC_REASONS, approvals_active: offline ? `离线（${snapshot.detection.reason ?? '未给原因'}）：approvals_active 按 false 处理` : snapshot.approvals?.reason ?? '未能完成放行面探测' },
    )
  }

  async runtimeInfo(probe: AdapterProbe, runtimeId: string): Promise<AdapterRuntimeInfo> {
    void probe
    const snapshot = this.#snapshot ?? { detection: await this.detect() }
    const models = snapshot.models
    const auth: AuthState = { mode: 'cli_login', state: models === undefined ? 'unknown' : models.catalogSize > 0 ? 'signed_in' : 'signed_out' }
    const catalog: CatalogState = snapshot.catalog ?? { state: 'unknown', reason: '尚未读取 zcode 模型目录（未经 probe）' }
    const efforts: ModelEfforts | undefined = models !== undefined && models.efforts.length > 0
      ? { [CLI_DEFAULT_MODEL]: { efforts: models.efforts, ...(models.defaultEffort === undefined ? {} : { defaultEffort: models.defaultEffort }) } }
      : undefined
    const info = detectionToRuntimeInfo(snapshot.detection, runtimeId, {
      auth,
      rateLimitsNote: RATE_LIMITS_NOTE,
      catalog,
      ...(models === undefined || models.catalogSize === 0 ? {} : { availableModels: [CLI_DEFAULT_MODEL], defaultModel: CLI_DEFAULT_MODEL }),
      ...(models?.currentLabel ?? models?.currentModel) === undefined ? {} : { defaultModelLabel: (models?.currentLabel ?? models?.currentModel) as string },
      ...(efforts === undefined ? {} : { modelEfforts: efforts }),
    })
    const localUsage = localUsageOf(snapshot.usage) // F014 T017：本机用量（不含成员）
    return info.state === 'online' && localUsage !== undefined ? { ...info, localUsage } : info
  }

  /**
   * 拉起用的检测：{@link DETECTION_TTL_MS} 内的在线结论（含登录态）复用；否则重测载体并在只读探测进程里重读模型目录——
   * 未配置模型即 `not_signed_in`，同时刷新当前默认模型的档位（深度核对以拉起前读到的为准，D1 ④）。
   */
  async detectionForLaunch(): Promise<CliDetection> {
    const cached = this.#detected
    // F013 T010：缓存以当前路径与版本范围为键，设置改了不等 TTL。
    if (cached !== undefined && cached.detection.state === 'online' && this.#now() - cached.at < DETECTION_TTL_MS && cached.key === this.#settingsKey()) return cached.detection
    const detection = await this.detect()
    if (detection.state !== 'online' || detection.path === undefined) return detection
    const read = await this.#readOnly(detection.path)
    this.#snapshot = { ...this.#snapshot, ...read }
    this.#detected = { at: this.#now(), detection: read.detection, key: this.#settingsKey() }
    return read.detection
  }

  /** 载体解析 + 版本（不 exec 解析载体；版本经 runner）。 */
  async detect(): Promise<CliDetection> {
    const observedAt = this.#now()
    const fs = this.#o.fs ?? NODE_FS
    const carrier = resolveCarrier({ ...(this.#o.binary === undefined ? {} : { binary: this.#o.binary }), ...(this.#o.pathEnv === undefined ? {} : { pathEnv: this.#o.pathEnv }) }, fs)
    let detection: CliDetection
    if (!carrier.ok) {
      detection = { executorId: ZCODE_EXECUTOR_ID, state: 'offline', reason: `missing_binary：${carrier.reason}`, observedAt }
    } else {
      detection = await this.#o.runner.detect({ executorId: ZCODE_EXECUTOR_ID, binEnv: ZCODE_BIN_ENV, binNames: [carrier.shim], versionArgs: ['--version'], verifiedRange: this.#o.verifiedRange ?? DEFAULT_VERIFIED_RANGE })
      if (detection.state === 'online' && detection.path !== undefined && detection.path !== carrier.shim && !isShim(detection.path, fs)) {
        detection = { executorId: ZCODE_EXECUTOR_ID, state: 'offline', reason: `missing_binary：runner 解析到的 ${detection.path} 不是 zcode-app-cli 的 shim`, observedAt }
      }
    }
    this.#detected = { at: this.#now(), detection, key: this.#settingsKey() }
    return detection
  }

  #settingsKey(): string { return `${this.#o.runner.cliPathOverride?.(ZCODE_EXECUTOR_ID) ?? ''}|${this.#o.binary ?? ''}|${this.#o.verifiedRange ?? ''}` }

  async #readOnly(shim: string): Promise<Snapshot> {
    const detection = this.#detected?.detection as CliDetection
    let client: ZcodeReadOnlyClient | undefined
    try {
      client = spawnReadOnlyProbe({ spawn: this.#o.spawn, shim, cwd: this.#o.home ?? homedir() })
      const home = this.#o.home ?? homedir()
      const models = modelStateOf(await client.readState(home))
      if (models.catalogSize === 0) {
        return { detection: { ...detection, state: 'offline', reason: 'not_signed_in：zcode 未配置可用模型' }, models, catalog: { state: 'verified' } }
      }
      const usage = await client.usageStats(USAGE_RANGE).catch(() => undefined)
      return { detection, models, catalog: { state: 'verified' }, ...(usage === undefined ? {} : { usage }) }
    } catch (error) {
      return { detection, catalog: { state: 'unknown', reason: `读取 zcode 模型目录失败：${error instanceof Error ? error.message : String(error)}` } }
    } finally {
      await client?.close()
    }
  }

  #now(): number {
    return (this.#o.now ?? Date.now)()
  }
}

function isShim(path: string, fs: CarrierFs): boolean {
  try {
    return isShimRealpath(fs.realpath(path))
  } catch {
    return false
  }
}
