/**
 * 可取消的流与等待（静默失效 #25；与 core-service 的 `abortable.ts` 同一做法——插件之间不 value-import，这里照抄一份）。
 *
 * Remote 流方法按 typert 约定以最后一个参数 `signal` 收到取消信号（网关在连接断开、取消订阅、宿主关停时 abort）。源迭代器
 * 可能正挂在「等下一次变化」上，单靠 for-await 结束不了——网关的 mux 关停要等每条流结束，等不到就撑满 dsh 的 5 秒强退。
 * 这里把「取到下一项」与「已取消」赛跑，取消即结束，并通知源迭代器收尾（不等它）。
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

/** 等 `promise` 落定或 `signal` 取消；先被取消返回 false。 */
export async function settledOrAborted(promise: Promise<unknown>, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return false
  let onAbort: (() => void) | undefined
  const aborted = new Promise<false>(resolve => { onAbort = () => { resolve(false) }; signal.addEventListener('abort', onAbort, { once: true }) })
  try {
    return await Promise.race([promise.then(() => !signal.aborted, () => !signal.aborted), aborted])
  } finally {
    if (onAbort !== undefined) signal.removeEventListener('abort', onAbort)
  }
}

/** 调用方信号与插件自身的关闭信号合成一个：任一取消即取消。 */
export function eitherSignal(a: AbortSignal | undefined, b: AbortSignal): AbortSignal {
  return a === undefined ? b : AbortSignal.any([a, b])
}
