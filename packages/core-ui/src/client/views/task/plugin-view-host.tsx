/**
 * F009 T021 — `task.view` 插件视图宿主（spec FR-006；ADR-0010 决策 1 / 4；基线 §B16）。
 *
 * Core 拥有壳：加载与缺失态显示虚线边界，已加载的视图沿用任务正文布局。形态 A（缺失态）只画原因与动作，**不调用 renderSlot**（静默失效清单 #3）；
 * 形态 B 以 `renderSlot('task.view', owner, { entryKey: viewKey })` 渲染插件视图（owner = `{ taskId, focus?, navigate? }`，F015 T014 / F016-CODE-027），degraded 时右上角 ⚠。
 * @module @qiaozhi/orkest-core-ui/client/views/task/plugin-view-host
 */
import type { ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { KnownPluginCapability } from '@qiaozhi/orkest-contracts'
import type { TaskViewFocus, TaskViewNavigation, TaskViewOwnerProps } from '@qiaozhi/orkest-contracts/client'

import { stateBox, T } from '../styles.ts'
import { taskViewOwnerOf } from './plugin-view-model.ts'
import type { PluginView, PluginViewAction } from './plugin-view-model.ts'

export type RenderTaskView = (viewKey: string, owner: TaskViewOwnerProps) => ReactNode

const frame = { position: 'relative', margin: 12, padding: 16, border: `1px dashed ${T.border2}`, borderRadius: 8, minHeight: 120 } as const

export function PluginViewHost({ cap, view, taskId, focus, render, onAction, navigate, pendingRequests }: {
  pendingRequests?: TaskViewOwnerProps['pendingRequests']
  cap: KnownPluginCapability; view: PluginView; taskId: string; focus?: TaskViewFocus | undefined; render: RenderTaskView | undefined; onAction: (a: PluginViewAction) => void
  /** F016-CODE-027：插件视图请 Core 导航（回跳会话原文 / 打开别的插件视图）。 */
  navigate?: ((to: TaskViewNavigation) => void) | undefined
}) {
  if (view.form === 'loading' || view.form === 'service_unavailable') {
    return <div data-plugin-view={cap.viewKey} data-plugin-state={view.form} style={frame}><div style={stateBox}><span>{view.text}</span></div></div>
  }
  if (view.form === 'A') {
    return (
      <div data-plugin-view={cap.viewKey} data-plugin-state={view.state} data-plugin-reason={view.reason} style={frame}>
        <div style={stateBox}>
          <span data-plugin-reason-text="">{view.text}</span>
          <Button size="sm" variant="outline" data-plugin-action={view.action.kind} onClick={() => { onAction(view.action) }}>{view.action.label}</Button>
        </div>
      </div>
    )
  }
  return (
    <div data-plugin-view={cap.viewKey} data-plugin-state={view.badge === undefined ? 'available' : 'degraded'} data-detail-body="" style={{ position: 'relative' }}>
      {view.badge !== undefined && <span data-plugin-badge="" title={view.badge} style={{ position: 'absolute', top: 6, right: 8, color: T.warnLabel }}>⚠</span>}
      <div>{render?.(cap.viewKey, {
        ...taskViewOwnerOf(taskId, focus, navigate),
        ...(cap.viewKey === 'acceptance' && pendingRequests?.length ? { pendingRequests } : {}),
      }) ?? null}</div>
    </div>
  )
}
