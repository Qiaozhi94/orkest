/**
 * F056-CODE-012 —— 范围外待答计算的纯模型（同时支持任务内会话与直属项目的独立会话）。
 * @module @qiaozhi/orkest-core-ui/client/views/out-of-scope-model
 */
import type { ActionInboxEntry, RoomListRow, TaskListRow } from '@qiaozhi/orkest-core-service/types'

import type { TaskPendingRequest, TaskRequestTarget } from '@qiaozhi/orkest-contracts/client'
import { subjectSummaryOf } from '../approval-card-model.ts'
import { memberNameOf } from '../copy.ts'
import { matchesProjectScope } from '../navigation-state.ts'

interface InboxRequestRow extends TaskPendingRequest {
  readonly key: string
  readonly roomId: string
  readonly taskId: string | undefined
  readonly request: TaskRequestTarget
}

/** 待处理清单按请求而非派工分行。只展开账本中的可操作请求。 */
export function inboxRequestRowsOf(entries: readonly ActionInboxEntry[]): readonly InboxRequestRow[] {
  const rows = new Map<string, InboxRequestRow>()
  for (const entry of entries) {
    if (entry.ref.kind !== 'dispatch') continue
    const dispatchId = entry.ref.id
    const add = (request: TaskRequestTarget, text: string, member?: string) => {
      const key = JSON.stringify([request.kind, request.executionId, request.requestId])
      rows.set(key, {
        key, roomId: entry.roomId, taskId: entry.taskId, dispatchId, request, text,
        question: request.kind === 'input', at: entry.at, ...(member ? { member } : {}),
      })
    }
    const approvals = entry.approvals ?? []
    approvals.forEach((approval, index) => {
      const summary = subjectSummaryOf(approval.subject)
      const fallback = approvals.length > 1 ? `${entry.summary}（第 ${index + 1} 项）` : entry.summary
      add({ kind: 'approval', executionId: approval.executionId, requestId: approval.requestId },
        summary || fallback, memberNameOf(approval.combo ?? {}))
    })
    for (const input of entry.inputs ?? []) {
      if (input.answerable === false) continue
      add({ kind: 'input', executionId: input.executionId, requestId: input.requestId }, input.message || entry.summary)
    }
  }
  return [...rows.values()]
}

export interface PendingRequestItem {
  readonly key: string
  readonly kind: 'approval' | 'input'
  readonly executionId: string
  readonly requestId: string
  readonly roomId: string
  readonly taskId?: string
  readonly projectId?: string
  readonly projectTitle: string
  readonly taskTitle: string
}

/** 从 Core 收件箱投影提取按 `(kind, executionId, requestId)` 去重的范围外可操作请求。 */
export function outOfScopeRequestsOf(
  entries: readonly ActionInboxEntry[],
  tasks: readonly TaskListRow[],
  scope: string,
  rooms: readonly RoomListRow[] = [],
): readonly PendingRequestItem[] {
  if (scope === 'all') return []
  const byRoomTask = new Map<string, TaskListRow>()
  const byTask = new Map<string, TaskListRow>()
  for (const t of tasks) {
    byTask.set(t.taskId, t)
    if (t.roomId !== undefined) byRoomTask.set(t.roomId, t)
  }
  const byRoom = new Map<string, RoomListRow>()
  for (const r of rooms) byRoom.set(r.roomId, r)

  const seen = new Set<string>()
  const out: PendingRequestItem[] = []
  for (const entry of entries) {
    const taskRow = (entry.taskId === undefined ? undefined : byTask.get(entry.taskId)) ?? byRoomTask.get(entry.roomId)
    const roomRow = byRoom.get(entry.roomId)
    const projectId = taskRow?.projectId ?? roomRow?.projectId
    if (matchesProjectScope(projectId, scope)) continue
    const projectTitle = taskRow?.projectTitle ?? roomRow?.projectTitle ?? (projectId === undefined ? '未归属' : '其他项目')
    const taskTitle = taskRow?.title ?? roomRow?.title ?? (entry.taskId === undefined ? '独立会话' : '任务')
    for (const a of entry.approvals ?? []) {
      const key = `approval:${a.executionId}:${a.requestId}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push({
        key,
        kind: 'approval',
        executionId: a.executionId,
        requestId: a.requestId,
        roomId: entry.roomId,
        ...(entry.taskId === undefined ? {} : { taskId: entry.taskId }),
        ...(projectId === undefined ? {} : { projectId }),
        projectTitle,
        taskTitle,
      })
    }
    for (const inp of entry.inputs ?? []) {
      if (inp.answerable === false) continue
      const key = `input:${inp.executionId}:${inp.requestId}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push({
        key,
        kind: 'input',
        executionId: inp.executionId,
        requestId: inp.requestId,
        roomId: entry.roomId,
        ...(entry.taskId === undefined ? {} : { taskId: entry.taskId }),
        ...(projectId === undefined ? {} : { projectId }),
        projectTitle,
        taskTitle,
      })
    }
  }
  return out
}

/** 提醒按派工合并，角标则按可答请求去重；同一派工可以同时有多项审批。 */
export function pendingCountsOf(entries: readonly ActionInboxEntry[], tasks: readonly TaskListRow[]): Map<string, number> {
  const byRoom = new Map(tasks.map(t => [t.roomId, t.taskId]))
  const keys = new Map<string, Set<string>>()
  for (const entry of entries) {
    const id = entry.taskId ?? byRoom.get(entry.roomId)
    if (id === undefined) continue
    const set = keys.get(id) ?? new Set<string>()
    for (const a of entry.approvals ?? []) set.add(`approval:${a.executionId}:${a.requestId}`)
    for (const i of entry.inputs ?? []) if (i.answerable !== false) set.add(`input:${i.executionId}:${i.requestId}`)
    keys.set(id, set)
  }
  return new Map([...keys].map(([id, set]) => [id, set.size]))
}

