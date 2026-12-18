/**
 * F020 FR-001 / FR-009 / NFR-002 —— Watcher：把 Core 强提醒的「一次出现」变成通知记录并交给投递（design §5）。
 *
 * - 出现：某个 `sourceKey` 从不在当前 Attention 到在 = 开始一次新出现（`seq` 取该键已有最大值 + 1）；持续在场（含跨重启）
 *   仍是同一次；消失即写 `closed_at`。同键同一时刻至多一条未结束记录。
 * - 先写后投：判定（Planner）在写之前，记录连同去向用 `putFirst` 一次写入，写成功才推给页面；之后去向不改。
 * - 启动：心跳间隔判基线（首次启用 / 超过 10 分钟 → 已在场且无未结束出现的记基线）；对账补停机期间消失的 `closed_at`、
 *   已投递而无确认的 `unconfirmed`；清理过期记录。然后每 60 秒刷新心跳、每小时清理一次。
 * - 启动失败（`current()` 抛错、一次写失败）只写 warn，**下一拍重跑启动**，直到成功才进入普通节拍（F020-CODE-002）：基线判据与
 *   `first_enabled_at` 在第一次尝试时定下，心跳与清理各只挂一次。
 * - 送达确认：投递后 5 秒内页面没有 `ack` → 补记 `unconfirmed`，**不改投**（宁漏不重）。
 * - 约定（T004）：`current()` 在 Core 就绪前抛错，`changes()` 就绪时先产出一次——第一拍之后才读 `current()`。
 */
import { routeLogLine } from './desktop-copy.ts'
import { resolveKind } from './kind-map.ts'
import { groupIdsOf, plan } from './planner.ts'
import { initialReadOf } from './read-state.ts'
import { notificationIdOf, occurrenceIdOf, retentionVictims } from './schema.ts'
import type { NotifyStore } from './store.ts'
import type { AttentionView, CooldownGroup, NotificationRecord, NotifySettings, PageState, Plan } from './types.ts'

/** Core `orkestAttention` 的最小面（结构类型，不 value-import Core，#5）。 */
export interface AttentionSource {
  current(): readonly AttentionView[]
  requestsByDispatch?(): ReadonlyMap<string, readonly NonNullable<AttentionView['requests']>[number][]>
  changes(signal?: AbortSignal): AsyncIterable<void>
}

export interface WatcherLog {
  info(message: string): void
  warn(message: string): void
}

export interface WatcherDeps {
  readonly store: NotifyStore
  readonly attention: AttentionSource
  /** 当前在线页面的在场状态（Remote `presence` 维护）。 */
  pages(): readonly PageState[]
  settings(): NotifySettings
  /** 推给目标页面（只在去向为 in_app / desktop 时调用）；`mergedIds` 是冷却合并组的全部 id（含本条）。 */
  deliver(record: NotificationRecord, mergedIds: readonly string[]): void
  now?(): number
  log?: WatcherLog
  /** 一次性定时器；返回取消函数。缺省 `setTimeout` 且 `unref`（不拖住宿主退出）。 */
  schedule?(fn: () => void, ms: number): () => void
}

export interface Watcher {
  /** 跑到 `signal` 取消或 Core 关闭（`changes()` 结束）为止。 */
  run(signal: AbortSignal): Promise<void>
  /** 等在途的一拍与已触发的定时任务都处理完（测试与卸载用）。 */
  idle(): Promise<void>
}

export const ACK_TIMEOUT_MS = 5000
export const HEARTBEAT_MS = 60_000
export const BASELINE_GAP_MS = 10 * 60_000
export const RETENTION_EVERY_MS = 60 * 60_000

const defaultSchedule = (fn: () => void, ms: number): (() => void) => {
  const timer = setTimeout(fn, ms)
  timer.unref?.()
  return () => clearTimeout(timer)
}

