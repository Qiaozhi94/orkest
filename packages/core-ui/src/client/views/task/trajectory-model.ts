/**
 * F009 T023 — 轨迹副栏模型（spec FR-007 / Q-004；design §5「轨迹会话的持有」）。
 *
 * 对象是会话视图中选中的派工（缺省取最近一次已交付的）；它最近一次执行的 `executor_session_id` 即 Orkest 写入的 dsh 会话 id
 * （core-service `answer.ts` 同样以它读取会话事件）。retain 经结构类型调用上游 `ctx.sessions.retain`，source 标签 `orkestRun`
 * （上游 `SessionReferenceSourceMap` 只是类型层约束，core-ui 不为此引入 session-controller 类型包）；会话不在目录时上游同步抛错，
 * 这里转成说明文字。
 * @module @qiaozhi/orkest-core-ui/client/views/task/trajectory-model
 */
import { isDeliveryUnknown } from '@qiaozhi/orkest-core-domain'
import type { RoomView } from '@qiaozhi/orkest-core-service/types'

export const TRAJECTORY_COPY = {
  pick: '还没有执行轨迹',
  noExecution: '这次派工还没有交给执行器，没有轨迹',
  /** F037：交付结果不明——可能已执行，不得说「还没有交给执行器」。 */
  deliveryUnknown: '交付结果不明：没有执行记录，无法显示轨迹',
  noTrajectory: '轨迹视图不可用：dsh 轨迹组件未启用',
  noSessions: '会话服务未就绪，暂时无法显示轨迹',
  unknownSession: '这次执行的会话不在 dsh 会话目录中',
  noFactory: '当前 dsh 版本不支持在工作面内嵌轨迹（需要 dsh 0.1.6-alpha.2 及以上）',
  waitingSession: '这次执行的会话还没进入 dsh 会话目录，收到后自动显示',
} as const

export type TrajectoryTarget =
  | { readonly kind: 'none' }
  | { readonly kind: 'no_execution'; readonly dispatchId: string }
  | { readonly kind: 'delivery_unknown'; readonly dispatchId: string }
  | { readonly kind: 'ready'; readonly dispatchId: string; readonly sessionId: string }

const DELIVERED = new Set(['submitted', 'settled', 'failed'])

/**
 * @param executionId - F016-CODE-027：回看某次执行（命令证据按 call_id 回跳）时取那次执行的会话；不属于该派工或不存在 → 最近一次。
 */
export function trajectoryTargetOf(view: Pick<RoomView, 'dispatches' | 'executions'>, chosen: string | undefined, executionId?: string): TrajectoryTarget {
  const latestExec = (dispatchId: string) => view.executions.find(e => e.dispatch_id === dispatchId && executionId !== undefined && e.execution_id === executionId)
    ?? view.executions.filter(e => e.dispatch_id === dispatchId).sort((a, b) => b.sequence - a.sequence)[0]
  const target = chosen ?? [...view.dispatches].filter(d => DELIVERED.has(d.state) && latestExec(d.dispatch_id) !== undefined)
    .sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0))[0]?.dispatch_id
  if (target === undefined) return { kind: 'none' }
  const exec = latestExec(target)
  if (exec !== undefined) return { kind: 'ready', dispatchId: target, sessionId: exec.executor_session_id }
  const d = view.dispatches.find(x => x.dispatch_id === target)
  return d !== undefined && isDeliveryUnknown(d) ? { kind: 'delivery_unknown', dispatchId: target } : { kind: 'no_execution', dispatchId: target }
}

/**
 * F016-CODE-027：从验收视图回跳某次工具调用时，轨迹副栏写明要回看的调用标识（只在副栏正显示该派工时）。
 * 自动滚到该调用需要 dsh 向会话外开放轨迹视图的定位入口（`conversation.session` 的 `openView` 只注入给它自己的子视图），
 * v0.1 未开放——见 F016 tasks T029 已知限制。
 */
export function trajectoryCallHintOf(focus: { readonly dispatchId: string; readonly callId?: string } | undefined, target: TrajectoryTarget): string | undefined {
  if (focus?.callId === undefined || target.kind !== 'ready' || target.dispatchId !== focus.dispatchId) return undefined
  return `回看的工具调用：${focus.callId}`
}

export function trajectoryAvailable(conversationViews: readonly { readonly options: { readonly id?: string } }[]): boolean {
  return conversationViews.some(e => e.options.id === 'trajectory')
}

export interface SessionReferenceLike { release(): void }
export interface SessionsLike {
  retain(sessionId: string, options: { readonly source: string }): SessionReferenceLike
  /** 上游 `ctx.sessions.list`（ObservableSnapshot）：会话目录变化的订阅面。 */
  readonly list?: { subscribe(listener: () => void): () => void }
}

export function retainRun(sessions: SessionsLike | undefined, sessionId: string): { readonly ref: SessionReferenceLike } | { readonly error: string } {
  if (sessions === undefined) return { error: TRAJECTORY_COPY.noSessions }
  try {
    return { ref: sessions.retain(sessionId, { source: 'orkestRun' }) }
  } catch {
    return { error: TRAJECTORY_COPY.unknownSession }
  }
}

export type RetainState = { readonly ref: SessionReferenceLike } | { readonly error: string; readonly waiting?: true }

/**
 * F009-CODE-008：持有执行会话。执行一开始 RoomView 就带上了 `executor_session_id`，而 dsh 会话目录（`sessions.list`）可能
 * 稍后才收到该会话——此时上游 `retain` 同步抛 `unknown session`。失败后订阅会话目录、每次变化重试，成功即退订；
 * 宿主没有目录订阅面时退回一次性说明。`dispose` 释放引用并退订。
 */
export function createRunRetainer(sessions: SessionsLike | undefined, sessionId: string, onChange: () => void): { get(): RetainState; dispose(): void } {
  let state: RetainState = retainRun(sessions, sessionId)
  let off: (() => void) | undefined
  let disposed = false
  if ('error' in state && sessions?.list !== undefined && state.error === TRAJECTORY_COPY.unknownSession) {
    state = { ...state, waiting: true }
    off = sessions.list.subscribe(() => {
      if (disposed) return
      const next = retainRun(sessions, sessionId)
      if ('ref' in next) { state = next; off?.(); off = undefined; onChange() }
    })
  }
  return {
    get: () => state,
    dispose() { disposed = true; off?.(); off = undefined; if ('ref' in state) state.ref.release() },
  }
}

/**
 * F009-CODE-020：`orkest.run.trajectory` 条目的渲染决定。dsh 客户端 0.1.6-alpha.1 及以下没有 Component Factory
 * （`renderFactorySlot` 缺席）：给说明文字，不留空白。F033 T056 起仓库统一锁 alpha.2，生产走 Factory 分支；无 Factory 分支留给更旧的宿主。
 */
export type TrajectoryContentPlan =
  | { readonly kind: 'no_factory'; readonly text: string }
  | { readonly kind: 'factory'; readonly factory: 'conversation.content'; readonly props: Readonly<Record<string, unknown>> }

export function trajectoryContentOf(hasFactory: boolean): TrajectoryContentPlan {
  return hasFactory
    ? { kind: 'factory', factory: 'conversation.content', props: { variant: 'embedded', phase: 'active', hero: false } }
    : { kind: 'no_factory', text: TRAJECTORY_COPY.noFactory }
}
