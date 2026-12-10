/**
 * F014 T006 —— Claude 订阅额度只读读取器（spec FR-007 / NFR-002 / TR-002；design §5「Claude 额度读取」；PRD §9 Q-020 已关闭）。
 *
 * 读 CLI 自己凭据里的 access token，GET `oauth/usage`，只认 `five_hour` / `seven_day` 两个窗口。
 *
 * 纪律：
 * - **凭据只读**（静默失效 #9）：不复制、不改写、不刷新；token 过期即报 `token_expired`、不发请求；token 不进任何输出。
 * - **不自建传输**：普通 `fetch`。代理由 dsh 启动器在加载插件前装好的进程级策略决定（`@deepseek-ai/dsh-http-proxy`，
 *   来源为导出的 `HTTPS_PROXY` 等与 `$DSH_HOME/.env`）；另建传输会绕开它（spikes/claude-quota-probe「F014 T002 复测」）。
 * - 任何失败只降级为「不可读」，不影响派工与别的能力判定。
 */
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import type { RuntimeInfoExtras } from '@qiaozhi/orkest-cli-detection'
import type { RateLimitWindow } from '@qiaozhi/orkest-contracts'

import { RATE_LIMITS_NOTE, RATE_LIMITS_READ_NOTE } from './account.ts'

export const CLAUDE_USAGE_URL = 'https://api.anthropic.com/api/oauth/usage'
/** 读数复用时长（design §5）。失败结论同样复用，避免在端点异常时反复请求。 */
export const QUOTA_CACHE_MS = 60_000
/** 单次请求的整体上限。 */
export const QUOTA_TIMEOUT_MS = 8_000

/** 七类失败（与 spec FR-007 / AC-006 一一对应）。 */
export type QuotaFailure = 'token_missing' | 'token_expired' | 'http_401' | 'network_rejected' | 'http_other' | 'timeout' | 'malformed'

export type QuotaRead =
  | { readonly ok: true; readonly windows: readonly RateLimitWindow[]; readonly observedAt: number }
  | { readonly ok: false; readonly failure: QuotaFailure; readonly reason: string; readonly observedAt: number }

/** API key 登录按量计费：没有额度窗口（界面显示 ∞），不读 OAuth 凭据（F014-CODE-013）。 */
export const API_KEY_QUOTA_NOTE = 'API key 按量计费，没有额度窗口'

/** 适配器只依赖这个窄接口（测试注入替身；没有它时额度不读）。 */
export interface ClaudeQuotaSource {
  read(options?: { readonly force?: boolean }): Promise<QuotaRead>
}

export type QuotaFetch = (url: string, init?: RequestInit) => Promise<Response>

export interface QuotaReaderOptions {
  /** 凭据目录；缺省 `CLAUDE_CONFIG_DIR` → `~/.claude`（每次读取时解析，跟随环境）。 */
  readonly credentialsDir?: string
  readonly fetch?: QuotaFetch
  readonly now?: () => number
  /** debug 日志（只写类别、耗时、窗口数）。 */
  readonly log?: (line: string) => void
}

/** 只认这两个窗口；键 → 规范标签。 */
const WINDOWS: readonly (readonly [string, string])[] = [['five_hour', '5H'], ['seven_day', '7D']]

const REASONS: Record<Exclude<QuotaFailure, 'http_other'>, string> = {
  token_missing: '读不到 Claude Code 的登录凭据（未登录，或凭据不在默认位置）',
  token_expired: '登录凭据已过期，打开 Claude Code 一次即可刷新',
  http_401: '额度端点拒绝了登录凭据（请在 Claude Code 里重新登录）',
  network_rejected: '额度端点不可达（检查 dsh 的代理设置：HTTPS_PROXY 或 $DSH_HOME/.env）',
  timeout: `额度端点 ${QUOTA_TIMEOUT_MS / 1000} 秒内没有响应`,
  malformed: '额度端点的响应里没有 5 小时 / 7 天窗口（接口可能已变）',
}

/**
 * 造一个读取器：60 秒缓存（失败也缓存）、并发合流、`force` 穿透缓存。
 * @param options - 凭据目录、fetch、时钟与日志（测试注入；生产全用缺省）。
 */
export function createClaudeQuotaReader(options: QuotaReaderOptions = {}): ClaudeQuotaSource {
  const now = options.now ?? Date.now
  const doFetch: QuotaFetch = options.fetch ?? ((url, init) => fetch(url, init))
  let cached: QuotaRead | undefined
  let inFlight: Promise<QuotaRead> | undefined

  const readOnce = async (): Promise<QuotaRead> => {
    const started = now()
    const result = await readUsage(options.credentialsDir ?? defaultCredentialsDir(), doFetch, started)
    options.log?.(`Claude 额度读取：${result.ok ? 'ok' : result.failure} · ${Math.max(0, now() - started)}ms · ${result.ok ? result.windows.length : 0} 个窗口`)
    cached = result
    return result
  }

  return {
    async read(readOptions = {}) {
      if (inFlight !== undefined) return inFlight
      if (readOptions.force !== true && cached !== undefined && now() - cached.observedAt < QUOTA_CACHE_MS) return cached
      inFlight = readOnce().finally(() => { inFlight = undefined })
      return inFlight
    },
  }
}

