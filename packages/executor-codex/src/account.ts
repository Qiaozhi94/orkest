/**
 * 账号与额度（FR-009 / US-005 / T019）。
 *
 * 口径（design §9「额度口径」）：**codex 有 `account/rateLimits/read`，拿不到就如实降级并写清原因，
 * 不猜**。三条只读查询走一个**有界的**一次性 app-server：`initialize` + `initialized` 之后依次问
 * `account/read`、`account/rateLimits/read`、`model/list`，然后回收进程（`ephemeral` 线程一个都不开）。
 *
 * 凭据纪律：不读、不复制任何凭据文件；登录态只由 `account/read` 回答（DR-002 / NFR-003）。
 */

import { executorFailure, type AuthState, type CatalogState, type CodexAccountReadiness, type ModelEfforts, type RateLimitWindow } from '@qiaozhi/orkest-contracts'
import type { LocalRunner } from '@qiaozhi/orkest-runner-local'

import { accountReadParams, INITIALIZED_METHOD, initializeParams, modelListParams, rateLimitsReadParams } from './frames.ts'
import { asRecord } from './json.ts'
import { CodexConnection, CODEX_TIMEOUTS } from './protocol.ts'
import { codexAccountUnavailable, type PrivateLaunch } from './private-account.ts'

/** 额度口径说明（成功路径的 note；口径差异必须显式，不猜）。 */
export const RATE_LIMITS_NOTE =
  'account/rateLimits/read：窗口口径随 codex 报告（primary / secondary，resetsAt 已由秒换算为毫秒），不做二次推断'

/** 账户查询失败的 note 前缀。 */
export const ACCOUNT_QUERY_FAILED = '账户查询失败'

/** `account/read` 结论 → 登录态（拿不到就 unknown，不猜 signed_in）。 */
export function parseAuthState(result: unknown): AuthState {
  if (result === undefined || result === null) return { mode: 'cli_login', state: 'unknown' }
  const account = asRecord(result).account
  if (account === null) return { mode: 'cli_login', state: 'signed_out' }
  if (typeof account !== 'object') return { mode: 'cli_login', state: 'unknown' }
  const type = asRecord(account).type
  return type === 'apiKey' ? { mode: 'api_key', state: 'signed_in' } : { mode: 'cli_login', state: 'signed_in' }
}

export function privateAuthStateOf(result: unknown, observedAt = Date.now()): CodexAccountReadiness {
  const account = asRecord(result).account
  if (account === null) return { state: 'unavailable', reason: 'Codex 账号尚未登录 ChatGPT', observedAt }
  if (asRecord(account).type === 'chatgpt') return { state: 'ready', observedAt }
  return { state: 'unknown', reason: 'Codex 账号未报告受管 ChatGPT 登录', observedAt }
}

export function assertPrivateHome(response: unknown, home: string, executorId: string): void {
  if (asRecord(response).codexHome !== home) throw codexAccountUnavailable(executorId, 'Codex 报告的有效目录与账号目录不一致')
}

export async function requirePrivateAuth(connection: CodexConnection, executorId: string): Promise<void> {
  const response = await connection.request('account/read', accountReadParams(), 3_000).catch(() => undefined)
  const auth = privateAuthStateOf(response)
  if (auth.state !== 'ready') throw codexAccountUnavailable(executorId, auth.reason ?? 'Codex 账号认证状态未知')
}

export async function checkPrivateAuthorization(runner: LocalRunner, launch: PrivateLaunch, executorId: string): Promise<void> {
  const connection = new CodexConnection({ process: runner.spawn(launch.spec), hooks: {
    onNotification: () => undefined,
    onServerRequest: id => { connection.respondError(id, -32601, '只读认证检查不接受服务端请求') },
    onUnparsed: () => undefined,
    onExit: () => undefined,
  } })
  try {
    connection.start()
    assertPrivateHome(await connection.request('initialize', initializeParams(), CODEX_TIMEOUTS.handshakeMs), launch.home, executorId)
    connection.notify(INITIALIZED_METHOD)
    await requirePrivateAuth(connection, executorId)
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === 'not_ready') throw error
    throw codexAccountUnavailable(executorId, '无法确认 Codex 账号登录状态')
  } finally {
    await connection.close().catch(() => undefined)
  }
}

/** 窗口时长 → 可读标签（只做名称归一，不改数值口径）。 */
export function windowLabel(windowDurationMins: unknown): string {
  switch (windowDurationMins) {
    case 300:
      return '5h'
    case 1440:
      return 'daily(24h)'
    case 10080:
      return 'weekly(7d)'
    default:
      return typeof windowDurationMins === 'number' ? `${windowDurationMins}min` : 'window'
  }
}

