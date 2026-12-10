/**
 * 插件级串行队列：所有 domain 写入（主张、证据、Finding、命令核对、验收、启动对账）都经它，一次只跑一个任务。
 *
 * 存储逐记录写、无事务：「查幂等键 → 写子记录 → 推指针」必须在同一任务里连着做。任务失败不影响后续任务。
 * （与 Artifact 插件同一做法；插件之间不共享实现，#5。）
 */
export class SerialQueue {
  private tail: Promise<unknown> = Promise.resolve()
  private pending = 0

  run<T>(task: () => Promise<T>): Promise<T> {
    this.pending++
    const next = this.tail.then(task, task)
    this.tail = next.then(() => undefined, () => undefined).finally(() => { this.pending-- })
    return next
  }

  /** 已入队的任务全部落定（含失败）。 */
  async idle(): Promise<void> {
    while (this.pending > 0) await this.tail
  }
}
