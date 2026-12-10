/**
 * 串行队列：orkestDispatch 的全部 canonical 写经它排队（design §5 并发约束）。
 *
 * S-1 / S0 判定与 S4 写入在同一个队列任务里完成，窗口内连续两次 @ 不会穿过判定；撤销与窗口到期
 * 也经它排队。运行期耗时的外部调用（交付时拉起 CLI 的 start / continue、staleness 的 sessionAlive、
 * 停止）放在队列外，否则一次慢启动会堵住所有发送。
 *
 * 例外：启动对账（`DispatchService.start`）整段在一个队列任务里跑，含等待适配器注册（`awaitAdapters`，
 * 最长 10 秒）与逐个 takeover。这样对账的写入与之后的一切写入严格排序。它不堵请求：对账跑完才
 * `markReady`，此前各公共入口在入队之前就返回 `not_ready`；事件绑定此时还没有订阅（只在交付后 attach）；
 * 唯一可能排到它后面的是打开 Room 时的按需探测（`probeRoom`），调用方不等它，只是晚一点探测。
 * 手动「重新探测」也在队列内 takeover——用户主动触发、一次一个，慢一点可以接受。
 */
export class SerialQueue {
  private tail: Promise<unknown> = Promise.resolve()

  run<T>(task: () => Promise<T>): Promise<T> {
    const next = this.tail.then(task, task)
    this.tail = next.catch(() => undefined)
    return next
  }
}
