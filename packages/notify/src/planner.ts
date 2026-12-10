/**
 * F020 T007：Planner——一次出现投到哪里（spec FR-002 判定表、FR-003 冷却与合并；design §5「Planner」「冷却与合并」）。
 *
 * 纯函数：输入一次出现、全部在线页面的在场状态、设置、`now` 与当前冷却组表，输出唯一一个去向与更新后的冷却组表。
 * 判定表自上而下取第一条成立的：
 *
 * ```text
 * 1 该类型被关闭                                    → disabled
 * 2 ∃p 聚焦 ∧ 活跃（180 秒内有操作）∧ 正显示该 Room   → viewing
 * 3 页内开 ∧ ∃p 聚焦                                → in_app → 最近操作的聚焦页
 * 4 桌面开 ∧ ∃p desktop = granted                   → desktop → 最近操作的已授权页（冷却合并见下）
 * 5 页内开 ∧ ∃p 可见                                → in_app → 最近操作的可见页
 * 6 其余                                            → unreachable
 * ```
 *
 * 冷却（按 Room，内存、重启清零）：窗口从头条时刻起**固定** 60 秒、不随合并续期。第 4 条成立 ∧ 在窗口内 ∧ 头条页面仍在线
 * 且仍为 granted → 合并到该组（`mergedInto = headId`、目标 = headPage）；头条页面离线或不再授权 → 结束该组，本条按第 4 条
 * 重新选页并开新组；窗口过期同样开新组。只有桌面通知开组，页内提示不动冷却表。
 *
 * 「正在查看」时写入即已读（`read-state.ts` 的 `initialReadOf`）由调用方按 `plan.delivery` 处理，本模块只给去向。
 */
import type { CooldownGroup, NotifyKind, NotifySettings, PageState, Plan } from './types.ts'

/** 「活跃」= 最近这么久内有用户操作（spec FR-002：3 分钟；含边界）。 */
export const ACTIVE_WINDOW_MS = 180_000

/** 同 Room 桌面通知的冷却窗口（spec FR-003：60 秒；从头条时刻起算，含边界）。 */
export const COOLDOWN_MS = 60_000

/** 写进 `delivery_reason` 的人话理由（TR-001 日志与收件箱悬停共用）。 */
export const PLAN_REASONS = Object.freeze({
  disabled: '该通知类型已关闭',
  viewing: '你正在看这个会话，不打扰',
  inAppFocused: '有页面聚焦，页内',
  desktop: '没有页面聚焦，桌面',
  desktopInAppOff: '页内提示已关闭，桌面',
  desktopMerged: '同一 Room 60 秒内已有桌面通知，冷却合并',
  desktopRegrouped: '冷却组头条页面已离线或不再授权，重新选页，桌面',
  inAppVisible: '桌面通知关闭或没有已授权页面，页内（可见页面）',
  noPages: '没有打开的页面',
  unreachable: '没有可达页面',
})

/** 一次出现（Planner 只关心这三项）。`id` 是通知记录的 `id`（合并组用它指向头条）。 */
export interface Occurrence {
  readonly id: string
  readonly roomId: string
  readonly kind: NotifyKind
}

export interface PlanResult {
  readonly plan: Plan
  /** 更新后的冷却组表（新对象；入参不变）。过期的组已清掉。 */
  readonly cooldown: ReadonlyMap<string, CooldownGroup>
}

/** 合并组全体 id：头条在前，其后按合并顺序（点开合并后的桌面通知时全组标已读）。 */
export function groupIdsOf(g: CooldownGroup): readonly string[] {
  return [g.headId, ...g.mergedIds]
}

const isActive = (p: PageState, now: number): boolean => now - p.lastActivityAt <= ACTIVE_WINDOW_MS
const inWindow = (g: CooldownGroup, now: number): boolean => now - g.headAt <= COOLDOWN_MS

