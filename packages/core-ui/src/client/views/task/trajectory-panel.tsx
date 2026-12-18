/**
 * F009 T023 — 轨迹副栏（spec FR-007 / Q-004；基线 §B2，差异见 spec §6）。
 *
 * 对象是时间线上聚焦的派工，没有聚焦时取最近一次已交付的派工；retain 该派工最近一次执行的 dsh 会话，在显式 SessionProvider 内渲染
 * `orkest.run.trajectory`。副栏按当前执行展示工具记录和派工上下文。副栏内隐藏 `[data-composer-seat]`：Factory 固定渲染输入框座位（含审批接管），而 Orkest 只有
 * 唯一输入框，审批在 Room 时间线的审批卡处理；不注册全局 composer 链条目（会连带改变 dsh 原生入口）。
 * @module @qiaozhi/orkest-core-ui/client/views/task/trajectory-panel
 */
import { useEffect, useState } from 'react'
import type { ComponentType, ReactNode } from 'react'
import type { RoomView } from '@qiaozhi/orkest-core-service/types'

import type { CoreApi } from '../../data/api.ts'
import type { ExecutionLive, WorkbenchStore } from '../../data/store.ts'
import { MemberProcess } from './member-process.tsx'
import { muted, T } from '../styles.ts'
import { createRunRetainer, trajectoryAvailable, trajectoryCallHintOf, trajectoryTargetOf, TRAJECTORY_COPY } from './trajectory-model.ts'
import type { TrajectoryFocus } from './plugin-view-model.ts'
import type { RetainState, SessionReferenceLike, SessionsLike } from './trajectory-model.ts'

export interface TrajectoryHost {
  readonly sessions: SessionsLike | undefined
  readonly conversationViews: readonly { readonly options: { readonly id?: string } }[]
  readonly SessionProvider: ComponentType<{ session: SessionReferenceLike; children: ReactNode }> | undefined
  readonly renderTrajectory: (() => ReactNode) | undefined
}

/** 副栏容器内隐藏 Factory 的输入框座位（只作用于本容器，不影响 dsh 原生入口）。 */
const HIDE_COMPOSER = '[data-trajectory-panel] [data-composer-seat] { display: none !important; }'

function RetainedTrajectory({ sessionId, host }: { sessionId: string; host: TrajectoryHost }) {
  const [held, setHeld] = useState<RetainState | undefined>()
  useEffect(() => {
    // F009-CODE-008：会话还没进 dsh 目录时订阅目录变化重试，收到后自愈。
    const retainer = createRunRetainer(host.sessions, sessionId, () => { setHeld(retainer.get()) })
    setHeld(retainer.get())
    // BUG-20261005002：释放推迟到本次提交之后——卸载时 React 先跑本组件的清理、再跑子树（SessionProvider 内的订阅）的清理，
    // 立刻 release 会让子树清理时碰到已释放的引用（「Session reference … is released」）。
    return () => { setTimeout(() => { retainer.dispose() }, 0) }
  }, [sessionId, host.sessions])
  if (held === undefined) return <span style={muted}>正在打开轨迹…</span>
  if ('error' in held) return <span data-trajectory-state={held.waiting === true ? 'waiting' : 'error'} style={muted}>{held.waiting === true ? TRAJECTORY_COPY.waitingSession : held.error}</span>
  const { SessionProvider, renderTrajectory } = host
  if (SessionProvider === undefined || renderTrajectory === undefined) return <span style={muted}>{TRAJECTORY_COPY.noTrajectory}</span>
  return <SessionProvider session={held.ref}>{renderTrajectory()}</SessionProvider>
}

export function TrajectoryPanel({ view, api, store, host, focusDispatchId, focusCall, live, onSelect, onLocate }: {
  api: CoreApi; store: WorkbenchStore
  live: Readonly<Record<string, ExecutionLive>>; onSelect: (id: string) => void; onLocate: (id: string) => void
  view: RoomView; host: TrajectoryHost; focusDispatchId?: string
  /** F016-CODE-027：从验收视图回跳某次执行的某个工具调用（只在它指向的就是聚焦派工时生效）。 */
  focusCall?: TrajectoryFocus
}) {
  const focused = focusDispatchId !== undefined && view.dispatches.some(d => d.dispatch_id === focusDispatchId) ? focusDispatchId : undefined
  const call = focusCall !== undefined && focusCall.dispatchId === focused ? focusCall : undefined
  const target = trajectoryTargetOf(view, focused, call?.executionId)
  const callHint = trajectoryCallHintOf(call, target)
  return (
    <div data-trajectory-panel="" data-trajectory-dispatch={target.kind === 'none' ? undefined : target.dispatchId}>
      <style>{HIDE_COMPOSER}</style>
      {callHint !== undefined && <span data-trajectory-call={call?.callId} style={{ ...muted, color: T.label }}>{callHint}</span>}
      {target.kind === 'none' && <span data-trajectory-state="none" style={muted}>{TRAJECTORY_COPY.pick}</span>}
      {target.kind === 'no_execution' && <span data-trajectory-state="no-execution" style={muted}>{TRAJECTORY_COPY.noExecution}</span>}
      {target.kind === 'delivery_unknown' && <span data-trajectory-state="delivery-unknown" style={muted}>{TRAJECTORY_COPY.deliveryUnknown}</span>}
      {target.kind === 'ready' && (
        <>
          <MemberProcess api={api} store={store} view={view} dispatchId={target.dispatchId} executionId={call?.executionId} live={live} onSelect={onSelect} onLocate={onLocate} />
          <details data-process-trace="" key={target.sessionId} open={callHint !== undefined}>
            <summary>完整轨迹</summary>
            {/* conversation.content 按容器量视口高度：必须给它一个有确定高度的弹性容器，否则量成 0、画面空白（e2e 截图实测）。 */}
            <div data-trajectory-run={target.sessionId} style={{ borderTop: `1px solid ${T.border}`, paddingTop: 8, height: 'max(360px, 50vh)', display: 'flex', flexDirection: 'column', position: 'relative', overflow: 'hidden' }}>
              {trajectoryAvailable(host.conversationViews)
                ? <RetainedTrajectory key={target.sessionId} sessionId={target.sessionId} host={host} />
                : <span data-trajectory-state="unavailable" style={muted}>{TRAJECTORY_COPY.noTrajectory}</span>}
            </div>
          </details>
        </>
      )}
    </div>
  )
}
