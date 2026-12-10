/**
 * F011 — 生命周期事件的写入（spec `TR-001` / `DR-006`；design §4「Event / Trace Contract」）。
 *
 * 一个动作一条主事件（seq 0），随任务结束 / 恢复的会话各一条系统事件（seq 1…n，actor = system）。id 由操作 id 与序号确定性派生，
 * `commit_events` 阶段续做时已写的原样保留（putIfAbsent），不重复记事件。只经 `CoreStore.put` 写（#11）。
 */
import { lifecycleEventIdOf } from '@qiaozhi/orkest-core-domain'
import type { LifecycleEvent } from '@qiaozhi/orkest-core-domain'
import type { CoreStore } from '@qiaozhi/orkest-core-storage'

import { putIfAbsent } from './room-writer.ts'

export type EventDraft = Omit<LifecycleEvent, 'event_id' | 'at'>

/** 按序写入一个操作的全部事件；`at` 取首次写入的时刻（重放不改写）。 */
export async function writeEvents(store: CoreStore, operationId: string, at: string, drafts: readonly EventDraft[]): Promise<void> {
  for (const [seq, draft] of drafts.entries()) {
    const event_id = lifecycleEventIdOf(operationId, seq)
    await putIfAbsent(store, 'lifecycle_events', event_id, { event_id, at, ...draft })
  }
}
