/**
 * zcode 进程 stderr 的有界尾部（BUG-20261010003）。
 *
 * 必须持续消费：runner 的行队列不设上限，不读就一直涨。启动即退出（如 TMPDIR 过长、socket 路径超 108 字节 →
 * `listen EINVAL`）时 stdout 一行都没有，stderr 是 Orkest 唯一能看到的原因来源，所以只留最后若干行、单行截断，
 * 退出时附进失败原因。与 claude 适配器的同名模块同口径（插件之间不 value-import，#5）。
 */

/** 留存的行数。 */
export const STDERR_TAIL_LINES = 20
/** 附进失败原因的行数。 */
export const STDERR_NOTE_LINES = 5
/** 单行上限。 */
export const STDERR_LINE_MAX = 500
/** 进程退出后等 stderr 读完的上限（退出事件可能早于管道读尽）。 */
export const STDERR_SETTLE_MS = 200

/** 启动请求因进程退出而失败时，等退出结算（含读完 stderr）的上限；超时则按原失败照常结算。 */
export const EXIT_SETTLE_WAIT_MS = STDERR_SETTLE_MS * 5

/** 等 `promise` 落定，最多 `ms`：按时落定为 true，超时为 false；永不拒绝。 */
export async function settledWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const settled = await Promise.race([promise.then(() => true, () => true), new Promise<boolean>(resolve => { timer = setTimeout(() => { resolve(false) }, ms); timer.unref?.() })])
  clearTimeout(timer)
  return settled
}

/** zcode 在 TMPDIR 下建 Unix socket 失败的特征（路径超过 `sun_path` 的 108 字节）。 */
const SOCKET_PATH_FAILURE = /listen (?:EINVAL|ENAMETOOLONG)\b.*\.sock\b/u

export class StderrTail {
  readonly #lines: string[] = []

  get lines(): readonly string[] {
    return this.#lines
  }

  /** 消费到流结束；返回的 Promise 永不拒绝（stderr 断了不影响判定）。 */
  consume(stream: AsyncIterable<string>): Promise<void> {
    return (async () => {
      for await (const line of stream) this.#push(line)
    })().catch(() => undefined)
  }

  /** 给失败原因的后缀：没有 stderr 时为空串；socket 路径过长时追加缩短 TMPDIR 的提示。 */
  note(): string {
    const tail = this.#lines.slice(-STDERR_NOTE_LINES)
    if (tail.length === 0) return ''
    const hint = tail.some(line => SOCKET_PATH_FAILURE.test(line))
      ? '；zcode 在 TMPDIR 下建 Unix socket，路径超过 108 字节的上限——请缩短 TMPDIR 后重试'
      : ''
    return `；stderr 尾部：${tail.join(' | ')}${hint}`
  }

  #push(line: string): void {
    const text = line.trim()
    if (text.length === 0) return
    this.#lines.push(text.length > STDERR_LINE_MAX ? `${text.slice(0, STDERR_LINE_MAX)}…` : text)
    if (this.#lines.length > STDERR_TAIL_LINES) this.#lines.shift()
  }
}