function defaultCredentialsDir(): string {
  return process.env['CLAUDE_CONFIG_DIR']?.trim() || join(homedir(), '.claude')
}

async function readUsage(dir: string, doFetch: QuotaFetch, at: number): Promise<QuotaRead> {
  const read = readToken(dir, at)
  if (!read.ok) return failed(read.failure, at)
  const token = read.token
  let response: Response
  try {
    response = await doFetch(CLAUDE_USAGE_URL, {
      headers: { Authorization: `Bearer ${token}`, 'anthropic-beta': 'oauth-2025-04-20' },
      signal: AbortSignal.timeout(QUOTA_TIMEOUT_MS),
    })
  } catch (error) {
    return failed(isTimeout(error) ? 'timeout' : 'network_rejected', at)
  }
  let body: unknown
  try { body = JSON.parse(await response.text()) } catch { body = undefined }
  if (response.status === 401) return failed('http_401', at)
  if (response.status === 403 && isForbidden(body)) return failed('network_rejected', at)
  if (!response.ok) return { ok: false, failure: 'http_other', reason: `额度端点返回 HTTP ${response.status}`, observedAt: at }
  const windows = windowsOf(body)
  return windows === undefined ? failed('malformed', at) : { ok: true, windows, observedAt: at }
}

/** 读 token：缺失 / 过期返回失败类别；**只读**，不碰 refresh token。 */
function readToken(dir: string, at: number): { readonly ok: true; readonly token: string } | { readonly ok: false; readonly failure: 'token_missing' | 'token_expired' } {
  let oauth: Record<string, unknown>
  try {
    oauth = (JSON.parse(readFileSync(join(dir, '.credentials.json'), 'utf8')) as { claudeAiOauth?: Record<string, unknown> }).claudeAiOauth ?? {}
  } catch {
    return { ok: false, failure: 'token_missing' }
  }
  const token = oauth['accessToken']
  if (typeof token !== 'string' || token === '') return { ok: false, failure: 'token_missing' }
  const expiresAt = oauth['expiresAt']
  if (typeof expiresAt === 'number' && expiresAt <= at) return { ok: false, failure: 'token_expired' }
  return { ok: true, token }
}

/** 按窗口独立解析：缺一个就不显示那一个，一个都没有才是「结构不符」（spec 边界场景）。 */
function windowsOf(body: unknown): readonly RateLimitWindow[] | undefined {
  if (body === null || typeof body !== 'object') return undefined
  const out: RateLimitWindow[] = []
  for (const [key, label] of WINDOWS) {
    const w = (body as Record<string, unknown>)[key]
    if (w === null || typeof w !== 'object') continue
    const utilization = (w as Record<string, unknown>)['utilization']
    const resetsAt = Date.parse(String((w as Record<string, unknown>)['resets_at']))
    if (typeof utilization !== 'number' || !Number.isFinite(utilization) || Number.isNaN(resetsAt)) continue
    out.push({ label, usedPercent: utilization, resetsAt })
  }
  return out.length === 0 ? undefined : out
}

function isForbidden(body: unknown): boolean {
  if (body === null || typeof body !== 'object') return false
  const record = body as { readonly type?: unknown; readonly error?: { readonly type?: unknown } | null }
  return record.type === 'forbidden' || record.error?.type === 'forbidden' // 真实形态是外层 error（2026-11-02 实测）
}

function isTimeout(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
}

function failed(failure: Exclude<QuotaFailure, 'http_other'>, at: number): QuotaRead {
  return { ok: false, failure, reason: REASONS[failure], observedAt: at }
}

/** 额度读数 → 运行时信息字段（读到 → 窗口 + 读取时刻 + 口径；读不出 → 原因；没读 → 原口径）。 */
export function quotaExtras(quota: QuotaRead | undefined): Pick<RuntimeInfoExtras, 'rateLimits' | 'rateLimitsNote' | 'rateLimitsObservedAt'> {
  if (quota === undefined) return { rateLimitsNote: RATE_LIMITS_NOTE }
  // 只给原因：「额度读不出：」前缀由展示处（core-ui `quotaOf`）统一加，这里再加就重复（F014 FR-007）。
  if (!quota.ok) return { rateLimitsNote: quota.reason }
  return { rateLimits: quota.windows, rateLimitsNote: quota.windows.length === 0 ? API_KEY_QUOTA_NOTE : RATE_LIMITS_READ_NOTE, rateLimitsObservedAt: quota.observedAt }
}
