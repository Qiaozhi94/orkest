/**
 * 工具事件的终态文案（F007 US-001 场景 3 / FR-006）：停止后未到终态的工具由适配器以 `status: 'cancelled'` 结算，
 * 时间线的执行详情里标「已取消」，而不是照抄 CLI 事后报的 completed。只认 `tool_result.status`，缺省不标。
 * @module @qiaozhi/orkest-core-ui/client/tool-status
 */
import { isToolInputUnavailable } from '@qiaozhi/orkest-contracts'
import type { ExecutionStreamItem } from '@qiaozhi/orkest-core-service/types'

const STATUS_COPY: Readonly<Record<string, string>> = { cancelled: '已取消', failed: '失败' }

/** 某次工具调用的终态标注；没有结果或执行器没给状态 → undefined。 */
export function toolStatusOf(items: readonly ExecutionStreamItem[], callId: string | undefined): { readonly status: string; readonly copy: string } | undefined {
  if (callId === undefined) return undefined
  const result = [...items].reverse().find(i => i.kind === 'tool_result' && i.callId === callId && i.status !== undefined)
  const status = result?.status
  if (status === undefined) return undefined
  const copy = STATUS_COPY[status]
  return copy === undefined ? undefined : { status, copy }
}

/**
 * 工具入参的显示文本（F008 FR-004）：执行器取不到入参时给的标注按契约谓词认出，显示「入参未提供」，不显示原始 JSON、
 * 也不显示空对象；其余原样。
 */
export function toolInputTextOf(detailJson: string | undefined): string {
  if (detailJson === undefined) return ''
  try {
    if (isToolInputUnavailable(JSON.parse(detailJson))) return '（入参未提供）'
  } catch { /* 不是 JSON：原样 */ }
  return detailJson
}
