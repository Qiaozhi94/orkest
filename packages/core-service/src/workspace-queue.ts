/**
 * F015 — 按仓库串行的快照队列（design §5「快照队列」「超时」）。
 *
 * - 入队是**同步**动作：`run` 返回前任务已排在该键的队尾——执行终态出口靠它保证「本次后快照 → 下次前快照」的先后；
 * - 截止时刻（可选）从入队开始计、**含排队等待**：到点时任务尚未开始 → 出队不再执行；已在运行 → 经 signal 终止。
 *   两种情况都立即返回 `timeout`，迟到的结果被丢弃（调用方不再看它）；队尾仍等被终止的任务真正结束，
 *   同一仓库的 git 进程不会并发。
 */
export type QueueOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: 'timeout' }
  | { readonly ok: false; readonly reason: 'error'; readonly error: unknown }

export class KeyedQueue {
  readonly #tails = new Map<string, Promise<unknown>>()
  readonly #pending = new Set<Promise<unknown>>()

  run<T>(key: string, job: (signal: AbortSignal) => Promise<T>, opts: { readonly deadlineMs?: number } = {}): Promise<QueueOutcome<T>> {
    const controller = new AbortController()
    let started = false
    let cancelled = false
    const prev = this.#tails.get(key) ?? Promise.resolve()
    const work = prev.then(async (): Promise<QueueOutcome<T>> => {
      if (cancelled) return { ok: false, reason: 'timeout' }
      started = true
      try { return { ok: true, value: await job(controller.signal) } } catch (error) { return { ok: false, reason: 'error', error } }
    })
    const tail = work.catch(() => undefined)
    this.#tails.set(key, tail)
    this.#track(tail)
    void tail.then(() => { if (this.#tails.get(key) === tail) this.#tails.delete(key) })
    if (opts.deadlineMs === undefined) return work
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<QueueOutcome<T>>(resolve => {
      timer = setTimeout(() => {
        if (started) controller.abort(new Error('snapshot deadline'))
        else cancelled = true
        resolve({ ok: false, reason: 'timeout' })
      }, opts.deadlineMs)
    })
    return Promise.race([work, deadline]).finally(() => { clearTimeout(timer) })
  }

  /** 全部已入队的任务结束（含被终止的）。 */
  async idle(): Promise<void> {
    while (this.#pending.size > 0) await Promise.allSettled(this.#pending)
  }

  #track(p: Promise<unknown>): void {
    this.#pending.add(p)
    void p.finally(() => { this.#pending.delete(p) })
  }
}
