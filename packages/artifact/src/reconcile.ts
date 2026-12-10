/**
 * F015 T021（NFR-002 / AC-015）—— 插件启动对账（design §5「revision 生成」末段）。
 *
 * 1. **前推指针**（队列内）：每个 Artifact 的 `current_revision` 前推到已落盘的最大 rev；只有 revision、没有 Artifact 记录
 *    （崩在首个 Revision 之后）→ 由 revision 重建。可见点是 Revision，指针只是派生。
 * 2. **补建 OutputRef / facet**：对每个已落盘 revision 调 `orkestOutputs.create`（Core 以 `target_ref` 去重），每个任务 upsert 一次计数。
 * 3. **补登**：`listDeclaredOutputs()` 的全部已结算条目逐条走与事件相同的登记路径（幂等键命中即跳过）。
 *
 * 补登只用 Core 已落的结算结果：快照来源读**后快照树**、capture 来源沿用落存引用——**从不读工作区**（事件迟到多久都一样）。
 */
import { onOutputsDeclared, ensureOutputRef, refreshCountFacet } from './revisions.ts'
import type { ArtifactRuntime } from './ports.ts'
import type { ArtifactRecord, RevisionRecord } from './schema.ts'

export interface ReconcileReport {
  /** 指针被前推的 Artifact 数。 */
  readonly forwarded: number
  /** 由 revision 重建的 Artifact 数。 */
  readonly rebuilt: number
  /** 本次新登记的 revision 数。 */
  readonly registered: number
}

async function forwardPointers(rt: ArtifactRuntime): Promise<{ forwarded: number; rebuilt: number }> {
  const byArtifact = new Map<string, RevisionRecord[]>()
  for (const r of rt.store.revisions()) byArtifact.set(r.artifact_id, [...(byArtifact.get(r.artifact_id) ?? []), r])
  let forwarded = 0
  let rebuilt = 0
  for (const [artifactId, revisions] of byArtifact) {
    const first = revisions[0] as RevisionRecord
    const last = revisions.at(-1) as RevisionRecord
    const existing = rt.store.artifact(artifactId)
    if (existing === undefined) {
      const artifact: ArtifactRecord = {
        id: artifactId, task_id: last.task_id, source_path: last.path, title: last.title, kind: 'file', current_revision: last.rev, state: 'active',
        created_at: first.created_at, updated_at: rt.now(),
      }
      await rt.store.put('artifacts', artifact)
      rebuilt++
    } else if (existing.current_revision < last.rev) {
      await rt.store.put('artifacts', { ...existing, current_revision: last.rev, updated_at: rt.now() })
      forwarded++
    }
  }
  return { forwarded, rebuilt }
}

export async function reconcileOnStartup(rt: ArtifactRuntime): Promise<ReconcileReport> {
  const { forwarded, rebuilt } = await rt.queue.run(() => forwardPointers(rt))
  for (const revision of rt.store.revisions()) await ensureOutputRef(rt, revision)
  for (const taskId of new Set(rt.store.artifacts().map(a => a.task_id))) await refreshCountFacet(rt, taskId)
  let registered = 0
  for (const entry of rt.workspace.listDeclaredOutputs()) {
    const trees = { ...(entry.before_tree === undefined ? {} : { beforeTree: entry.before_tree }), ...(entry.after_tree === undefined ? {} : { afterTree: entry.after_tree }) }
    const outcomes = await onOutputsDeclared(rt, entry, trees)
    registered += outcomes.filter(o => o.kind === 'registered' && o.created).length
  }
  if (forwarded + rebuilt + registered > 0) rt.log.info(`启动对账：前推指针 ${String(forwarded)}、重建 Artifact ${String(rebuilt)}、补登 revision ${String(registered)}`)
  return { forwarded, rebuilt, registered }
}
