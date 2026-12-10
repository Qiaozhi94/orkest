/**
 * 进程 stdio ⇄ SDK 报文流（design §2「把调用方给的进程句柄的 stdio 接到 SDK」）。
 *
 * 为什么不直接用 SDK 的 `ndJsonStream`：runner 的进程句柄给的是**按行**的 `lines` 与 `write(string)`，
 * 不是字节流；而且 SDK 对 `session/update` 做 zod 校验，**未知种类的更新会被丢弃**（开工当日实测：
 * 伪造的 `sessionUpdate: weird_update` 只打一段校验错误就没了）——这违背「映射不丢信息、未知走 raw」。
 * 因此这里自行逐行解析：**全部通知**在进入 SDK 之前截获交给调用方（不经校验），请求 / 应答照常交给 SDK
 * 做配对与反向请求分派。
 */

import type { AnyMessage, Stream } from '@agentclientprotocol/sdk'

import type { AcpProcessLike } from './types.ts'

/** 截获的一条通知（agent → client，无 id）。 */
export interface AcpNotification {
  readonly method: string
  readonly params: unknown
}

/** 管道的观测出口。 */
export interface WireObserver {
  /** 全部通知（`session/update`、`agent/error`、扩展通知…）。 */
  notification(message: AcpNotification): void
  /** 解析不了的行（落 raw，不当协议错误）。 */
  unparsed(line: string): void
  /** stdout 结束（进程退出或关闭了输出）。 */
  closed(): void
}

/**
 * 造一条 SDK 可用的报文流。
 * @param proc - 进程句柄（runner 提供）。
 * @param observer - 通知与异常行的出口。
 */
export function processWire(proc: AcpProcessLike, observer: WireObserver): Stream {
  const iterator = proc.lines[Symbol.asyncIterator]()
  const readable = new ReadableStream<AnyMessage>({
    async pull(controller) {
      for (;;) {
        let item: IteratorResult<string>
        try {
          item = await iterator.next()
        } catch {
          item = { done: true, value: undefined }
        }
        if (item.done === true) {
          observer.closed()
          controller.close()
          return
        }
        const text = item.value.trim()
        if (text.length === 0) continue
        let message: AnyMessage
        try {
          message = JSON.parse(text) as AnyMessage
        } catch {
          observer.unparsed(text)
          continue
        }
        const shaped = message as { id?: unknown; method?: unknown; params?: unknown }
        if (typeof shaped.method === 'string' && shaped.id === undefined) {
          observer.notification({ method: shaped.method, params: shaped.params })
          continue
        }
        controller.enqueue(message)
        return
      }
    },
  })
  const writable = new WritableStream<AnyMessage>({
    write(message) {
      // 进程已退出时写失败：丢弃即可，等待中的请求由会话在退出时统一结算。
      if (proc.exited) return
      try {
        proc.write(`${JSON.stringify(message)}\n`)
      } catch {
        /* 进程刚退出 */
      }
    },
  })
  return { readable, writable }
}
