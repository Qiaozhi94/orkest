/**
 * F043（`FR-001`，design §2「旧工作判定」「作用域键」）—— 无项目作用域与「旧工作」的派生判定。不存标记。
 *
 * - 作用域：有效任务（#38）；没有任务即独立会话本身。任务内的会话不单独成作用域。
 * - 旧工作：作用域**没有**草稿目录记录、却已有越过 `pending_start` 的派工（已交付或交付结果不明）——F043 之前开始的工作，
 *   恒用全局目录、不回填（#7）。仍在 `pending_start` 的派工（包括正在交付的这一次）不算：不能复用 `project-locks.ts`
 *   的 `holdsWorkspace`，它把 `pending_start` 也算进去，会让每个新作用域首次交付就被判成旧工作（F043-DOC-001）。
 */
import { isDeliveryUnknown } from './delivered.ts'
import { effectiveTaskOf, roomTaskIndexOf } from './effective-task.ts'
import type { RoomTaskLookup } from './effective-task.ts'
import type { Dispatch } from './model.ts'

export type ScratchScope =
  | { readonly kind: 'task'; readonly id: string }
  | { readonly kind: 'room'; readonly id: string }

/** 这条派工已越过 `pending_start`：已交给执行器，或可能已交给（交付结果不明）。 */
export function pastPendingStart(d: Pick<Dispatch, 'state' | 'submitted_at' | 'failure_code'>): boolean {
  return d.submitted_at !== undefined || isDeliveryUnknown(d)
}

/** 记录所在的作用域：有效任务，没有即该会话。 */
export function scratchScopeOf(x: { readonly room_id: string }, rooms: RoomTaskLookup): ScratchScope {
  const taskId = effectiveTaskOf(x, rooms)
  return taskId === undefined ? { kind: 'room', id: x.room_id } : { kind: 'task', id: taskId }
}

/** 草稿目录名（`<草稿根>/<作用域键>`）：只由作用域确定性派生（#8 同一原则）。 */
export function scratchKeyOf(scope: ScratchScope): string {
  return `${scope.kind}-${scope.id}`
}

/** 派工属于这个作用域：任务 = 有效任务相同（跨全部会话，含转成任务前的会话）；独立会话 = 同会话且没有有效任务。 */
export function inScratchScope(d: Pick<Dispatch, 'room_id'>, scope: ScratchScope, rooms: RoomTaskLookup): boolean {
  const taskId = effectiveTaskOf(d, rooms)
  return scope.kind === 'task' ? taskId === scope.id : taskId === undefined && d.room_id === scope.id
}

/** 作用域里是否已有越过 `pending_start` 的派工（与「有没有草稿记录」合起来判旧工作，见 {@link isLegacyScratchScope}）。 */
export function scopeHasDelivered(dispatches: readonly Dispatch[], scope: ScratchScope, rooms: RoomTaskLookup): boolean {
  const index = roomTaskIndexOf(rooms)
  return dispatches.some(d => pastPendingStart(d) && inScratchScope(d, scope, index))
}

/** 旧工作：作用域没有草稿目录记录，且已有越过 `pending_start` 的派工。 */
export function isLegacyScratchScope(input: { readonly scratchPath: string | undefined; readonly dispatches: readonly Dispatch[]; readonly rooms: RoomTaskLookup }, scope: ScratchScope): boolean {
  return input.scratchPath === undefined && scopeHasDelivered(input.dispatches, scope, input.rooms)
}

/** 作用域键（`task:<id>` / `room:<id>`，{@link scopeFactsOf} 的索引键）。 */
export function scratchScopeKeyOf(scope: ScratchScope): string {
  return `${scope.kind}:${scope.id}`
}

/** 一次扫描得到的作用域事实（任务列表等批量读取用，F043-CODE-007）。 */
export interface ScratchScopeFacts {
  /** 已有越过 `pending_start` 的派工的作用域。 */
  readonly delivered: ReadonlySet<string>
  /** 每个作用域最近一次以 `scratch_unavailable` 结算的派工的原因（F043-CODE-008：草稿根在仓库内 / 建不出目录只在派工时才知道）。 */
  readonly lastScratchFailure: ReadonlyMap<string, string>
}

/** 遍历一次派工算出全部作用域的事实。 */
export function scopeFactsOf(dispatches: readonly Dispatch[], rooms: RoomTaskLookup): ScratchScopeFacts {
  const index = roomTaskIndexOf(rooms)
  const delivered = new Set<string>()
  const latest = new Map<string, Dispatch>()
  for (const d of dispatches) {
    const key = scratchScopeKeyOf(scratchScopeOf(d, index))
    if (pastPendingStart(d)) delivered.add(key)
    const prev = latest.get(key)
    if (prev === undefined || prev.created_at <= d.created_at) latest.set(key, d)
  }
  const lastScratchFailure = new Map<string, string>()
  for (const [key, d] of latest) if (d.failure_code === 'scratch_unavailable') lastScratchFailure.set(key, d.failure_detail ?? '草稿目录不可用')
  return { delivered, lastScratchFailure }
}
