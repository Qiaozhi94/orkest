/**
 * claude 进程 stderr 的有界尾部。
 *
 * 必须持续消费：runner 的行队列不设上限，不读就一直涨。启动期退出（未登录、参数被拒、版本不兼容）时
 * stdout 往往一行都没有，stderr 是唯一的原因来源，所以只留最后若干行、单行截断，退出时附进失败原因。
 */

/** 留存的行数。 */
export const STDERR_TAIL_LINES = 20
/** 附进失败原因的行数（完整尾部另发 `raw{orkest/stderr-tail}`）。 */
export const STDERR_NOTE_LINES = 5
/** 单行上限。 */
export const STDERR_LINE_MAX = 500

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

  /** 给失败原因的后缀：没有 stderr 时为空串。 */
  note(): string {
    const tail = this.#lines.slice(-STDERR_NOTE_LINES)
    return tail.length === 0 ? '' : `（stderr 尾部：${tail.join(' | ')}）`
  }

  #push(line: string): void {
    const text = line.trim()
    if (text.length === 0) return
    this.#lines.push(text.length > STDERR_LINE_MAX ? `${text.slice(0, STDERR_LINE_MAX)}…` : text)
    if (this.#lines.length > STDERR_TAIL_LINES) this.#lines.shift()
  }
}