export function createWatcher(deps: WatcherDeps): Watcher {
  const now = deps.now ?? Date.now
  const schedule = deps.schedule ?? defaultSchedule
  const log = deps.log ?? { info: () => undefined, warn: () => undefined }
  const iso = (): string => new Date(now()).toISOString()
  const timers = new Set<() => void>()
  /** 一拍处理与定时任务串在同一条链上：彼此不交错，`idle()` 等它。 */
  let inflight: Promise<void> = Promise.resolve()
  const enqueue = (fn: () => void | Promise<void>): Promise<void> => {
    const next = inflight.then(fn).catch(error => log.warn(`notify: 处理失败：${String(error)}`))
    inflight = next
    return next
  }
  let cooldown: ReadonlyMap<string, CooldownGroup> = new Map()
  /** 每个键：最大序号与未结束记录的 id（启动时从记录库建，之后随写入维护）。 */
  const keys = new Map<string, { maxSeq: number; openId?: string }>()

  const later = (fn: () => void | Promise<void>, ms: number): void => {
    const cancel = schedule(() => {
      timers.delete(cancel)
      void enqueue(fn)
    }, ms)
    timers.add(cancel)
  }

  const indexRecords = (): void => {
    keys.clear()
    for (const r of deps.store.notifications()) {
      const entry = keys.get(r.source_key) ?? { maxSeq: 0 }
      entry.maxSeq = Math.max(entry.maxSeq, r.seq)
      if (r.closed_at === undefined) entry.openId = r.id
      keys.set(r.source_key, entry)
    }
  }

  const strongItems = (): AttentionView[] => {
    const reqMap = deps.attention.requestsByDispatch?.()
    return deps.attention.current()
      .filter(item => item.weak !== true)
      .map(item => {
        if (item.requests !== undefined || item.ref.kind !== 'dispatch') return item
        const reqs = reqMap?.get(item.ref.id)
        return reqs === undefined || reqs.length === 0 ? item : { ...item, requests: reqs }
      })
  }

  const close = async (present: ReadonlySet<string>): Promise<void> => {
    for (const [key, entry] of keys) {
      if (entry.openId === undefined || present.has(key)) continue
      await deps.store.update(entry.openId, { closed_at: iso() })
      entry.openId = undefined
    }
  }

  const open = async (item: AttentionView, baseline: boolean, retry = true): Promise<void> => {
    const resolved = resolveKind(item.code)
    if (!resolved.notify) return
    if (!resolved.registered) log.warn(`notify: 未登记的提醒码 ${item.code}，按「待你决定」处理`)
    const entry = keys.get(item.sourceKey) ?? { maxSeq: 0 }
    const seq = entry.maxSeq + 1
    const occurrenceId = occurrenceIdOf(item.sourceKey, seq)
    const id = notificationIdOf(occurrenceId)
    const cooldownBefore = cooldown
    let decided: Plan
    if (baseline) {
      decided = { delivery: 'baseline', reason: '启用前已在场，只记基线' }
    } else {
      const result = plan({ id, roomId: item.roomId, kind: resolved.kind }, deps.pages(), deps.settings(), now(), cooldown)
      decided = result.plan
      cooldown = result.cooldown
    }
    const at = iso()
    const record: NotificationRecord = {
      occurrence_id: occurrenceId, id, source_key: item.sourceKey, seq, code: item.code, kind: resolved.kind,
      room_id: item.roomId, ...(item.taskId === undefined ? {} : { task_id: item.taskId }), ref: item.ref, summary: item.summary,
      ...(item.taskTitle === undefined ? {} : { task_title: item.taskTitle }), ...(item.roomTitle === undefined ? {} : { room_title: item.roomTitle }),
      opened_at: at, created_at: at, delivery: decided.delivery, delivery_reason: decided.reason,
      ...(decided.target === undefined ? {} : { delivered_to: decided.target }), ...(decided.mergedInto === undefined ? {} : { merged_into: decided.mergedInto }),
      ...(item.requests === undefined || item.requests.length === 0 ? {} : { requests: item.requests }),
      ...initialReadOf(decided.delivery, at),
    }
    let written: boolean
    try {
      written = await deps.store.putFirst(record)
    } catch (error) {
      // 写入抛错：同样撤回这次判定占的冷却名额，免得同 Room 下一条合并到一条从未落盘的头条（F020-CODE-011）。
      cooldown = cooldownBefore
      throw error
    }
    if (!written) {
      // 索引与盘上不一致（同一次出现已存在）：撤回这次判定占的冷却名额、从记录库重建索引；不静默（F020-CODE-002）。
      cooldown = cooldownBefore
      indexRecords()
      log.warn(`notify: 出现 ${occurrenceId} 已在记录库里而索引不知道，已重建索引`)
      if (retry && keys.get(item.sourceKey)?.openId === undefined) await open(item, baseline, false)
      return
    }
    keys.set(item.sourceKey, { maxSeq: seq, openId: id })
    log.info(routeLogLine(record))
    if (record.delivery !== 'in_app' && record.delivery !== 'desktop') return
    const group = cooldown.get(record.room_id)
    deps.deliver(record, group !== undefined && groupIdsOf(group).includes(id) ? groupIdsOf(group) : [id])
    later(async () => {
      if (deps.store.notification(id)?.ack_at === undefined) await deps.store.update(id, { ack_result: 'unconfirmed', ack_reason: `${String(ACK_TIMEOUT_MS / 1000)} 秒内页面未确认显示` })
    }, ACK_TIMEOUT_MS)
  }

  const mergeRequests = async (openId: string, incoming: AttentionView['requests']): Promise<void> => {
    if (incoming === undefined || incoming.length === 0) return
    const existing = deps.store.notification(openId)
    if (existing === undefined) return
    const prev = existing.requests ?? []
    const seen = new Set(prev.map(r => `${r.kind}:${r.executionId}:${r.requestId}`))
    const added = incoming.filter(r => !seen.has(`${r.kind}:${r.executionId}:${r.requestId}`))
    if (added.length > 0) await deps.store.update(openId, { requests: [...prev, ...added] })
  }

  const tick = async (baseline: boolean): Promise<void> => {
    const items = strongItems()
    await close(new Set(items.map(i => i.sourceKey)))
    for (const item of items) {
      const openId = keys.get(item.sourceKey)?.openId
      if (openId !== undefined) {
        await mergeRequests(openId, item.requests).catch(error => log.warn(`notify: 合并请求身份失败：${String(error)}`))
        continue
      }
      // 逐条兜住：一条写不进（如 Core 比本插件新、带来未知提醒码而过不了 schema）只跳过它，不拖累同一拍里的其它提醒。
      await open(item, baseline).catch(error => log.warn(`notify: 提醒 ${item.sourceKey} 未能记录：${String(error)}`))
    }
  }

  const prune = async (): Promise<void> => {
    const victims = retentionVictims(deps.store.notifications(), now())
    if (victims.length > 0) await deps.store.remove(victims)
  }

  // 定时链先挂下一拍再写：一次写失败（磁盘满、权限）只丢这一拍，链不断（失败由 `later` 记 warn）。
  const heartbeat = async (firstEnabledAt: string): Promise<void> => {
    later(() => heartbeat(firstEnabledAt), HEARTBEAT_MS)
    await deps.store.putMeta({ first_enabled_at: firstEnabledAt, last_heartbeat_at: iso() })
  }

  const retention = async (): Promise<void> => {
    later(retention, RETENTION_EVERY_MS)
    await prune()
  }

  /** 启动判据在第一次尝试时定下（重跑启动不因中途写过 meta 而改判）；心跳与清理成功挂上后不再重挂。 */
  let boot: { baseline: boolean; firstEnabledAt: string } | undefined
  let heartbeatOn = false
  let retentionOn = false
  const startup = async (): Promise<void> => {
    if (boot === undefined) {
      const meta = deps.store.meta()
      boot = { baseline: meta === undefined || now() - Date.parse(meta.last_heartbeat_at) > BASELINE_GAP_MS, firstEnabledAt: meta?.first_enabled_at ?? iso() }
    }
    // 先建索引再写：对账中途失败时，索引也已与盘上一致。
    indexRecords()
    // 对账：已投递而没有确认的，补记宿主重启（它们之后不会再有 ack）。
    for (const r of deps.store.notifications()) {
      if ((r.delivery === 'in_app' || r.delivery === 'desktop') && r.ack_at === undefined && r.ack_result === undefined) {
        await deps.store.update(r.id, { ack_result: 'unconfirmed', ack_reason: '宿主重启，未确认送达' })
      }
    }
    await tick(boot.baseline)
    // 基线判定在这一拍成功后就用掉：之后若因别的步骤重跑启动，一律按普通出现处理（F020-CODE-010）。
    boot.baseline = false
    // 调用即已挂上下一拍：先置标志，启动重跑时不再挂第二条链。心跳与清理的写失败只 warn、不挡住「已启动」——
    // 定时链会在下一拍自己补（F020-CODE-010：否则持续失败时每拍都重跑启动）。
    if (!heartbeatOn) { heartbeatOn = true; await heartbeat(boot.firstEnabledAt).catch(error => log.warn(`notify: 心跳写入失败，下一拍再写：${String(error)}`)) }
    if (!retentionOn) { retentionOn = true; await retention().catch(error => log.warn(`notify: 保留清理失败，下一轮再清：${String(error)}`)) }
  }

  return {
    async run(signal) {
      let started = false
      try {
        for await (const _ of deps.attention.changes(signal)) {
          if (signal.aborted) break
          if (started) { await enqueue(() => tick(false)); continue }
          // 启动成功才置真；失败只 warn，下一拍重跑（不吞成「已启动」而此后每拍都缺索引 / 基线 / 心跳）。
          await enqueue(async () => {
            try {
              await startup()
              started = true
            } catch (error) {
              log.warn(`notify: 启动未完成，下一拍重试：${String(error)}`)
            }
          })
        }
      } finally {
        for (const cancel of timers) cancel()
        timers.clear()
        await inflight
      }
    },

    async idle() {
      for (;;) {
        const seen = inflight
        await seen
        // 让出一拍：刚推进的 `changes()` 有机会把下一拍挂上链。
        await new Promise(resolve => setImmediate(resolve))
        if (seen === inflight) return
      }
    },
  }
}
