/**
 * F009 T020 — tab 数字（spec FR-004；Q-001）：计数只落在处理位置（会话 tab），与左栏行的黄点同源于 `attentionCount`
 * （服务端按 sourceKey 去重）；概览只呈现不计数；没有事项时不显示 0。左栏行不写数字（BUG-20260927006，对齐基线）。
 * @module @qiaozhi/orkest-core-ui/client/views/task/tab-count
 */
import type { TaskListRow } from '@qiaozhi/orkest-core-service/types'

export function tabCountsOf(row: TaskListRow | undefined): { readonly overview?: number; readonly room?: number; readonly acceptance?: number; readonly resources?: number } {
  const n = row?.attentionCount ?? 0
  return { overview: undefined, room: n > 0 ? n : undefined, acceptance: undefined, resources: undefined }
}
