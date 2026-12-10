/**
 * 行分隔读取：把 seam 的原始 `Readable` 变成「不丢行、不重排、utf8 跨 chunk」的异步行流。
 *
 * seam 交出来的 pipe 是**原始**流（P-SUBPROC 探针实测：不经 collect、不被截断），因此
 * 解码与分行是调用方的责任。两个易错点各有一条用例守着：
 * - `utf8` 多字节字符可能被切在两个 chunk 上 → 用 `StringDecoder` 而不是 `chunk.toString()`；
 * - 末行可能没有换行符 → `end` 时要把残留缓冲吐出来，否则最后一行凭空消失。
 */
import { StringDecoder } from 'node:string_decoder'

import type { ReadableLike } from './types.ts'

/** 行队列：单个消费者语义（`lines` 是一个流，重复迭代只拿到剩下的行）。 */
export class LineQueue implements AsyncIterable<string>, AsyncIterator<string> {
  #queue: string[] = []
  #waiters: { resolve: (result: IteratorResult<string>) => void; reject: (error: unknown) => void }[] = []
  #closed = false
  #hasFailure = false
  #failure: unknown

  /** 入队一行（空行也保留——行号是协议的一部分）。 */
  push(line: string): void {
    if (this.#closed) return
    const waiter = this.#waiters.shift()
    if (waiter) waiter.resolve({ done: false, value: line })
    else this.#queue.push(line)
  }

  /** 不带参数为正常结束；带原始 cause 为流错误（含 undefined），下一次 next 拒绝。 */
  close(failure?: unknown): void {
    if (this.#closed) return
    this.#closed = true
    if (arguments.length > 0) {
      this.#hasFailure = true
      this.#failure = failure
    }
    for (const waiter of this.#waiters.splice(0)) {
      if (!this.#hasFailure) waiter.resolve({ done: true, value: undefined })
      else waiter.reject(this.#failure)
    }
  }

  next(): Promise<IteratorResult<string>> {
    const line = this.#queue.shift()
    if (line !== undefined) return Promise.resolve({ done: false, value: line })
    if (this.#hasFailure) return Promise.reject(this.#failure)
    if (this.#closed) return Promise.resolve({ done: true, value: undefined })
    return new Promise((resolve, reject) => {
      this.#waiters.push({ resolve, reject })
    })
  }

  [Symbol.asyncIterator](): AsyncIterator<string> {
    return this
  }
}

/** 把一个可读流接成行队列；流不存在时不产出任何行（调用方应据 spawn 前校验避免）。 */
export function linesFrom(stream: ReadableLike | undefined): LineQueue {
  const queue = new LineQueue()
  if (!stream) {
    queue.close()
    return queue
  }

  const decoder = new StringDecoder('utf8')
  let buffer = ''

  const emit = (text: string): void => {
    buffer += text
    let index = buffer.indexOf('\n')
    while (index >= 0) {
      // 容忍 CRLF：CLI 在 Windows / WSL 下会带 \r。
      const raw = buffer.slice(0, index)
      queue.push(raw.endsWith('\r') ? raw.slice(0, -1) : raw)
      buffer = buffer.slice(index + 1)
      index = buffer.indexOf('\n')
    }
  }

  stream.on('data', (chunk: unknown) => {
    emit(typeof chunk === 'string' ? chunk : decoder.write(chunk as Buffer))
  })
  stream.on('end', () => {
    emit(decoder.end())
    if (buffer.length > 0) queue.push(buffer.endsWith('\r') ? buffer.slice(0, -1) : buffer)
    queue.close()
  })
  stream.on('close', () => {
    emit(decoder.end())
    if (buffer.length > 0) queue.push(buffer.endsWith('\r') ? buffer.slice(0, -1) : buffer)
    queue.close()
  })
  stream.on('error', (error: unknown) => {
    queue.close(error)
  })

  return queue
}
