/**
 * F043 T011（`FR-006`、`IR-001`、`UX-001`）—— 任务头 / 独立会话头的工作目录行：四态文案。项目任务没有这一行（视图缺省）。
 * @module @qiaozhi/orkest-core-ui/client/views/workspace-line-model
 */
import type { WorkspaceView } from '@qiaozhi/orkest-core-service/types'

export const WORKSPACE_LINE_COPY = {
  scratch: '工作目录 · 草稿',
  pending: '工作目录 · 草稿（首次派工时创建）',
  unavailable: '工作目录 · 草稿不可用',
  global: '工作目录 · 全局',
  globalHint: 'F043 之前开始的工作沿用全局目录',
  unavailableHint: '到 dsh 插件面板里 Orkest Core 服务的配置改「scratchRoot」',
  copy: '复制路径',
} as const

export interface WorkspaceLineModel {
  readonly kind: WorkspaceView['kind']
  readonly label: string
  /** 可复制的路径（待创建与不可用不给：路径还不存在 / 不可用）。 */
  readonly path?: string
  /** 不可用的原因。 */
  readonly reason?: string
  readonly title?: string
}

export function workspaceLineOf(view: WorkspaceView | undefined): WorkspaceLineModel | undefined {
  if (view === undefined) return undefined
  switch (view.kind) {
    case 'scratch': return { kind: view.kind, label: WORKSPACE_LINE_COPY.scratch, ...(view.path === undefined ? {} : { path: view.path }) }
    case 'scratch_pending': return { kind: view.kind, label: WORKSPACE_LINE_COPY.pending, ...(view.path === undefined ? {} : { title: view.path }) }
    case 'scratch_unavailable': return { kind: view.kind, label: WORKSPACE_LINE_COPY.unavailable, ...(view.reason === undefined ? {} : { reason: view.reason }), title: WORKSPACE_LINE_COPY.unavailableHint }
    case 'global': return { kind: view.kind, label: WORKSPACE_LINE_COPY.global, ...(view.path === undefined ? {} : { path: view.path }), title: WORKSPACE_LINE_COPY.globalHint }
  }
}