/** 最近操作的页面：`lastActivityAt` 最大；同刻按 `pageId` 字典序取最小，结果与入参顺序无关。 */
function mostRecent(pages: readonly PageState[]): PageState | undefined {
  let best: PageState | undefined
  for (const p of pages) {
    if (best === undefined || p.lastActivityAt > best.lastActivityAt || (p.lastActivityAt === best.lastActivityAt && p.pageId < best.pageId)) best = p
  }
  return best
}

/** 去掉过期的组（内存不随 Room 数无限增长）；返回新表。 */
function pruned(cooldown: ReadonlyMap<string, CooldownGroup>, now: number): Map<string, CooldownGroup> {
  const out = new Map<string, CooldownGroup>()
  for (const [room, g] of cooldown) if (inWindow(g, now)) out.set(room, g)
  return out
}

/** 第 4 条成立后的桌面投递：在窗口内且头条页面仍可达 → 合并；否则（无组 / 过期 / 头条不可达）→ 开新组。 */
function planDesktop(
  occurrence: Occurrence,
  granted: readonly PageState[],
  now: number,
  table: Map<string, CooldownGroup>,
  freshReason: string,
): Plan {
  const group = table.get(occurrence.roomId)
  if (group !== undefined) {
    const head = granted.find(p => p.pageId === group.headPage)
    if (head !== undefined) {
      table.set(occurrence.roomId, { ...group, mergedIds: [...group.mergedIds, occurrence.id] })
      return { delivery: 'desktop', reason: PLAN_REASONS.desktopMerged, target: group.headPage, mergedInto: group.headId }
    }
  }
  const target = mostRecent(granted) as PageState
  table.set(occurrence.roomId, { headId: occurrence.id, headAt: now, headPage: target.pageId, mergedIds: [] })
  return { delivery: 'desktop', reason: group === undefined ? freshReason : PLAN_REASONS.desktopRegrouped, target: target.pageId }
}

/**
 * 判定一次出现的去向（spec FR-002 判定表 + FR-003 冷却合并）。
 *
 * @param pages 全部**在线**页面（连接断开的已从在场表删除，design DQ-003）。
 */
export function plan(
  occurrence: Occurrence,
  pages: readonly PageState[],
  settings: NotifySettings,
  now: number,
  cooldown: ReadonlyMap<string, CooldownGroup>,
): PlanResult {
  const table = pruned(cooldown, now)
  const done = (p: Plan): PlanResult => ({ plan: p, cooldown: table })

  // 1 类型关闭
  if (settings.kinds[occurrence.kind] === false) return done({ delivery: 'disabled', reason: PLAN_REASONS.disabled })

  const focused = pages.filter(p => p.focused)

  // 2 正在查看该 Room
  if (focused.some(p => isActive(p, now) && p.viewing?.roomId === occurrence.roomId)) {
    return done({ delivery: 'viewing', reason: PLAN_REASONS.viewing })
  }

  // 3 页内开 ∧ 有聚焦页面
  const focusedTarget = mostRecent(focused)
  if (settings.inApp && focusedTarget !== undefined) {
    return done({ delivery: 'in_app', reason: PLAN_REASONS.inAppFocused, target: focusedTarget.pageId })
  }

  // 4 桌面开 ∧ 有已授权页面
  const granted = pages.filter(p => p.desktop === 'granted')
  if (settings.desktop && granted.length > 0) {
    const fresh = focusedTarget !== undefined ? PLAN_REASONS.desktopInAppOff : PLAN_REASONS.desktop
    return done(planDesktop(occurrence, granted, now, table, fresh))
  }

  // 5 页内开 ∧ 有可见页面
  const visibleTarget = mostRecent(pages.filter(p => p.visible))
  if (settings.inApp && visibleTarget !== undefined) {
    return done({ delivery: 'in_app', reason: PLAN_REASONS.inAppVisible, target: visibleTarget.pageId })
  }

  // 6 其余
  return done({ delivery: 'unreachable', reason: pages.length === 0 ? PLAN_REASONS.noPages : PLAN_REASONS.unreachable })
}
