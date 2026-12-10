/**
 * 失败分类与原因文案（F008 TR-002 / design §7 失败码表）。闭集合沿用 F002 TR-003，不新增分类。
 *
 * 文案纪律：超时回收与被外部杀死都是 `process_exit`、文案区分二者；任何路径都不出现「已停止」、不产生 `user_stopped`
 * （zcode 的 `stop` 不可用，空闲超时是失败结算而不是停止，NFR-001）。
 */

import { ExecutorServiceError } from '@qiaozhi/orkest-contracts'
import type { FailureClass } from '@qiaozhi/orkest-contracts'

import { ZcodeRpcError } from './transport.ts'

/** 一条结构化失败（`error` 事件的 code / message）。 */
export interface ZcodeFailure {
  readonly code: FailureClass
  readonly message: string
  /** 进程已不可用（运行时模型不可用）：结算后结束进程，下次续派由共享层能力闸换会话（FR-007 纵深兜底）。 */
  readonly fatal?: boolean
}

/** 运行时偏好应答超时（服务端 15s 硬限）。 */
export const PREFERENCES_TIMEOUT_CODE = -32022
/** 运行时向客户端要 provider 请求头 / 运行时模型不可用。 */
export const RUNTIME_MODEL_CODE = -32031
export const RUNTIME_MODEL_UNAVAILABLE = 'ZCODE_RUNTIME_MODEL_UNAVAILABLE'

/**
 * provider 侧的限流 / 额度耗尽信号，按运行时 `turn.failed` 的真实形状判（F008-CODE-004 / 017）。
 * zcode-app-cli 3.11.2 `vendor/zcode.cjs`：`error = { type: code ?? coreError.type, code?, message, detail?, attribution?: { providerCode, statusCode, … } }`，
 * 限流的 `type` 为 `model_rate_limited`；`turnPhase` 取轮次状态机的阶段（`awaiting_model_response` / `streaming` / `executing_tools` …，**没有 `model`**）。
 * - 类型：`type` / `code` 含 `rate_limit` / `quota`；
 * - 数字码只认结构化字段：`code` / `status` / `statusCode`（含一层 `cause` / `data`）与 `attribution.providerCode` / `statusCode`——BigModel 1302–1321、HTTP 429；
 * - 文本只在已知且不是工具阶段时匹配——工具输出里出现「频率」「quota」不是限流；阶段未知不按文本猜。
 */
const RATE_LIMIT_CODE = /^(?:13(?:0[2-9]|1\d|2[01])|429)$/u
const RATE_LIMIT_TYPE = /rate_?limit|quota/iu
const RATE_LIMIT_TEXT: readonly RegExp[] = [/insufficient_quota/iu, /rate[_ -]?limit/iu, /quota/iu, /限流|额度|余额不足|频率/u]
/** 工具阶段（文本正则不用在这里：错误正文是工具输出）。 */
const TOOL_PHASES: ReadonlySet<string> = new Set(['scheduling_tools', 'executing_tools', 'aggregating_results'])

/** error 对象及其一层 `cause` / `data` / `attribution` 上的结构化码。 */
function codesOf(error: unknown, nested = true): string[] {
  if (typeof error !== 'object' || error === null) return []
  const o = error as Record<string, unknown>
  const own = [o['code'], o['status'], o['statusCode'], o['providerCode'], o['responseStatus']].filter(v => typeof v === 'string' || typeof v === 'number').map(String)
  return nested ? [...own, ...codesOf(o['cause'], false), ...codesOf(o['data'], false), ...codesOf(o['attribution'], false)] : own
}

/** `type` / `code` 是否为限流类（`model_rate_limited`、`rate_limited`、`insufficient_quota` …）。 */
function rateLimitTyped(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  const o = error as Record<string, unknown>
  return [o['type'], o['code']].some(v => typeof v === 'string' && RATE_LIMIT_TYPE.test(v))
}

/**
 * `turn.failed{error, turnPhase}` → 分类。
 * @param payload - 事件载荷。
 */
