/**
 * F009 T023 — `orkest.run.trajectory` 座位的条目：在显式 SessionProvider 内渲染公开 Factory `conversation.content`，
 * 经它的本地位置 `views` 把视图固定为 `trajectory`（Factory 没有 view 参数；先例 ui-subagent `FixedChatConversationView`）。
 * @module @qiaozhi/orkest-core-ui/client/views/task/trajectory-content
 */
import type { ReactNode } from 'react'

import { trajectoryContentOf, TRAJECTORY_COPY } from './trajectory-model.ts'

/** Factory 本地位置 `views` 的组件：只渲染轨迹视图。 */
export function FixedTrajectoryView(props: { renderSlot: (slot: string, owner: Record<string, unknown>) => ReactNode }) {
  return <>{props.renderSlot('conversation.session', { view: 'trajectory' })}</>
}

type RenderFactorySlot = (name: string, props: Record<string, unknown>, options: { slots: Record<string, unknown> }) => ReactNode

/** 宿主没有 Component Factory（dsh 客户端 0.1.6-alpha.1 及以下）：给说明文字，不留空白（静默失效清单 #3 的同类）。 */
export const NO_FACTORY_TEXT = TRAJECTORY_COPY.noFactory

export function TrajectoryContent(props: { renderFactorySlot?: RenderFactorySlot }) {
  const plan = trajectoryContentOf(props.renderFactorySlot !== undefined)
  if (plan.kind === 'no_factory' || props.renderFactorySlot === undefined) return <span data-trajectory-state="no-factory" style={{ fontSize: 12 }}>{NO_FACTORY_TEXT}</span>
  return <>{props.renderFactorySlot(plan.factory, plan.props, { slots: { views: FixedTrajectoryView } })}</>
}
