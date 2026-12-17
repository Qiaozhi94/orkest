/**
 * agy 额度采集（BUG-20261217002）：经 `runner.run` 在账号私有 HOME 下只读运行 `agy usage --json`，
 * 将各模型分组的 `remaining_fraction` 与 `reset_time` 换算为统一 `RateLimitWindow`。
 *
 * 纪律：所有进程一律经 `runner`（#1），不读凭据文件（#9），不触碰用户 `~/.gemini`（#53）；
 * 查询失败或旧版 CLI 不支持 `usage` 时只降级额度，绝不把在线执行器判离线。
 */
import type { RateLimitWindow } from '@qiaozhi/orkest-contracts'
import type { LocalRunner } from '@qiaozhi/orkest-runner-local'

/** `agy usage --json` 缺省超时（毫秒）。 */
export const USAGE_TIMEOUT_MS = 15_000

/** 成功读取额度时的口径说明。 */
export const AGY_RATE_LIMITS_NOTE =
  'agy usage --json：按模型分组报告 5h / weekly 窗口（remaining_fraction 换算为已用百分比，不做二次推断）'

export type AgyUsageReading =
  | { readonly kind: 'ok'; readonly windows: readonly RateLimitWindow[]; readonly observedAt: number; readonly note: string }
  | { readonly kind: 'unsupported'; readonly reason: string }
  | { readonly kind: 'failed'; readonly reason: string }

interface RawBucket {
  readonly id?: unknown
  readonly name?: unknown
  readonly window?: unknown
  readonly remaining_fraction?: unknown
  readonly reset_time?: unknown
}

interface RawGroup {
  readonly name?: unknown
  readonly buckets?: unknown
}

const UNSUPPORTED_CMD = /unknown command|flag provided|Usage of agy/iu

function groupPrefixOf(name: unknown): string {
  if (typeof name !== 'string') return ''
  const trimmed = name.trim()
  if (trimmed.length === 0) return ''
  if (/gemini/iu.test(trimmed)) return 'Gemini'
  if (/claude|gpt|3p/iu.test(trimmed)) return 'Claude/GPT'
  return trimmed
}

function bucketWindowOf(bucket: RawBucket): { readonly label: string; readonly order: number } {
  const raw = [bucket.window, bucket.id, bucket.name].filter((v): v is string => typeof v === 'string').join(' ').toLowerCase()
  if (bucket.window === '5h' || /5h|five.?hour/u.test(raw)) return { label: '5h', order: 0 }
  if (bucket.window === 'weekly' || /week|7d/u.test(raw)) return { label: 'weekly(7d)', order: 1 }
  if (bucket.window === 'daily' || /daily|24h|1d/u.test(raw)) return { label: 'daily(24h)', order: 2 }
  const fallback = typeof bucket.window === 'string' && bucket.window.length > 0
    ? bucket.window
    : (typeof bucket.id === 'string' && bucket.id.length > 0 ? bucket.id : 'window')
  return { label: fallback, order: 3 }
}

function extractJson(raw: string): unknown {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return undefined
  try { return JSON.parse(trimmed) } catch { /* 退回到逐行找 JSON 对象 */ }
  const lines = trimmed.split('\n').map(l => l.trim()).filter(l => l.startsWith('{'))
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try { return JSON.parse(lines[i]!) } catch { /* 继续 */ }
  }
  return undefined
}

/**
 * 解析 `agy usage --json` 输出为统一窗口列表（组内 5h 在前、weekly 在后；过滤 `1970-01-01` 等无效重置时间）。
 * 解析不出或没有窗口时返回 `undefined`（不虚构 `∞` 或 0%）。
 */
export function parseAgyUsage(raw: string): readonly RateLimitWindow[] | undefined {
  const parsed = extractJson(raw) as { status?: unknown; command?: { data?: { groups?: unknown } } } | undefined
  if (parsed === undefined || typeof parsed !== 'object' || parsed === null) return undefined
  if (parsed.status !== 'SUCCESS') return undefined
  const groups = parsed.command?.data?.groups
  if (!Array.isArray(groups)) return undefined
  const windows: RateLimitWindow[] = []
  for (const item of groups) {
    if (typeof item !== 'object' || item === null) continue
    const group = item as RawGroup
    if (!Array.isArray(group.buckets)) continue
    const prefix = groupPrefixOf(group.name)
    const entries = group.buckets
      .filter((b): b is RawBucket => typeof b === 'object' && b !== null)
      .map((bucket, index) => ({ bucket, index, win: bucketWindowOf(bucket) }))
      .sort((a, b) => a.win.order - b.win.order || a.index - b.index)
    for (const { bucket, win } of entries) {
      const label = prefix.length > 0 ? `${prefix} · ${win.label}` : win.label
      const remaining = bucket.remaining_fraction
      const usedPercent = typeof remaining === 'number' && Number.isFinite(remaining)
        ? Math.round(Math.min(1, Math.max(0, 1 - remaining)) * 100)
        : undefined
      const parsedReset = typeof bucket.reset_time === 'string' && bucket.reset_time.length > 0
        ? Date.parse(bucket.reset_time)
        : Number.NaN
      const resetsAt = Number.isFinite(parsedReset) && parsedReset > 0 ? parsedReset : undefined
      windows.push({
        label,
        ...(usedPercent === undefined ? {} : { usedPercent }),
        ...(resetsAt === undefined ? {} : { resetsAt }),
      })
    }
  }
  return windows.length > 0 ? windows : undefined
}

/** 在账号私有 HOME 下运行一次 `agy usage --json`；任何失败均降级为结构化结果，绝不抛。 */
export async function readAgyUsage(input: {
  readonly runner: Pick<LocalRunner, 'run'>
  readonly cliPath: string
  readonly home: string
  readonly timeoutMs?: number
  readonly now?: () => number
}): Promise<AgyUsageReading> {
  const now = input.now ?? Date.now
  try {
    const result = await input.runner.run({
      argv: [input.cliPath, 'usage', '--json'],
      cwd: input.home,
      env: { HOME: input.home },
      timeoutMs: input.timeoutMs ?? USAGE_TIMEOUT_MS,
    })
    if (result.timedOut) return { kind: 'failed', reason: 'agy usage 查询超时，额度不可读' }
    const stdout = result.lines.join('\n')
    if (result.code !== 0) {
      const detail = `${result.stderr}\n${stdout}`.trim()
      if (UNSUPPORTED_CMD.test(detail)) return { kind: 'unsupported', reason: '当前版本的 agy CLI 不支持 usage 子命令' }
      return { kind: 'failed', reason: `agy usage 退出码 ${String(result.code)}（${detail.slice(0, 160) || '无错误输出'}），额度不可读` }
    }
    const windows = parseAgyUsage(stdout)
    if (windows === undefined) return { kind: 'failed', reason: 'agy usage 输出解析失败或未返回额度窗口，额度不可读' }
    return { kind: 'ok', windows, observedAt: now(), note: AGY_RATE_LIMITS_NOTE }
  } catch (error) {
    return { kind: 'failed', reason: `agy usage 读取失败（${error instanceof Error ? error.message : String(error)}），额度不可读` }
  }
}
