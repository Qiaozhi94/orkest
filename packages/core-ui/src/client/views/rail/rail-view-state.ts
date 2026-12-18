/**
 * F038 T010（`FR-001` / `FR-004` / `UX-001`；design §2「railViewState」）—— 任务面与会话面两个左栏共用的视图状态：
 * 排序方式（更新时间 / 创建时间）与排序选择的本机记忆（按面各一份），以及「创建时间」排序的比较（缺创建时间排末尾）。
 * 纯函数，组件只读它，不各自实现；读写失败 / 坏值一律按默认（NFR-004）。
 * @module @qiaozhi/orkest-core-ui/client/views/rail/rail-view-state
 */

export type RailSort = 'updated' | 'created'
export type RailFace = 'task' | 'thread'

export interface RailViewState {
  readonly sort: RailSort
  readonly archived: boolean
}

export const DEFAULT_RAIL_VIEW: RailViewState = { sort: 'updated', archived: false }

const storageOf = (): Storage | undefined => { try { return globalThis.localStorage } catch { return undefined } }
const sortKeyOf = (face: RailFace): string => `orkest.rail.${face}.sort`

/** 本机记的排序（按面各一份；读不到或坏值按默认）。 */
export function readRailSort(face: 'task', storage?: Storage): RailSort | 'name'
export function readRailSort(face: 'thread', storage?: Storage): RailSort
export function readRailSort(face: RailFace, storage?: Storage): RailSort | 'name'
export function readRailSort(face: RailFace, storage: Storage | undefined = storageOf()): RailSort | 'name' {
  try {
    const sort = storage?.getItem(sortKeyOf(face))
    if (face === 'task' && sort === 'name') return sort
    return sort === 'created' ? 'created' : 'updated'
  } catch { return 'updated' }
}

/** 写本机排序（失败不影响功能）。 */
export function writeRailSort(face: RailFace, sort: RailSort | 'name', storage: Storage | undefined = storageOf()): void {
  try { storage?.setItem(sortKeyOf(face), sort) } catch { /* 本机记忆失败不影响功能 */ }
}

/** 排序要读的行字段：稳定 id（同值时确定性次序）、最近活动时刻、创建时刻（缺省 = 未知）。 */
export interface RailSortable {
  readonly key: string
  readonly lastActivityAt: string
  readonly createdAt?: string
}

const cmpDesc = (a: string, b: string): number => (a < b ? 1 : a > b ? -1 : 0)
const cmpKey = (a: RailSortable, b: RailSortable): number => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)

/** 排序：更新时间倒序（缺省）；创建时间倒序，缺创建时间的排末尾（AC-004）。不改原数组。 */
export function sortRailRows<T extends RailSortable>(rows: readonly T[], sort: RailSort): readonly T[] {
  if (sort === 'updated') return [...rows].sort((a, b) => cmpDesc(a.lastActivityAt, b.lastActivityAt) || cmpKey(a, b))
  return [...rows].sort((a, b) => {
    const aUnknown = a.createdAt === undefined
    const bUnknown = b.createdAt === undefined
    if (aUnknown || bUnknown) return aUnknown && bUnknown ? cmpKey(a, b) : aUnknown ? 1 : -1
    return cmpDesc(a.createdAt as string, b.createdAt as string) || cmpKey(a, b)
  })
}
