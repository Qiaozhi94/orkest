/**
 * F014（spec FR-008；design §4 / §5）——CLI 撞限额时只给钟点（Claude「resets 10:20pm (Asia/Shanghai)」、Codex「try again at
 * 5:44 PM」），这里把钟点推成真实的重置时刻（epoch ms）：该时区里**下一个**该钟点，带日期时取该日。认不出就 `undefined`，不估算。
 *
 * 纯函数、无依赖：两个执行器适配器共用（只经 contracts，不互相 import，静默失效 #5）。
 */

export interface WallClock {
  readonly hour: number
  readonly minute: number
  readonly second: number
  /** 1–12；与 `day` 同时给出时表示指定日期。 */
  readonly month?: number
  readonly day?: number
}

const CLOCK = /^\s*(\d{1,2})(?::(\d{2}))?(?::(\d{2}))?\s*([ap])\.?\s*m\.?\s*$|^\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\s*$/i

/**
 * 解析钟点文本：12 小时制（`10:20pm` / `3am` / `5:44:30 PM`）或带分钟的 24 小时制（`17:44`）。
 * @param text - 钟点原文。
 * @returns 时分秒；认不出（含越界值与没有分钟的 24 小时制）为 `undefined`。
 */
export function parseClockText(text: string): Pick<WallClock, 'hour' | 'minute' | 'second'> | undefined {
  const m = CLOCK.exec(text)
  if (m === null) return undefined
  const meridiem = m[4]?.toLowerCase()
  const hourText = meridiem === undefined ? m[5] : m[1]
  const minute = Number((meridiem === undefined ? m[6] : m[2]) ?? '0')
  const second = Number((meridiem === undefined ? m[7] : m[3]) ?? '0')
  let hour = Number(hourText)
  if (meridiem !== undefined) {
    if (hour < 1 || hour > 12) return undefined
    hour = (hour % 12) + (meridiem === 'p' ? 12 : 0)
  } else if (hour > 23) {
    return undefined
  }
  if (minute > 59 || second > 59) return undefined
  return { hour, minute, second }
}

/**
 * 该时区里下一个该钟点（恰好此刻也算「已过」，取下一次）；带 `month` / `day` 时取该日（已过则次年）。
 * @param clock - 钟点（可带日期）。
 * @param now - 当前时刻（epoch ms）。
 * @param timeZone - IANA 时区；缺省 = 本机时区。
 * @returns epoch ms；时区非法时为 `undefined`。
 */
export function nextWallClock(clock: WallClock, now: number, timeZone?: string): number | undefined {
  let fmt: Intl.DateTimeFormat
  try {
    fmt = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
  } catch {
    return undefined
  }
  const today = wallOf(fmt, now)
  const at = (y: number, mo: number, d: number): number => wallToEpoch(fmt, y, mo, d, clock.hour, clock.minute, clock.second)
  if (clock.month !== undefined && clock.day !== undefined) {
    const sameYear = at(today.year, clock.month, clock.day)
    return sameYear > now ? sameYear : at(today.year + 1, clock.month, clock.day)
  }
  const sameDay = at(today.year, today.month, today.day)
  if (sameDay > now) return sameDay
  const next = new Date(Date.UTC(today.year, today.month - 1, today.day + 1))
  return at(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate())
}

interface Wall { readonly year: number; readonly month: number; readonly day: number; readonly hour: number; readonly minute: number; readonly second: number }

function wallOf(fmt: Intl.DateTimeFormat, t: number): Wall {
  const parts = Object.fromEntries(fmt.formatToParts(new Date(t)).map(p => [p.type, p.value]))
  return { year: Number(parts.year), month: Number(parts.month), day: Number(parts.day), hour: Number(parts.hour), minute: Number(parts.minute), second: Number(parts.second) }
}

/** 当地墙钟 → epoch ms：用两次偏移修正收敛（覆盖 DST 切换日）。 */
function wallToEpoch(fmt: Intl.DateTimeFormat, y: number, mo: number, d: number, h: number, mi: number, s: number): number {
  const target = Date.UTC(y, mo - 1, d, h, mi, s)
  let guess = target
  for (let i = 0; i < 2; i += 1) {
    const w = wallOf(fmt, guess)
    const offset = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second) - guess
    guess = target - offset
  }
  return guess
}