export function turnFailureOf(payload: Record<string, unknown>): ZcodeFailure {
  const error = payload['error']
  const phase = typeof payload['turnPhase'] === 'string' ? payload['turnPhase'] : undefined
  const text = describe(error)
  const kind = typeof error === 'object' && error !== null ? (error as { kind?: unknown; category?: unknown }) : {}
  const rateLimited = kind.kind === 'rate_limit' || kind.category === 'rate_limit' || kind.kind === 'quota'
    || rateLimitTyped(error)
    || codesOf(error).some(code => RATE_LIMIT_CODE.test(code))
    || (phase !== undefined && !TOOL_PHASES.has(phase) && RATE_LIMIT_TEXT.some(p => p.test(text)))
  const where = phase === undefined ? '' : `（阶段 ${phase}）`
  if (rateLimited) return { code: 'rate_limited', message: `zcode 模型请求被限流或额度耗尽${where}：${text}（额度不可读，不给重置时间）` }
  return { code: 'protocol', message: `zcode 轮次失败${where}：${text}` }
}

/**
 * 协议请求的错误应答 → 分类。
 * @param error - 请求抛出的异常（`ZcodeRpcError` 或超时 / 退出）。
 */
export function rpcFailureOf(error: unknown): ZcodeFailure {
  if (error instanceof ZcodeRpcError) {
    if (error.code === PREFERENCES_TIMEOUT_CODE) return { code: 'protocol', message: `zcode 运行时偏好应答超时（-32022）：${error.message}` }
    if (error.code === RUNTIME_MODEL_CODE) {
      const data = (typeof error.data === 'object' && error.data !== null ? error.data : {}) as { code?: unknown }
      if (data.code === RUNTIME_MODEL_UNAVAILABLE) {
        return { code: 'protocol', message: 'zcode 会话无法在新进程里继续（接管后续派需要客户端提供带凭据的运行时模型，见 F008 Q-006）', fatal: true }
      }
      return { code: 'protocol', message: `zcode 需要客户端提供 provider 请求头，Orkest 不支持该 provider 形态（-32031）：${error.message}` }
    }
    return { code: 'protocol', message: error.message }
  }
  return { code: 'protocol', message: error instanceof Error ? error.message : String(error) }
}

/** 单轮空闲超时（NFR-001）：失败不是停止。 */
export function idleTimeoutMessage(timeoutMs: number): string {
  const minutes = Math.round(timeoutMs / 60_000)
  const span = minutes >= 1 ? `${String(minutes)} 分钟` : `${String(Math.round(timeoutMs / 1000))} 秒`
  return `zcode 单轮 ${span}无任何事件，已回收进程；这是超时失败，不是停止`
}

/** 进程在轮中退出（被外部杀死 / 意外退出）。 */
export function processExitMessage(status: string): string {
  return `zcode 进程在轮次进行中意外退出（${status}）`
}

function describe(value: unknown): string {
  if (value === undefined || value === null) return '未给出原因'
  if (typeof value === 'string') return value
  if (value instanceof Error) return value.message
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

/**
 * 深度核对（D1 ④）：已知档位里没有该深度即给出拒绝（读不到档位不核对，交给运行时）。原因带三项——组合 ref、请求的深度、
 * 当前默认模型名（派工记录只留失败码 `unsupported`，原因进诊断与日志，见 design §9 残余项）。
 */
export function effortRefusal(known: { readonly levels: readonly string[]; readonly modelLabel?: string } | undefined, effort: string, comboRef?: string): ExecutorServiceError | undefined {
  if (known === undefined || known.levels.length === 0 || known.levels.includes(effort)) return undefined
  const model = known.modelLabel ?? '（未读到）'
  return new ExecutorServiceError({
    code: 'unsupported',
    message: `zcode 当前默认模型 ${model} 没有深度 ${effort}（可选：${known.levels.join('、')}）${comboRef === undefined ? '' : `；组合 ${comboRef}`}`,
    details: { capability: 'per_turn_effort', effort, currentModel: model, ...(comboRef === undefined ? {} : { comboRef }) },
  })
}