function windowsOf(snapshot: Record<string, unknown>, prefix: string): RateLimitWindow[] {
  const windows: RateLimitWindow[] = []
  for (const key of ['primary', 'secondary'] as const) {
    const window = snapshot[key]
    if (typeof window !== 'object' || window === null) continue
    const shaped = asRecord(window)
    windows.push({
      label: `${prefix}${windowLabel(shaped.windowDurationMins)}`,
      ...(typeof shaped.usedPercent === 'number' ? { usedPercent: shaped.usedPercent } : {}),
      // `resetsAt` 是 epoch **秒**，契约要毫秒——换算写在这里，别让消费方猜。
      ...(typeof shaped.resetsAt === 'number' ? { resetsAt: shaped.resetsAt * 1000 } : {}),
    })
  }
  return windows
}

/** `account/rateLimits/read` 结论 → 额度窗口（拿不到就空数组，由 note 说明口径）。 */
export function parseRateLimits(result: unknown): RateLimitWindow[] {
  if (result === undefined || result === null) return []
  const body = asRecord(result)
  const snapshot = asRecord(body.rateLimits)
  if (Object.keys(snapshot).length === 0) return []
  const limitId = typeof snapshot.limitId === 'string' && snapshot.limitId !== 'codex' ? `${snapshot.limitId} ` : ''
  return windowsOf(snapshot, limitId)
}

/** `model/list` 结论 → 可用模型 id（原样使用 CLI 报告的 id，不美化；空目录写 undefined）。 */
export function parseAvailableModels(result: unknown): string[] | undefined {
  if (result === undefined || result === null) return undefined
  const data = asRecord(result).data
  if (!Array.isArray(data)) return undefined
  const ids = data
    .map(asRecord)
    .map(model => (typeof model.id === 'string' ? model.id : undefined))
    .filter((id): id is string => id !== undefined && id.length > 0)
  const unique = [...new Set(ids)]
  return unique.length === 0 ? undefined : unique
}

/**
 * `model/list` 结论 → 每模型可选深度（BUG-20260929003）：`supportedReasoningEfforts[].reasoningEffort` 按 CLI 顺序，
 * `defaultReasoningEffort` 只作提示；没有可选深度的模型不报，全都没有返回 `undefined`（不猜）。
 * 字段名以 `codex app-server generate-ts`（0.157.1）的 `Model` / `ReasoningEffortOption` 为准。
 */
export function parseModelEfforts(result: unknown): ModelEfforts | undefined {
  if (result === undefined || result === null) return undefined
  const data = asRecord(result).data
  if (!Array.isArray(data)) return undefined
  const out: Record<string, { efforts: readonly string[]; defaultEffort?: string }> = {}
  for (const model of data.map(asRecord)) {
    if (typeof model.id !== 'string' || model.id.length === 0 || !Array.isArray(model.supportedReasoningEfforts)) continue
    const efforts = [...new Set(model.supportedReasoningEfforts.map(asRecord).map(o => o.reasoningEffort).filter((e): e is string => typeof e === 'string' && e.length > 0))]
    if (efforts.length === 0) continue
    out[model.id] = { efforts, ...(typeof model.defaultReasoningEffort === 'string' && model.defaultReasoningEffort.length > 0 ? { defaultEffort: model.defaultReasoningEffort } : {}) }
  }
  return Object.keys(out).length === 0 ? undefined : out
}

/**
 * `model/list` 结论 → CLI 当前默认模型（BUG-20261004007）：`isDefault === true` 的那一项；没有或不止一项返回 `undefined`（不猜）。
 */
export function parseDefaultModel(result: unknown): string | undefined {
  if (result === undefined || result === null) return undefined
  const data = asRecord(result).data
  if (!Array.isArray(data)) return undefined
  const ids = data.map(asRecord).filter(m => m.isDefault === true && typeof m.id === 'string' && m.id.length > 0).map(m => m.id as string)
  return ids.length === 1 ? ids[0] : undefined
}

/** 一次账户探测的结论（`runtimeInfo` 的输入）。 */
export interface AccountSnapshot {
  readonly auth: AuthState
  readonly codexAccount?: CodexAccountReadiness
  readonly rateLimits: readonly RateLimitWindow[]
  readonly rateLimitsNote: string
  /** F014 T008：`account/rateLimits/read` 返回的时刻；读不到额度时缺省。 */
  readonly rateLimitsObservedAt?: number
  readonly availableModels?: readonly string[]
  readonly modelEfforts?: ModelEfforts
  /** 模型目录状态（F033 FR-016）：读到非空目录才 `verified`；失败 / 空目录 → `unknown` + 原因。 */
  readonly catalog: CatalogState
  readonly defaultModel?: string
}

/** 账户查询的依赖。 */
export interface AccountQueryDeps {
  readonly runner: LocalRunner
  readonly cliPath: string
  readonly cwd: string
  readonly env?: Readonly<Record<string, string>>
  readonly privateRead?: { readonly launch: PrivateLaunch; readonly executorId: string; readonly publish: (basis: AccountSnapshot) => void }
}

/**
 * 只读查询账户 / 额度 / 模型目录；**任何失败都降级成 `unknown` + note，绝不抛**。
 *
 * 抛出去会被运行时组合方翻成「adapter 离线」，把「账户服务不可用」误报成「CLI 不可用」——
 * 而路径与版本明明已经探测到了。
 * @param deps - 运行时、CLI 路径与工作目录。
 */