/** 判断在当前范围与临时访问状态下，会话面应从全量还是过滤后的 Room 池查找选中会话。 */
export function resolveThreadSelectedRoom(
  rawRooms: readonly RoomListRow[],
  scopedRooms: readonly RoomListRow[],
  selectedKey: string | undefined,
  category: 'solo' | 'task',
  tempVisitRoomId: string | undefined,
): RoomListRow | undefined {
  if (selectedKey === undefined) return undefined
  const pool = tempVisitRoomId !== undefined && tempVisitRoomId === selectedKey ? rawRooms : scopedRooms
  return pool.find(r => r.roomId === selectedKey && (category === 'solo' ? r.taskId === undefined : r.taskId !== undefined))
}

/**
 * F056-CODE-026：把底层 AsyncIterable 包装为真正响应 AbortSignal 的流——
 * signal 中止时立即调用底层迭代器的 `return()` 取消订阅，杜绝切范围或卸载后残留挂起订阅。
 */
export function abortableStream<T>(source: AsyncIterable<T>, signal?: AbortSignal): AsyncIterable<T> {
  return {
    [Symbol.asyncIterator](): AsyncIterator<T> {
      const iter = source[Symbol.asyncIterator]()
      let closed = false
      const close = (): void => {
        if (closed) return
        closed = true
        void iter.return?.()
      }
      if (signal?.aborted === true) {
        close()
      } else {
        signal?.addEventListener('abort', close, { once: true })
      }
      return {
        async next(): Promise<IteratorResult<T>> {
          if (closed || signal?.aborted === true) { close(); return { value: undefined as never, done: true } }
          let abortResolve: ((r: IteratorResult<T>) => void) | undefined
          const onAbort = (): void => { close(); abortResolve?.({ value: undefined as never, done: true }) }
          const abortPromise = signal === undefined
            ? undefined
            : new Promise<IteratorResult<T>>(resolve => {
                abortResolve = resolve
                signal.addEventListener('abort', onAbort, { once: true })
              })
          try {
            const res = abortPromise === undefined ? await iter.next() : await Promise.race([iter.next(), abortPromise])
            const aborted = Boolean(signal?.aborted)
            if (res.done === true || closed || aborted) { close(); return { value: undefined as never, done: true } }
            return res
          } finally {
            signal?.removeEventListener('abort', onAbort)
          }
        },
        async return(): Promise<IteratorResult<T>> {
          signal?.removeEventListener('abort', close)
          close()
          return { value: undefined as never, done: true }
        },
      }
    },
  }
}

export type ActionInboxStreamStatus = 'live' | 'stale'

export interface ActionInboxApiLike {
  actionInbox(): Promise<readonly ActionInboxEntry[]>
  watchActionInbox(signal?: AbortSignal): AsyncIterable<readonly ActionInboxEntry[]>
}

function waitAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise(resolve => {
    const onAbort = (): void => { clearTimeout(timer); resolve() }
    const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve() }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * F056-CODE-026：带自动退避重连、陈旧提示、世代防乱序与严格取消的待答订阅控制器。
 * 流断开或异常结束后不会静默停死，而是置为 `stale` 并按指数退避重拉快照 + 重建流。
 */
export function startActionInboxWatch(
  api: ActionInboxApiLike,
  callbacks: {
    readonly onData: (entries: readonly ActionInboxEntry[]) => void
    readonly onStatus: (status: ActionInboxStreamStatus) => void
  },
  options: { readonly initialDelayMs?: number; readonly maxDelayMs?: number } = {},
): () => void {
  const initialDelayMs = options.initialDelayMs ?? 400
  const maxDelayMs = options.maxDelayMs ?? 5_000
  const rootAc = new AbortController()
  let gen = 0
  let delay = initialDelayMs

  const loop = async (): Promise<void> => {
    while (!rootAc.signal.aborted) {
      const round = ++gen
      const roundAc = new AbortController()
      const onRootAbort = (): void => { roundAc.abort() }
      rootAc.signal.addEventListener('abort', onRootAbort, { once: true })
      try {
        const snap = await api.actionInbox()
        if (rootAc.signal.aborted || round !== gen) return
        callbacks.onData(snap)
        callbacks.onStatus('live')
        delay = initialDelayMs
        const stream = abortableStream(api.watchActionInbox(roundAc.signal), roundAc.signal)
        for await (const next of stream) {
          if (rootAc.signal.aborted || round !== gen) return
          callbacks.onData(next)
          callbacks.onStatus('live')
        }
        // 流在未中止情况下意外结束 → 视为断连，进入重连
        if (!rootAc.signal.aborted && round === gen) callbacks.onStatus('stale')
      } catch {
        if (!rootAc.signal.aborted && round === gen) callbacks.onStatus('stale')
      } finally {
        roundAc.abort()
        rootAc.signal.removeEventListener('abort', onRootAbort)
      }
      if (rootAc.signal.aborted) return
      await waitAbortable(delay, rootAc.signal)
      delay = Math.min(maxDelayMs, delay * 2)
    }
  }

  void loop()
  return () => { gen += 1; rootAc.abort() }
}
