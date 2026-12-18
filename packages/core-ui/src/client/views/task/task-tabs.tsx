import type { TaskActionView } from '@qiaozhi/orkest-contracts/client'
import type { TaskListRow } from '@qiaozhi/orkest-core-service/types'
import { tabCountsOf } from './tab-count.ts'

const TABS = [{ tab: 'overview', label: '概览' }, { tab: 'room', label: '会话' }, { tab: 'acceptance', label: '验证' }, { tab: 'resources', label: '资源' }] as const
export type TabId = (typeof TABS)[number]['tab']

/** 直接打开插件首页的动作复用页签，带定位参数的动作保留独立入口。 */
export function TaskTabs({ tab, row, actions, onTaskAction, setTab }: {
  tab: TabId; row: TaskListRow | undefined; actions: readonly TaskActionView[]
  onTaskAction: (a: TaskActionView) => void; setTab: (tab: TabId) => void
}) {
  const counts = tabCountsOf(row)
  const primary = TABS.map(t => actions.find(a => a.viewKey === t.tab && a.focus === undefined))
  return <nav role="tablist" className="tabs">
    {TABS.map((t, i) => {
      const action = primary[i]
      const count = counts[t.tab]
      return <button key={t.tab} type="button" role="tab" aria-selected={tab === t.tab} aria-current={tab === t.tab ? 'page' : undefined}
        data-tab={t.tab} data-task-action={action?.id} title={count ? `${count} 项待处理` : action?.title}
        onClick={() => { if (action) onTaskAction(action); else setTab(t.tab) }}>
        {t.label}{count && <span data-tab-count={count} aria-label={`${count} 项待处理`} />}
      </button>
    })}
    {actions.filter(a => !primary.includes(a)).map(a =>
      <button key={a.id} type="button" data-task-action={a.id} onClick={() => { onTaskAction(a) }}>{a.title}</button>)}
  </nav>
}