export async function readAccountSnapshot(deps: AccountQueryDeps): Promise<AccountSnapshot> {
  const process = deps.runner.spawn(deps.privateRead?.launch.spec ?? {
    argv: [deps.cliPath, 'app-server', '--listen', 'stdio://'],
    cwd: deps.cwd,
    ...(deps.env === undefined ? {} : { env: deps.env }),
  })
  let connection: CodexConnection | undefined
  try {
    connection = new CodexConnection({
      process,
      hooks: {
        onNotification: () => undefined,
        onServerRequest: (id, method) => { connection?.respondError(id, -32601, `账户查询不接受服务端请求：${method}`) },
        onUnparsed: () => undefined,
        onExit: () => undefined,
      },
    })
    connection.start()
    const initialization = await connection.request('initialize', initializeParams(), CODEX_TIMEOUTS.handshakeMs)
    if (deps.privateRead !== undefined) assertPrivateHome(initialization, deps.privateRead.launch.home, deps.privateRead.executorId)
    connection.notify(INITIALIZED_METHOD)
    const account = await connection.request('account/read', accountReadParams())
    // 额度要联网（实测 1.1–4.6s），失败不得拖掉本地的模型目录与已拿到的登录态：组合列表靠模型目录，
    // 丢了就无组合可 @。同样**不得静默**：写进 note。
    if (deps.privateRead !== undefined) {
      const codexAccount = privateAuthStateOf(account)
      const auth: AuthState = { mode: 'cli_login', state: codexAccount.state === 'ready' ? 'signed_in' : (codexAccount.state === 'unavailable' ? 'signed_out' : 'unknown') }
      const models = await readModels(connection)
      const basis: AccountSnapshot = { ...models, auth, codexAccount, rateLimits: [], rateLimitsNote: '额度查询中' }
      deps.privateRead.publish(basis)
      if (codexAccount.state !== 'ready') return { ...basis, rateLimitsNote: '账号登录后可读额度' }
      return { ...basis, ...await readLimits(connection, true) }
    }
    const limits = await readLimits(connection)
    const models = await readModels(connection)
    const rateLimitsNote = models.catalog.state === 'verified' ? limits.rateLimitsNote : `${limits.rateLimitsNote}；${models.catalog.reason ?? '可用模型未报告'}`
    return { ...limits, ...models, rateLimitsNote, auth: parseAuthState(account) }
  } catch (error) {
    const failure = deps.privateRead === undefined ? executorFailure(error) : { class: 'not_ready', message: '私有 Codex 账号认证或目录无法确认' }
    return {
      auth: { mode: 'cli_login', state: 'unknown' },
      ...(deps.privateRead === undefined ? {} : { codexAccount: { state: 'unknown', reason: failure.message, observedAt: Date.now() } }),
      rateLimits: [],
      rateLimitsNote: `${ACCOUNT_QUERY_FAILED}（${failure.class}）：${failure.message}；路径 / 版本仍来自 CLI 探测，不因此判离线`,
      catalog: { state: 'unknown', reason: `${ACCOUNT_QUERY_FAILED}（${failure.class}）：${failure.message}` },
    }
  } finally {
    try {
      await connection?.close()
    } catch {
      // 释放失败只影响进程回收时机，不能顶掉已经拿到的账户结论（run()/terminate 自身有界）。
    }
  }
}

async function readModels(connection: CodexConnection): Promise<Pick<AccountSnapshot, 'availableModels' | 'modelEfforts' | 'defaultModel' | 'catalog'>> {
  try {
    const list = await connection.request('model/list', modelListParams())
    const models = parseAvailableModels(list)
    const efforts = parseModelEfforts(list)
    const defaultModel = parseDefaultModel(list)
    return {
      ...(models === undefined ? {} : { availableModels: models }),
      ...(efforts === undefined ? {} : { modelEfforts: efforts }),
      ...(defaultModel === undefined ? {} : { defaultModel }),
      catalog: models === undefined ? { state: 'unknown', reason: 'model/list 返回空目录或解析不出模型' } : { state: 'verified' },
    }
  } catch (error) {
    return { catalog: { state: 'unknown', reason: `model/list 读取失败：${executorFailure(error).message}` } }
  }
}

async function readLimits(connection: CodexConnection, privateRead = false): Promise<Pick<AccountSnapshot, 'rateLimits' | 'rateLimitsObservedAt' | 'rateLimitsNote'>> {
  try {
    const limits = await connection.request('account/rateLimits/read', rateLimitsReadParams())
    return { rateLimits: parseRateLimits(limits), rateLimitsObservedAt: Date.now(), rateLimitsNote: RATE_LIMITS_NOTE }
  } catch (error) {
    const reason = privateRead ? 'CLI 查询失败' : executorFailure(error).message
    return { rateLimits: [], rateLimitsNote: `account/rateLimits/read 读取失败（${reason}），额度不可读` }
  }
}
