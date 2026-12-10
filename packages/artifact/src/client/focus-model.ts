/**
 * F015 T024（`IR-001`）—— `task.view` 的 `focus` 定位（插件交互稿 AV-11）。
 *
 * focus 只在打开 / 变化时生效一次，不是状态来源（design §4）：视图按 {@link focusKeyOf} 判断「这是不是一次新的定位」，
 * 定位之后用户怎么展开收起都与它无关。output → 展开对应 revision；dispatch → 该派工的变更组；目标不存在 → 顶部说明一句、
 * 按默认态打开（不报错）；目标所在分区还在读取 → 先等。
 * @module @qiaozhi/orkest-artifact/client/focus-model
 */
import type { WorkspaceChangeSet } from '@qiaozhi/orkest-contracts'
import type { TaskViewFocus } from '@qiaozhi/orkest-contracts/client'

import type { ArtifactListView } from '../types.ts'
import { COPY } from './copy.ts'
import type { Query } from './resources-model.ts'

export type FocusResolution =
  | { readonly kind: 'none' }
  | { readonly kind: 'pending' }
  | { readonly kind: 'revision'; readonly artifactId: string; readonly rev: number; readonly outputRefId: string }
  | { readonly kind: 'dispatch'; readonly dispatchId: string }
  | { readonly kind: 'missed'; readonly text: string }

export function focusKeyOf(focus: TaskViewFocus | undefined): string {
  if (focus === undefined) return ''
  if (focus.kind === 'output') return `output:${focus.outputRefId}`
  // F016 追加了 claim / finding（验收视图的定位）：资源视图不认，当作没有定位（TaskViewFocus 只追加，消费方须按 kind 收窄）。
  return focus.kind === 'dispatch' ? `dispatch:${focus.dispatchId}` : ''
}

export function resolveFocus(
  focus: TaskViewFocus | undefined, outputs: Query<ArtifactListView>, changes: Query<readonly WorkspaceChangeSet[]>,
): FocusResolution {
  if (focus === undefined || (focus.kind !== 'output' && focus.kind !== 'dispatch')) return { kind: 'none' }
  if (focus.kind === 'output') {
    if (outputs.status === 'loading') return { kind: 'pending' }
    if (outputs.status === 'ready') {
      for (const a of outputs.value.artifacts) {
        const hit = a.revisions.find(r => r.outputRefId === focus.outputRefId)
        if (hit !== undefined) return { kind: 'revision', artifactId: a.id, rev: hit.rev, outputRefId: hit.outputRefId }
      }
    }
    return { kind: 'missed', text: COPY.focusMissed('产出') }
  }
  if (changes.status === 'loading') return { kind: 'pending' }
  if (changes.status === 'ready' && changes.value.some(s => s.dispatch_id === focus.dispatchId)) return { kind: 'dispatch', dispatchId: focus.dispatchId }
  return { kind: 'missed', text: COPY.focusMissed('派工') }
}
