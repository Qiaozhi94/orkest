/**
 * BUG-20261007001：可取消的流。Remote 流方法按 typert 约定以最后一个参数 `signal` 收到取消信号（网关在连接断开、取消订阅、
 * 宿主关停时 abort）；源迭代器可能正挂在「等下一次变化」上，单靠 for-await 结束不了——网关的 mux 关停要等每条流结束，
 * 等不到就撑满 dsh 的 5 秒强退。这里把「取到下一项」与「已取消」赛跑，取消即结束，并通知源迭代器收尾（不等它：
 * 挂起中的 async generator 要到下一次 yield 才处理 return）。
 * @module @qiaozhi/orkest-core-service/abortable
 */

/**
 * @param source - 源流。
 * @param signal - 取消信号；不给时原样透传。
 */
export async function* abortable<T>(source: AsyncIterable<T>, signal: AbortSignal | undefined): AsyncGenerator<T> {
  if (signal === undefined) {
    yield* source
    return
  }
  const it = source[Symbol.asyncIterator]()
  let onAbort: (() => void) | undefined
  const aborted = new Promise<'aborted'>(resolve => {
    if (signal.aborted) { resolve('aborted'); return }
    onAbort = () => { resolve('aborted') }
    signal.addEventListener('abort', onAbort, { once: true })
  })
  try {
    for (;;) {
      if (signal.aborted) return
      const next = await Promise.race([it.next(), aborted])
      if (next === 'aborted' || next.done === true || signal.aborted) return
      yield next.value
    }
  } finally {
    if (onAbort !== undefined) signal.removeEventListener('abort', onAbort)
    void Promise.resolve(it.return?.()).catch(() => undefined)
  }
}
