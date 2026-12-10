/**
 * F020 T009：记录库的串行写入包装（Watcher 与 Remote 共用同一份）。
 *
 * 上游 domain 表的 `put` 先写盘、写完才更新内存（dsh-storage-domain `domain.ts` 的 `put`），而 `store.update` 是「同步读 →
 * 异步写」：两次 update 同时到达同一条记录（Watcher 写 `closed_at`、页面标已读）时，后写的那次带着旧值覆盖前一次——
 * 字段静默丢失、不报错。这里把全部写入排成一条链；需要「读后判定再写」的（标已读、送达确认）经 `mutate` 在链内读最新值。
 *
 * 另守一条不变量：`ack_result = unconfirmed`（超时 / 重启补记）不覆盖页面已经写下的确认（`ack_at` 非空）。Watcher 的超时
 * 判定在链外读，确认可能恰好排在它前面落盘。
 *
 * 每次 `notifications` 变化（写入、改动、删除）之后调用 `onChange`（收件箱流据此推送）；`meta` 心跳不触发。
 */
import type { MutableFields, NotifyStore } from './store.ts'
import type { NotificationRecord } from './types.ts'

export interface SerialStore extends NotifyStore {
  /** 在写链内读最新记录、算补丁、写入；`fn` 返回的 `patch` 为空则不写。 */
  mutate<T>(id: string, fn: (current: NotificationRecord | undefined) => { readonly patch?: Partial<MutableFields>; readonly result: T }): Promise<T>
}

export function serialStore(raw: NotifyStore, onChange: () => void): SerialStore {
  let chain: Promise<unknown> = Promise.resolve()
  const run = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = chain.then(fn)
    chain = next.catch(() => undefined)
    return next
  }
  const changed = <T>(value: T): T => { onChange(); return value }

  return {
    open: () => raw.open(),
    close: () => raw.close(),
    notification: id => raw.notification(id),
    notifications: () => raw.notifications(),
    meta: () => raw.meta(),
    putMeta: meta => run(() => raw.putMeta(meta)),
    putFirst: record => run(async () => changed(await raw.putFirst(record))),
    remove: ids => run(async () => changed(await raw.remove(ids))),

    update: (id, patch) => run(async () => {
      const current = raw.notification(id)
      if (patch.ack_result === 'unconfirmed' && current?.ack_at !== undefined) return current
      return changed(await raw.update(id, patch))
    }),

    mutate: (id, fn) => run(async () => {
      const { patch, result } = fn(raw.notification(id))
      if (patch !== undefined && Object.keys(patch).length > 0) changed(await raw.update(id, patch))
      return result
    }),
  }
}
