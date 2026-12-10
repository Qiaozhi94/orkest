/**
 * 失败映射（F041 FR-009 / design §4「失败」，T016a 保守分类；真实文本校准在 T016b）。
 *
 * dsh ACP 把 LLM 失败报成 `session/prompt` 的 JSON-RPC 错误：`-32603`，`message` =「Internal error: turn failed: <provider 文本>」
 * （`packages/acp/acp/src/session.ts:503-504` + `errorChain`；run8 实测），**没有**结构化失败码（dsh 内部的 `RATE_LIMIT` 等 code
 * 不进 ACP 报文）。所以只能按文本分，且只分得出把握的：
 * - **明确的限流**（与 dsh 自己按文本归 `RATE_LIMIT` 同口径：`429` / `rate limit`，`llm-pi-ai/src/stream.ts:45`；额度 / 余额类
 *   先排除，dsh 同样先判 QUOTA）→ `rate_limited`；文本里有「retry after / try again in <时长>」或带时区的时间戳才给 `resetsAt`；
 * - 其余（认证、欠费、模型不存在、认不出的）→ `protocol`（不可重试的执行器失败），**原样**展示 provider 文本，不猜。
 */

import type { ExecutorEventDraft } from '@qiaozhi/orkest-contracts'

/** dsh ACP 给轮次失败包的外壳。 */
const TURN_FAILED = /^Internal error: turn failed: /u
/** 限流措辞（dsh `classifyPiAiError` 的 RATE_LIMIT 判据；`rate_limit_error` 是 DeepSeek / Anthropic 的错误类型名）。 */
const RATE_LIMIT = /\b429\b|rate.?limit/iu
/** 额度 / 余额 / 计费类：不是限流，是欠费（dsh 先判 QUOTA 再判 RATE_LIMIT）。 */
const QUOTA = /quota|balance|billing|insufficient|top.?up|credit|\b402\b|payment/iu
/** 「retry after 20 seconds」「try again in 1.5s」「retry in 2 minutes」。 */
const DELAY = /\b(?:retry|try again)\s+(?:after|in)\s+(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|secs?|seconds?|m|mins?|minutes?|h|hours?)\b/iu
/** 带时区的时间戳（ISO 8601，`Z` 或 ±hh:mm）。 */
const STAMP = /\b(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2}))\b/u

const UNIT_MS: Readonly<Record<string, number>> = { ms: 1, millisecond: 1, milliseconds: 1, s: 1000, sec: 1000, secs: 1000, second: 1000, seconds: 1000, m: 60_000, min: 60_000, mins: 60_000, minute: 60_000, minutes: 60_000, h: 3_600_000, hour: 3_600_000, hours: 3_600_000 }

/** 错误对象里的文本（JSON-RPC 错误对象或 Error）。 */
function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'object' && error !== null && typeof (error as { message?: unknown }).message === 'string') return (error as { message: string }).message
  return typeof error === 'string' ? error : JSON.stringify(error)
}

/**
 * 文本里的恢复时刻；解析不出返回 undefined（不猜）。
 * @param text - provider 文本。
 * @param now - 当前时刻（毫秒）。
 */
export function resetsAtOf(text: string, now: number): number | undefined {
  const delay = DELAY.exec(text)
  if (delay !== null) {
    const unit = UNIT_MS[(delay[2] ?? '').toLowerCase()]
    const amount = Number(delay[1])
    if (unit !== undefined && Number.isFinite(amount) && amount > 0) return now + Math.round(amount * unit)
  }
  const stamp = STAMP.exec(text)
  if (stamp !== null) {
    const at = Date.parse(stamp[1] ?? '')
    if (Number.isFinite(at) && at > now) return at
  }
  return undefined
}

/**
 * `session/prompt` 被拒 → 一条失败事件。
 * @param error - SDK 交来的拒绝值（JSON-RPC 错误对象或 Error）。
 * @param now - 当前时刻（毫秒）。
 */
export function promptFailureOf(error: unknown, now: number = Date.now()): ExecutorEventDraft & { readonly kind: 'error'; readonly code: string; readonly message: string; readonly resetsAt?: number } {
  const raw = messageOf(error)
  const text = raw.replace(TURN_FAILED, '')
  if (RATE_LIMIT.test(text) && !QUOTA.test(text)) {
    const resetsAt = resetsAtOf(text, now)
    return { kind: 'error', code: 'rate_limited', message: text, ...(resetsAt === undefined ? {} : { resetsAt }) }
  }
  return { kind: 'error', code: 'protocol', message: text }
}
