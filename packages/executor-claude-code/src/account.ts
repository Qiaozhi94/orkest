/**
 * 账户口径（FR-009 / T023）：登录态与额度。
 *
 * 两条纪律：
 * 1. **登录态只来自 CLI 自身命令**（`claude auth status`），绝不读凭据文件（DR-002 / NFR-003，
 *    读副本会触发 token 刷新，让用户本机登录失效）；
 * 2. **额度拿不到就 unknown，不猜**（design §9）：claude 没有 codex `account/rateLimits/read`
 *    的对等方法。运行中 CLI 偶发 `rate_limit_event` 帧，但那是会话内的观测，不构成账户额度的
 *    只读接口，本适配器不据它推断（也不跨会话缓存）。
 */

import type { AuthState, ModelEfforts } from '@qiaozhi/orkest-contracts'

/** `claude auth status`（只读查询，不修改任何 CLI 配置）。 */
export const AUTH_STATUS_ARGS = ['auth', 'status'] as const

/** 账户查询的预算（`--version` / `auth status` 都不该占 `run()` 的默认超时）。 */
export const AUTH_TIMEOUT_MS = 10_000

/** 额度口径说明（写进 `AdapterRuntimeInfo.rateLimitsNote`，供消费方区分「没有」与「拿不到」）。 */
export const RATE_LIMITS_NOTE =
  'Claude CLI 没有只读额度命令：额度经只读接口读取 5 小时 / 7 天窗口（F014，60 秒缓存）；' +
  '本适配器实例未注入读取器时不读，`rateLimits` 省略、能力位 `rate_limits` 置 false（拿不到就是 unknown，不猜）。' +
  '会话内偶发的 `rate_limit_event` 帧只作原始事件透传，不据此推断账户额度。'

/** F014：读到额度时的口径说明。 */
export const RATE_LIMITS_READ_NOTE = '经只读接口读取 5 小时 / 7 天窗口（60 秒缓存，不刷新登录凭据）'

/**
 * 可用模型查询（`/model` 的程序化等价物）：stream-json 控制协议的 `initialize` 应答带 `models`
 * （claude 2.1.280 实测，只握手不发消息、不产生对话、不花额度，约 3 秒）。
 * `--safe-mode`：不跑用户 hook / 插件 / MCP（探测不得有副作用）；`--no-session-persistence`：不落会话文件。
 */
export const MODELS_QUERY_ARGS = ['-p', '--safe-mode', '--no-session-persistence', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'] as const
export const MODELS_QUERY_REQUEST = JSON.stringify({ type: 'control_request', request_id: 'orkest-models', request: { subtype: 'initialize' } })
export const MODELS_TIMEOUT_MS = 20_000
/** 模型列表的复用时长（同一 CLI 路径 + 版本）。 */
export const MODELS_CACHE_MS = 10 * 60_000

/** 从 initialize 应答里读出可用模型（去掉非具体型号的 `default`）；读不出返回 `undefined`（不猜）。 */
export function parseInitializeModels(lines: readonly string[]): readonly string[] | undefined {
  for (const line of lines) {
    if (!line.includes('control_response')) continue
    try {
      const frame = JSON.parse(line) as { type?: unknown; response?: { subtype?: unknown; response?: { models?: unknown } } }
      if (frame.type !== 'control_response' || frame.response?.subtype !== 'success') continue
      const models = frame.response.response?.models
      if (!Array.isArray(models)) return undefined
      const values = models
        .map(m => (typeof m === 'object' && m !== null ? (m as { value?: unknown }).value : undefined))
        .filter((v): v is string => typeof v === 'string' && v.length > 0 && v !== 'default')
      return values.length > 0 ? values : undefined
    } catch { /* 不是完整 JSON：看下一行 */ }
  }
  return undefined
}

/**
 * 从 initialize 应答里读出每模型可选深度（BUG-20260929003）：`supportsEffort && supportedEffortLevels`，CLI 原值、原顺序；
 * 不支持或没给的模型不报，全都没有返回 `undefined`（不猜，`probe.ts` 里的深度说明文字不是数据源）。
 */
export function parseInitializeModelEfforts(lines: readonly string[]): ModelEfforts | undefined {
  for (const line of lines) {
    if (!line.includes('control_response')) continue
    try {
      const frame = JSON.parse(line) as { type?: unknown; response?: { subtype?: unknown; response?: { models?: unknown } } }
      if (frame.type !== 'control_response' || frame.response?.subtype !== 'success') continue
      const models = frame.response.response?.models
      if (!Array.isArray(models)) return undefined
      const out: Record<string, { efforts: readonly string[] }> = {}
      for (const m of models) {
        if (typeof m !== 'object' || m === null) continue
        const { value, supportsEffort, supportedEffortLevels } = m as { value?: unknown; supportsEffort?: unknown; supportedEffortLevels?: unknown }
        if (typeof value !== 'string' || value.length === 0 || value === 'default' || supportsEffort !== true || !Array.isArray(supportedEffortLevels)) continue
        const efforts = [...new Set(supportedEffortLevels.filter((e): e is string => typeof e === 'string' && e.length > 0))]
        if (efforts.length > 0) out[value] = { efforts }
      }
      return Object.keys(out).length === 0 ? undefined : out
    } catch { /* 不是完整 JSON：看下一行 */ }
  }
  return undefined
}

/** 从 `auth status` 的 JSON 里读出认证状态；读不出返回 `undefined`（不假装已登录）。 */
export function authFromStatusJson(value: unknown): AuthState | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as { loggedIn?: unknown; authMethod?: unknown }
  const state: AuthState['state'] =
    record.loggedIn === true ? 'signed_in' : record.loggedIn === false ? 'signed_out' : 'unknown'
  const method = typeof record.authMethod === 'string' ? record.authMethod : ''
  const mode: AuthState['mode'] = /api/i.test(method) ? 'api_key' : 'cli_login'
  return { mode, state }
}

/**
 * 解析 `claude auth status` 的输出。
 *
 * 容错是刻意的：CLI 可能在 JSON 之前打一行提示，因此先整体解析，失败再从最后一行往回找
 * 第一个对象行。全部失败返回 `undefined`——由调用方落 `unknown`，不得默认成已登录。
 */
export function parseAuthStatus(raw: string): AuthState | undefined {
  const text = raw.trim()
  if (text.length === 0) return undefined
  try {
    const parsed = authFromStatusJson(JSON.parse(text))
    if (parsed !== undefined) return parsed
  } catch {
    /* 继续按行找 */
  }
  const lines = text.split('\n')
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]?.trim() ?? ''
    if (!line.startsWith('{')) continue
    try {
      const parsed = authFromStatusJson(JSON.parse(line))
      if (parsed !== undefined) return parsed
    } catch {
      /* 继续 */
    }
  }
  return undefined
}
