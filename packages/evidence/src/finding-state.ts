/**
 * F016 — Finding 状态由不可变事件序列派生（spec `FR-006` / §5）。事件在受理时已按规则校验或降为 `note`（findings.ts），
 * 这里只按顺序折叠：
 *
 * ```text
 * (新建) -> draft;  draft -> sent;  draft | sent -> acknowledged (acknowledged / fixed);
 * 未关闭 -> resolved;  未关闭 -> dismissed;  resolved | dismissed -> acknowledged (reopened);
 * disputed：状态不变、进入「需要你处理」，直到之后有 acknowledged / fixed / resolved / dismissed / reopened。
 * ```
 */
import type { FindingEventRecord } from './schema.ts'

export type FindingState = 'draft' | 'sent' | 'acknowledged' | 'resolved' | 'dismissed'

export interface FoldedFinding {
  readonly state: FindingState
  /** 最近一次成员回应是 disputed 且之后没有新的处理。 */
  readonly disputed: boolean
  /** 实现方称已修复（最近一次 fixed 的 revision 引用，若有）。 */
  readonly fixed?: { readonly by: string; readonly revisionRef?: string }
}

const CLOSED: ReadonlySet<FindingState> = new Set(['resolved', 'dismissed'])

export const isClosed = (state: FindingState): boolean => CLOSED.has(state)

export function byEventOrder(a: FindingEventRecord, b: FindingEventRecord): number {
  return a.at.localeCompare(b.at) || a.id.localeCompare(b.id)
}

export function foldFinding(events: readonly FindingEventRecord[]): FoldedFinding {
  let state: FindingState = 'draft'
  let disputed = false
  let fixed: FoldedFinding['fixed']
  for (const e of [...events].sort(byEventOrder)) {
    switch (e.type) {
      case 'sent': if (state === 'draft') state = 'sent'; break
      case 'acknowledged':
      case 'fixed':
        if (!isClosed(state)) state = 'acknowledged'
        disputed = false
        if (e.type === 'fixed') fixed = { by: e.by, ...(e.revision_ref === undefined ? {} : { revisionRef: e.revision_ref }) }
        break
      case 'disputed': if (!isClosed(state)) disputed = true; break
      case 'resolved': case 'dismissed': if (!isClosed(state)) { state = e.type; disputed = false } break
      case 'reopened': if (isClosed(state)) state = 'acknowledged'; break
      case 'note': break
    }
  }
  return { state, disputed, ...(fixed === undefined ? {} : { fixed }) }
}
