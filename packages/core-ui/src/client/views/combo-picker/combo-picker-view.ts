/**
 * BUG-20261020002 —— 组合菜单的可见部分（纯函数）：dsh `Menu` 带子菜单行时不滚动（侧卡会被裁，靠「保持短小」），
 * 执行器的模型一多（OpenCode 2.x 本机 53 个），排在后面的模型就落到视口外、点不到。这里决定菜单实际画哪些行：
 *
 * - 不过滤：每组最多 {@link DEFAULT_PER_GROUP} 项——CLI 默认模型、已选的、本浏览器最近选过的（按最近次序）、其余按目录次序；
 *   剩下的折成「更多（N）…」（点它把过滤限定到该执行器，不在原地展开全量）。
 * - 过滤（模型名 / 执行器名，不区分大小写的子串）或限定执行器：每组最多 {@link FILTER_PER_GROUP} 项，全菜单最多
 *   {@link FILTER_TOTAL} 个模型行；超出的写「还有 K 项，继续输入」。成员按名字同样过滤。
 *
 * 行数始终有上限，菜单不会超出视口。只算数据，不渲染。
 * @module @qiaozhi/orkest-core-ui/client/views/combo-picker/combo-picker-view
 */
import type { PickerGroup, PickerMember, PickerModel, PickerTree } from './combo-picker-model.ts'

export const DEFAULT_PER_GROUP = 3
export const FILTER_PER_GROUP = 8
export const FILTER_TOTAL = 12

export interface PickerQuery {
  /** 过滤框里的文字（已去首尾空白）。 */
  readonly text: string
  /** 「更多（N）…」限定到的执行器。 */
  readonly scope?: string
}

export interface VisibleGroup {
  readonly group: PickerGroup
  readonly models: readonly PickerModel[]
  /** 没画出来的模型数。 */
  readonly hidden: number
  /** 隐藏行怎么提示：不过滤时是「更多（N）…」（可点），过滤时是「还有 K 项，继续输入」。 */
  readonly hiddenAs: 'more' | 'narrow'
}

export interface VisibleTree {
  readonly members: readonly PickerMember[]
  readonly groups: readonly VisibleGroup[]
  /** 过滤 / 限定之下一项都没有。 */
  readonly empty: boolean
}

const norm = (s: string): string => s.toLocaleLowerCase()

/** 不过滤时一组的排序：CLI 默认 → 已选 → 最近（越近越前）→ 目录次序；稳定排序保持目录次序作最后的依据。 */
function ranked(group: PickerGroup, selected: readonly string[], recent: readonly string[]): PickerModel[] {
  const rankOf = (m: PickerModel): number => {
    if (m.cliDefault === true) return -2
    if (m.leaves.some(l => selected.includes(l.id))) return -1
    const at = recent.indexOf(m.key)
    return at < 0 ? Number.MAX_SAFE_INTEGER : at
  }
  return group.models.map((m, i) => ({ m, i, r: rankOf(m) })).sort((a, b) => a.r - b.r || a.i - b.i).map(x => x.m)
}

/**
 * @param tree - 完整的两级菜单数据。
 * @param query - 过滤文字与限定的执行器。
 * @param selected - 已选的 id（已选模型在不过滤时总排在前面）。
 * @param recent - 最近选过的模型 key（`PickerModel.key`，越近越前）。
 */
export function visibleTreeOf(tree: PickerTree, query: PickerQuery, selected: readonly string[], recent: readonly string[]): VisibleTree {
  const text = norm(query.text)
  const filtering = text !== '' || query.scope !== undefined
  if (!filtering) {
    const groups = tree.groups.map((group): VisibleGroup => {
      const models = ranked(group, selected, recent).slice(0, DEFAULT_PER_GROUP)
      return { group, models, hidden: group.models.length - models.length, hiddenAs: 'more' }
    })
    return { members: tree.members, groups, empty: false }
  }
  const members = query.scope !== undefined ? [] : tree.members.filter(m => norm(m.label).includes(text))
  let budget = FILTER_TOTAL
  const groups: VisibleGroup[] = []
  for (const group of tree.groups) {
    if (query.scope !== undefined && group.executorId !== query.scope) continue
    const executorHit = text !== '' && norm(group.heading).includes(text)
    const matches = group.models.filter(m => text === '' || executorHit || norm(m.label).includes(text))
    if (matches.length === 0) continue
    const take = Math.max(1, Math.min(FILTER_PER_GROUP, budget, matches.length))
    budget = Math.max(0, budget - take)
    groups.push({ group, models: matches.slice(0, take), hidden: matches.length - take, hiddenAs: 'narrow' })
  }
  return { members, groups, empty: members.length === 0 && groups.length === 0 }
}
