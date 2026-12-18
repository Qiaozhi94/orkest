/**
 * F056 T017（`FR-005`, `AC-004`）—— 任务页独立的范围外待答入口（独立于 Notify 与 F058）。
 *
 * 直接消费 Core 的 `actionInbox` / `watchActionInbox`，按 `(kind, executionId, requestId)` 去重计算
 * 当前项目范围之外的可操作审批与提问总数。范围外只展示总数与目标项目，绝不泄露请求正文；
 * 点击具体条目后通过 `navigationState.pushReturn` 建立临时访问并直达目标 Room 与请求。
 * @module @qiaozhi/orkest-core-ui/client/views/out-of-scope-pending
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import type { ActionInboxEntry, RoomListRow, TaskListRow } from '@qiaozhi/orkest-core-service/types'

import type { CoreApi } from '../data/api.ts'
import { navigationState } from '../navigation-state.ts'
import { outOfScopeRequestsOf, startActionInboxWatch } from './out-of-scope-model.ts'
import type { ActionInboxStreamStatus, PendingRequestItem } from './out-of-scope-model.ts'
import { T } from './styles.ts'

export { outOfScopeRequestsOf }
export type { PendingRequestItem }

/** 任务行和范围外入口共用一条请求流。 */
export function useTaskInbox(api: CoreApi | undefined, active: boolean) {
  const [entries, setEntries] = useState<readonly ActionInboxEntry[]>([])
  const [streamStatus, setStreamStatus] = useState<ActionInboxStreamStatus>('live')
  useEffect(() => {
    if (!active || api === undefined) { setEntries([]); setStreamStatus('live'); return undefined }
    return startActionInboxWatch(api, { onData: setEntries, onStatus: setStreamStatus })
  }, [api, active])
  return { entries, streamStatus }
}

export function OutOfScopePending({ entries, streamStatus, tasks, rooms, onOpenItem }: {
  readonly entries: readonly ActionInboxEntry[]
  readonly streamStatus: ActionInboxStreamStatus
  readonly tasks: readonly TaskListRow[]
  readonly rooms?: readonly RoomListRow[]
  readonly onOpenItem: (item: PendingRequestItem) => void
}): ReactNode {
  const nav = useSyncExternalStore(navigationState.subscribe, navigationState.get)
  const [expanded, setExpanded] = useState(false)

  const items = useMemo(() => outOfScopeRequestsOf(entries, tasks, nav.scope, rooms), [entries, tasks, nav.scope, rooms])
  if (nav.scope === 'all' || (items.length === 0 && streamStatus !== 'stale')) return null

  return (
    <div style={{ padding: '4px 10px', borderBottom: `1px solid ${T.border}` }}>
      {streamStatus === 'stale' && (
        <div role="status" data-out-of-scope-stale="" style={{ fontSize: 11, color: T.warnLabel, marginBottom: items.length > 0 ? 4 : 0 }}>
          待答连接已断开，正在重连（当前展示可能不是最新）…
        </div>
      )}
      {items.length > 0 && (
        <>
          <button
            type="button"
            data-out-of-scope-pending=""
            aria-expanded={expanded}
            onClick={() => { setExpanded(e => !e) }}
            style={{
              width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6,
              padding: '6px 8px', border: `1px solid ${T.border2}`, borderRadius: 8, background: T.warnBg, color: T.warnLabel,
              font: 'inherit', fontSize: 12, cursor: 'pointer',
            }}
          >
            <span>其他项目待答</span>
            <strong data-out-of-scope-count="">{items.length}</strong>
          </button>
          {expanded && (
            <div data-out-of-scope-list="" style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 6 }}>
              {items.map(item => (
                <button
                  key={item.key}
                  type="button"
                  data-out-of-scope-item={item.requestId}
                  onClick={() => { setExpanded(false); onOpenItem(item) }}
                  style={{
                    width: '100%', textAlign: 'left', padding: '6px 8px', border: `1px solid ${T.border}`, borderRadius: 6,
                    background: T.layer1, color: T.label, font: 'inherit', fontSize: 12, cursor: 'pointer',
                    display: 'flex', justifyContent: 'space-between', gap: 6,
                  }}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.projectTitle} · {item.taskTitle}</span>
                  <span style={{ color: T.warnLabel, flexShrink: 0 }}>{item.kind === 'approval' ? '待审批' : '待提问'}</span>
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  )
}
