/**
 * 按值脱敏（F007 FR-010 / DR-002）：成员的 bash 子进程继承口令（门前探针 P10），工具输出、模型文本、原始报文里
 * 都可能出现原文；任何事件（含 `raw`）发出前、任何诊断与日志写出前，把档案给出的值逐一替换为 `***`。
 *
 * 两处跨帧的缺口（F007-CODE-001）：
 * - 流式文本 / 思考按块到达，口令可能被切进相邻两块——用 {@link StreamRedactor} 保留「可能是口令前缀」的尾巴，
 *   与下一块拼接后再脱敏；
 * - 运行中的累积输出帧可能截在口令中间——字符串结尾是口令的长前缀（≥ {@link MIN_TAIL_PREFIX}）时同样打码。
 */

/** 替换标记。 */
export const REDACTED = '***'

/** 结尾命中口令前缀时打码的最短长度（更短的前缀不足以泄露口令，且会误伤正常文本）。 */
export const MIN_TAIL_PREFIX = 6

/** 一个脱敏器：对任意 JSON 形状深拷贝并替换字符串里出现的敏感值。 */
export type Redactor = <T>(value: T) => T

function normalize(secrets: readonly string[]): string[] {
  return [...new Set(secrets.filter(s => s.length >= 8))].sort((a, b) => b.length - a.length)
}

function scrubFull(values: readonly string[], text: string): string {
  return values.reduce((acc, secret) => acc.split(secret).join(REDACTED), text)
}

/** 结尾是某个口令的前缀（至少 `min` 个字符）→ 返回该前缀长度，否则 0。 */
function tailPrefixLength(values: readonly string[], text: string, min: number): number {
  let best = 0
  for (const secret of values) {
    for (let k = Math.min(secret.length - 1, text.length); k >= Math.max(min, best + 1); k -= 1) {
      if (text.endsWith(secret.slice(0, k))) { best = k; break }
    }
  }
  return best
}

/**
 * 造脱敏器；空值与过短的值（< 8 字符）不参与替换——替换它们只会把正常文本打碎，且它们不是口令。
 * @param secrets - 需要脱敏的原文。
 */
export function createRedactor(secrets: readonly string[]): Redactor {
  const values = normalize(secrets)
  if (values.length === 0) return value => value
  const scrub = (text: string): string => {
    const full = scrubFull(values, text)
    const tail = tailPrefixLength(values, full, MIN_TAIL_PREFIX)
    return tail === 0 ? full : `${full.slice(0, full.length - tail)}${REDACTED}`
  }
  const walk = (value: unknown, seen: WeakSet<object>): unknown => {
    if (typeof value === 'string') return scrub(value)
    if (typeof value !== 'object' || value === null) return value
    if (seen.has(value)) return value
    seen.add(value)
    if (Array.isArray(value)) return value.map(item => walk(item, seen))
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) out[scrub(key)] = walk(item, seen)
    return out
  }
  return <T>(value: T): T => walk(value, new WeakSet()) as T
}

/** 顺序边界拆开的口令：边界前已交出（原文或打码）的前缀之后，等待匹配的剩余后缀（F007-CODE-021）。 */
interface Continuation {
  /** 仍可能接上的后缀（每个口令一个），全部以 `taken` 开头。 */
  readonly suffixes: readonly string[]
  /** 本段已收下、尚未定论的续接文本。 */
  readonly taken: string
  /** 边界前的前缀已打码：续接上时不再重复标记。 */
  readonly masked: boolean
  /** 边界前已交出的口令字符数（不含 `taken`）。 */
  readonly seen: number
}

/**
 * 流式脱敏：一个流（如某会话的文本增量）一个实例。`push` 返回此刻可以安全下发的部分，把「可能是口令开头」的尾巴留到
 * 下一块；`flush` 在顺序边界（工具、终态等）交出留存——已见口令字符达到 {@link MIN_TAIL_PREFIX} 个时打码。
 *
 * 边界插在口令中间时（F007-CODE-021），`flush` 记下该口令的剩余后缀：下一块若以它开头，后缀一并遮掉（边界前已打码则
 * 直接丢弃，否则替换为 `***`）；只接上一部分时先收着，走偏即原样交还。最多泄露边界前不足 {@link MIN_TAIL_PREFIX}
 * 个字符的前缀——与单块结尾的前缀策略一致。
 */
export class StreamRedactor {
  readonly #values: string[]
  #held = ''
  #cont: Continuation | undefined

  constructor(secrets: readonly string[]) {
    this.#values = normalize(secrets)
  }

  push(delta: string): string {
    if (this.#values.length === 0) return delta
    const cont = this.#cont
    if (cont === undefined) return this.#scan(delta)
    this.#cont = undefined
    const text = cont.taken + delta
    const whole = cont.suffixes.find(suffix => text.startsWith(suffix))
    if (whole !== undefined) return (cont.masked ? '' : REDACTED) + this.#scan(text.slice(whole.length))
    const live = cont.suffixes.filter(suffix => suffix.startsWith(text))
    if (live.length > 0) {
      this.#cont = { ...cont, suffixes: live, taken: text }
      return ''
    }
    return this.#scan(text)
  }

  flush(): string {
    const cont = this.#cont
    if (cont !== undefined) {
      if (cont.taken.length === 0) return ''
      const seen = cont.seen + cont.taken.length
      const mask = !cont.masked && seen >= MIN_TAIL_PREFIX
      const out = cont.masked ? '' : mask ? REDACTED : cont.taken
      const suffixes = cont.suffixes.map(suffix => suffix.slice(cont.taken.length)).filter(suffix => suffix.length > 0)
      this.#cont = suffixes.length === 0 ? undefined : { suffixes, taken: '', masked: cont.masked || mask, seen }
      return out
    }
    const held = this.#held
    this.#held = ''
    if (held.length === 0) return ''
    const masked = held.length >= MIN_TAIL_PREFIX
    const suffixes = this.#values.filter(secret => secret.startsWith(held)).map(secret => secret.slice(held.length))
    if (suffixes.length > 0) this.#cont = { suffixes, taken: '', masked, seen: held.length }
    return masked ? REDACTED : held
  }

  #scan(delta: string): string {
    const full = scrubFull(this.#values, this.#held + delta)
    const keep = tailPrefixLength(this.#values, full, 1)
    this.#held = full.slice(full.length - keep)
    return full.slice(0, full.length - keep)
  }
}
