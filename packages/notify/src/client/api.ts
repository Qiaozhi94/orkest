/**
 * F020 浏览器侧门面：把挂载后的 Typert Remote 命名空间 `remote.orkestNotify`（服务键 `orkestNotifyRemote`，本包 `./remote`）收成
 * 类型化调用。unary 返回值被网关包成 `{ ok, value }`，这里解包；业务拒绝（`{ ok: false, code }`）原样返回给调用方。
 * stream 端点返回 `RemoteStreamHandle`（可迭代 + `dispose()`），最后一个参数是取消信号（静默失效 #25）。
 * 端点按对象调用（Remote 方法依赖 `this`，不取出来裸调）。只做类型导入（静默失效 #5）。
 * @module @qiaozhi/orkest-notify/client/api
 */
import type { AckResult, DeliveryPush, InboxView, MarkReadResult, PresenceReport, PresenceResult } from '../types.ts'

export type Namespace = Readonly<Record<string, unknown>>

/** 网关层失败（传输 / 编解码 / 服务端异常）或端点缺失。 */
export class RemoteCallError extends Error {
  constructor(endpoint: string, detail: unknown) {
    super(`${endpoint}：${typeof detail === 'object' && detail !== null && 'message' in detail ? String((detail as { message: unknown }).message) : String(detail)}`)
    this.name = 'RemoteCallError'
  }
}

function unwrap(endpoint: string, result: unknown): unknown {
  if (typeof result === 'object' && result !== null && 'ok' in result) {
    const r = result as { ok: boolean; value?: unknown; error?: unknown }
    if (r.ok && 'value' in r) return r.value
    if (!r.ok && 'error' in r) throw new RemoteCallError(endpoint, r.error)
  }
  return result
}

export interface NotifyApi {
  presence(report: PresenceReport): Promise<PresenceResult>
  deliveries(pageId: string, signal: AbortSignal): AsyncIterable<DeliveryPush>
  inbox(pageId: string, signal: AbortSignal): AsyncIterable<InboxView>
  markRead(ids: readonly string[], via: 'open' | 'mark'): Promise<MarkReadResult>
  markAllRead(): Promise<MarkReadResult>
  ack(id: string, result: 'shown' | 'failed', reason?: string): Promise<AckResult>
}

type Fn = (this: Namespace, ...args: unknown[]) => unknown

function endpoint(ns: Namespace, method: string): Fn {
  const fn = ns[method]
  if (typeof fn !== 'function') throw new RemoteCallError(`orkestNotify.${method}`, '接口不存在（版本不匹配？）')
  return fn as Fn
}

/** 打开一条流：取消信号到达时同时 `dispose()` 句柄（网关据此结束服务端的流）。 */
function stream<T>(ns: Namespace, method: string, input: unknown, signal: AbortSignal): AsyncIterable<T> {
  const handle = endpoint(ns, method).call(ns, input, signal) as AsyncIterable<T> & { dispose?(): void }
  signal.addEventListener('abort', () => { handle.dispose?.() }, { once: true })
  return handle
}

export function notifyApiOf(ns: Namespace): NotifyApi {
  const call = async <T>(method: string, input: unknown): Promise<T> =>
    unwrap(`orkestNotify.${method}`, await endpoint(ns, method).call(ns, input)) as T
  return {
    presence: report => call('presence', report),
    deliveries: (pageId, signal) => stream(ns, 'deliveries', { pageId }, signal),
    inbox: (pageId, signal) => stream(ns, 'inbox', { pageId }, signal),
    markRead: (ids, via) => call('markRead', { ids: [...ids], via }),
    markAllRead: () => call('markAllRead', {}),
    ack: (id, result, reason) => call('ack', { id, result, ...(reason === undefined ? {} : { reason }) }),
  }
}
