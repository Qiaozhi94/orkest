/**
 * F009 T016 — 拒绝的呈现（spec FR-002；design §4「拒绝的呈现」）。
 *
 * 一律原样显示服务给的 `message`，不按拒绝码分支改写、改派或隐藏。`precondition_changed` 的规则说明已由服务端
 * （`core-service/src/coordinator.ts` 的 RULE_TEXT）写进 message，界面不另设说明表——两份文案会漂移；规则码只作数据属性。
 * @module @qiaozhi/orkest-core-ui/client/views/task/rejection-copy
 */

export interface RejectionLike {
  readonly ok: false
  readonly code: string
  readonly message: string
  readonly rule?: string
}

export function rejectionText(r: RejectionLike): string {
  return r.message.trim().length > 0 ? r.message : `操作被拒绝（${r.code}）`
}

export function isRejectionLike(value: unknown): value is RejectionLike {
  return typeof value === 'object' && value !== null && (value as { ok?: unknown }).ok === false && typeof (value as { code?: unknown }).code === 'string'
}
