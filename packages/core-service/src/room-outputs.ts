/**
 * F015 / BUG-20261215007 — Room 产出行与工作区变更行数统计投影。
 * 从 Core 存储读取产出与 facet，并复用 WorkspaceReader 的不可变树缓存关联每个产出文件的 `+added / -deleted` 与变更状态；
 * 无快照差异或快照对象不完整时缺省，绝不伪造 `0`。
 */
import type { FacetEnvelope, OutputRef, WorkspaceChangedFile } from '@qiaozhi/orkest-contracts'
import type { CoreStore } from '@qiaozhi/orkest-core-storage'

/** 单个产出文件对应的工作区变更行数统计（只读投影，不落盘）。 */
export interface OutputDiffStat {
  readonly status: 'added' | 'modified' | 'deleted' | 'renamed'
  readonly added: number
  readonly deleted: number
  readonly binary?: true
}

export interface ExecutionChangesReader {
  changedFilesOfExecution(executionId: string): Promise<readonly WorkspaceChangedFile[] | undefined>
}

/** 规范化相对路径（去掉前导 `./`，统一用 POSIX 斜杠比对）。 */
function normalizeRelPath(path: string): string {
  return path.replace(/^\.\/+/u, '')
}

/** F015：Room 产出行与概览简况的数据（Core 记录，不依赖插件在不在）。 */
export function roomOutputsOf(store: CoreStore, roomId: string): { readonly outputs: readonly OutputRef[]; readonly facets: readonly FacetEnvelope[] } {
  const room = store.get('rooms', roomId)
  const dispatchIds = new Set(store.list('dispatches').filter(d => d.room_id === roomId).map(d => d.dispatch_id))
  const outputs = store.list('outputs').filter(o => o.dispatch_id !== undefined && dispatchIds.has(o.dispatch_id)).sort((a, b) => a.created_at.localeCompare(b.created_at))
  const facets = room?.task_id === undefined ? [] : store.list('facets').filter(f => f.subject_kind === 'task' && f.subject_id === room.task_id)
  return { outputs, facets }
}

/** 为产出列表关联对应执行的工作区变更统计（key = OutputRef.id）。无任何可关联统计时返回 undefined。 */
export async function outputStatsOfOutputs(
  store: Pick<CoreStore, 'list'>,
  workspace: ExecutionChangesReader,
  outputs: readonly OutputRef[],
): Promise<Readonly<Record<string, OutputDiffStat>> | undefined> {
  if (outputs.length === 0) return undefined
  let snapshotsByDispatch: Map<string, string> | undefined
  const executionIdOf = (o: OutputRef): string | undefined => {
    if (o.execution_id !== undefined) return o.execution_id
    if (o.dispatch_id === undefined) return undefined
    if (snapshotsByDispatch === undefined) {
      snapshotsByDispatch = new Map()
      const rows = store.list('workspace_snapshots').slice().sort((a, b) => (a.window_start ?? '').localeCompare(b.window_start ?? ''))
      for (const row of rows) snapshotsByDispatch.set(row.dispatch_id, row.execution_id)
    }
    return snapshotsByDispatch.get(o.dispatch_id)
  }

  const pairs = outputs.flatMap(o => {
    if (o.source_path === undefined || o.source_path === '') return []
    const executionId = executionIdOf(o)
    return executionId === undefined ? [] : [{ output: o, executionId, relPath: normalizeRelPath(o.source_path) }]
  })
  if (pairs.length === 0) return undefined

  const uniqueExecIds = [...new Set(pairs.map(p => p.executionId))]
  const fileMaps = new Map<string, ReadonlyMap<string, WorkspaceChangedFile>>()
  await Promise.all(uniqueExecIds.map(async execId => {
    const files = await workspace.changedFilesOfExecution(execId).catch(() => undefined)
    if (files === undefined || files.length === 0) return
    fileMaps.set(execId, new Map(files.map(f => [normalizeRelPath(f.path), f])))
  }))
  if (fileMaps.size === 0) return undefined

  const stats: Record<string, OutputDiffStat> = {}
  for (const { output, executionId, relPath } of pairs) {
    const hit = fileMaps.get(executionId)?.get(relPath)
    if (hit === undefined) continue
    // 若底层 snapshotIncomplete（对象已被 gc 清掉），跳过以免伪造 0 行变更。
    if ((hit as WorkspaceChangedFile & { readonly snapshotIncomplete?: true }).snapshotIncomplete === true) continue
    stats[output.id] = {
      status: hit.status,
      added: hit.added,
      deleted: hit.deleted,
      ...(hit.binary === true ? { binary: true as const } : {}),
    }
  }
  return Object.keys(stats).length > 0 ? stats : undefined
}

/** 查询某个 Room 全部产出的工作区变更统计（供 `roomView` 在同步拼视图前并发 await）。 */
export async function outputStatsOfRoom(
  store: CoreStore,
  workspace: ExecutionChangesReader,
  roomId: string,
): Promise<Readonly<Record<string, OutputDiffStat>> | undefined> {
  const { outputs } = roomOutputsOf(store, roomId)
  return outputStatsOfOutputs(store, workspace, outputs)
}
