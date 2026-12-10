/**
 * 成员进程 stderr 的尾部（F007-CODE-015）：持续消费（runner 的行队列无上限缓存，不读就一直涨），只留脱敏、截断后的
 * 最后 {@link STDERR_TAIL_LINES} 行；进程退出或握手失败时附进诊断——那是异常退出唯一的原因来源。
 */

import { createRedactor } from './redact.ts'
import type { Redactor } from './redact.ts'

/** 留存的行数。 */
export const STDERR_TAIL_LINES = 20
/** 附进错误消息的行数（其余只进 `raw{orkest/stderr-tail}`）。 */
export const STDERR_NOTE_LINES = 5
/** 启动期退出时等 stderr 读完的上限（参数不被认的原因在 stderr 最后几行，F040 FR-001）。 */
export const EARLY_EXIT_DRAIN_MS = 500
/** 单行上限：先脱敏再截断，截断处不会留下口令前缀。 */
export const STDERR_LINE_MAX = 500

export class StderrTail {
  readonly #redact: Redactor
  readonly #lines: string[] = []
  #done: Promise<void> = Promise.resolve()

  constructor(secrets: readonly string[]) {
    this.#redact = createRedactor(secrets)
  }

  get lines(): readonly string[] {
    return this.#lines
  }

  consume(stream: AsyncIterable<string>): void {
    this.#done = (async () => {
      for await (const line of stream) this.#push(line)
    })().catch(() => undefined)
  }

  /** 等 stderr 读完（进程退出后流会结束），最多等 `ms`：启动期退出的原因常在最后几行里。 */
  async drained(ms: number): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([this.#done, new Promise<void>(resolve => { timer = setTimeout(resolve, ms); timer.unref?.() })])
    clearTimeout(timer)
  }

  /** 给错误消息的后缀：没有 stderr 时为空串。 */
  note(): string {
    const tail = this.#lines.slice(-STDERR_NOTE_LINES)
    return tail.length === 0 ? '' : `（stderr 尾部：${tail.join(' | ')}）`
  }

  #push(line: string): void {
    const text = this.#redact(line).trim()
    if (text.length === 0) return
    this.#lines.push(text.length > STDERR_LINE_MAX ? `${text.slice(0, STDERR_LINE_MAX)}…` : text)
    if (this.#lines.length > STDERR_TAIL_LINES) this.#lines.shift()
  }
}
