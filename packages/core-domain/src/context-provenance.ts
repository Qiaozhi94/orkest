/**
 * T039 — 压缩事实分档（spec DR-010；system-design §3.5「上下文压缩的事实记录」）。
 *
 * 压缩发生在承载会话的执行器内部。不变量是「必须能区分『已记录压缩』与『无法观测』」，而不是「必须记录
 * 压缩」——后者在 CLI 侧不可执行。执行器的统一事件流能映射压缩事件 → `complete`（并记录压缩发生过）；
 * 不能 → `incomplete`。这是唯一的判定点：F002 给某个执行器增加压缩事件映射后，只改下面这张表。
 */

/** 统一事件流能映射压缩事件的执行器。v0.1 的四个 CLI 执行器在 F002 事件词表里都没有压缩事件。 */
const COMPACTION_OBSERVABLE: ReadonlySet<string> = new Set()

export type ContextProvenance = 'complete' | 'incomplete'

export function contextProvenanceOf(executorId: string): ContextProvenance {
  return COMPACTION_OBSERVABLE.has(executorId) ? 'complete' : 'incomplete'
}
