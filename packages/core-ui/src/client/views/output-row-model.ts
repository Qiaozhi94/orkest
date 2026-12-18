/**
 * F015 T015 — Room 派工结果下方的产出行（spec FR-008 / UX-004；design §6）。
 * 按派工列出 OutputRef（标题 + kind + revision）；「打开」= 切到资源 tab 并带 focus（output）。
 * 能力不可用时行仍在（历史可读，ADR-0010 决策 4），「打开」给出「能力当前不可用」说明而不是跳转。
 * @module @qiaozhi/orkest-core-ui/client/views/output-row-model
 */
import type { OutputRef, PluginCapabilityState } from '@qiaozhi/orkest-contracts'
import type { TaskViewFocus } from '@qiaozhi/orkest-contracts/client'

export interface OutputRow {
  readonly id: string
  readonly title: string
  readonly kind: string
  readonly rev?: number
  readonly open: { readonly kind: 'focus'; readonly focus: TaskViewFocus } | { readonly kind: 'unavailable'; readonly text: string }
}

const OPENABLE = new Set<PluginCapabilityState>(['available', 'degraded'])

export function outputRowsOf(view: { readonly outputs?: readonly OutputRef[] }, dispatchId: string, state: PluginCapabilityState): readonly OutputRow[] {
  return (view.outputs ?? []).filter(o => o.dispatch_id === dispatchId).map(o => outputRowOf(o, state))
}

export function outputRowOf(o: OutputRef, state: PluginCapabilityState): OutputRow {
  const rev = /@(\d+)$/u.exec(o.target_ref)?.[1]
  return {
    id: o.id, title: o.title, kind: o.kind, ...(rev === undefined ? {} : { rev: Number(rev) }),
    open: OPENABLE.has(state) ? { kind: 'focus', focus: { kind: 'output', outputRefId: o.id } } : { kind: 'unavailable', text: '能力当前不可用' },
  }
}
