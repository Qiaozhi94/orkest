/**
 * 任务 / Room 记录的读-改-写串行链（F009-CODE-002 的串行，F018 起跨服务共用；F011 加 Room 链）。
 *
 * 置顶 / 收藏、改名（TaskService）与审批档、红线（ApprovalPolicyService）、改目标与生命周期的 `commit_task` 都整条重写同一条
 * `tasks` 记录：读与 `put` 之间要 await 落盘，各走各的链会互相覆盖。Room 同理（F011 design §2，DOC-019）：重命名、生命周期的
 * `commit_rooms` / `commit_room`、转成任务的 `link_room` 与协调载体的设置 / 清除都经 `serializeRoomWrite`。
 * 链按**存储实例**登记（WeakMap），同一个 CoreStore 上的所有写方自动共用，不靠调用方传同一个 Map。
 */
import { nextTaskKey } from '@qiaozhi/orkest-core-domain'
import type { Task } from '@qiaozhi/orkest-core-domain'
import type { CoreStore } from '@qiaozhi/orkest-core-storage'

import { DEFAULT_KEY_PREFIX } from './config.ts'

const chainsByStore = new WeakMap<object, Map<string, Promise<unknown>>>()

function serialize<T>(store: object, key: string, write: () => Promise<T>): Promise<T> {
  let chains = chainsByStore.get(store)
  if (chains === undefined) { chains = new Map(); chainsByStore.set(store, chains) }
  const prev = chains.get(key) ?? Promise.resolve()
  const next = prev.catch(() => undefined).then(write)
  chains.set(key, next)
  const own = chains
  void next.catch(() => undefined).finally(() => { if (own.get(key) === next) own.delete(key) })
  return next
}

export function serializeTaskWrite<T>(store: object, taskId: string, write: () => Promise<T>): Promise<T> {
  return serialize(store, `task:${taskId}`, write)
}

/** F011：一切已有 Room 记录的读改写都在这条链里现读现写、只改本动作字段（Room 的创建是 putIfAbsent，不在链内）。 */
export function serializeRoomWrite<T>(store: object, roomId: string, write: () => Promise<T>): Promise<T> {
  return serialize(store, `room:${roomId}`, write)
}

/**
 * F013（DR-001，F013-DOC-006）：全局编号链。任务链按任务 id 分链，不同新建请求各在各的链上，保证不了序号唯一；
 * 取号与任务记录写入都在这一条链里同一步完成。取锁顺序固定为「任务链 → 编号链」，编号链内不再取任何链。
 */
export function serializeTaskKey<T>(store: object, write: () => Promise<T>): Promise<T> {
  return serialize(store, 'task-key', write)
}

/**
 * 新建任务记录并编号（`createOnce` 与转成任务共用，调用方已在该任务的任务链内）。
 * 编号链内：记录已存在（幂等命中）→ 原样返回、不取号；否则现读前缀、算编号、写记录。
 * @param keyPrefix - 现读的编号前缀（`Config.tasks.keyPrefix`）；缺省 `ATL`。
 */
export function putNewTask(store: CoreStore, record: Omit<Task, 'key'>, keyPrefix: (() => string) | undefined, beforeCreate?: () => void): Promise<Task> {
  return serializeTaskKey(store, async () => {
    const found = store.get('tasks', record.task_id)
    if (found !== undefined) return found
    beforeCreate?.()
    const task: Task = { ...record, key: nextTaskKey(keyPrefix?.() ?? DEFAULT_KEY_PREFIX, store.list('tasks')) }
    await store.put('tasks', task)
    return task
  })
}
