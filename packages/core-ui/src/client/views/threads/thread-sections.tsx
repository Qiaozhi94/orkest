/** v2.0 分节显示独立会话、任务会话和可见的原生会话。置顶跨类汇总，点击分节标题仍能切换各自记住的会话。 */
import type { ReactNode } from 'react'
import { sortRailRows, type RailSort } from '../rail/rail-view-state.ts'
import { THREAD_RAIL_CATEGORIES, type ThreadRailCategory, type ThreadRailModel, type ThreadRailRow } from '../rail/thread-rail-model.ts'

export function threadSections(
  models: Record<ThreadRailCategory, ThreadRailModel>,
  category: ThreadRailCategory,
  sort: RailSort,
  counts: Record<ThreadRailCategory, number | undefined>,
  renderRow: (row: ThreadRailRow) => ReactNode,
  switchCategory: (id: ThreadRailCategory) => void,
) {
  const pinned = THREAD_RAIL_CATEGORIES.flatMap(c => models[c.id].sections.filter(s => s.key === 'pinned').flatMap(s => s.rows))
  const native = models.solo.sections.filter(s => s.key !== 'pinned').flatMap(s => s.rows.filter(row => row.kind === 'native'))
  return [
    ...(pinned.length ? [{ key: 'pinned', title: '置顶', rows: sortRailRows(pinned, sort).map(renderRow) }] : []),
    ...THREAD_RAIL_CATEGORIES.map(({ id, label }) => {
      const groups = models[id].sections.filter(s => s.key !== 'pinned')
      const hint = counts[id] === undefined ? undefined : `${label}会话 · ${String(counts[id])}`
      return {
        key: id === 'solo' ? 'sessions' : 'tasks',
        title: <button type="button" aria-pressed={category === id} data-threads-tab={id} title={hint} aria-label={hint}
          onClick={() => { switchCategory(id) }}>{label}会话</button>,
        rows: sortRailRows(groups.flatMap(s => s.rows.filter(row => row.kind !== 'native')), sort).map(renderRow),
        empty: counts[id] === 0 ? groups[0]?.empty : undefined,
      }
    }),
    ...(native.length ? [{ key: 'native', title: 'dsh 原生', rows: native.map(renderRow) }] : []),
  ]
}
