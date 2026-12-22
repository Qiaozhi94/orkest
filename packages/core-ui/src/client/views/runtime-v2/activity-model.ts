/**
 * F055-CODE-012：按稳定身份 `(executorId, sessionId)` 合并在途执行与成员进程，并提供管理态单调加载守卫。
 */

import type { MemberRow } from '../runtime/runtime-model.ts'
import { memberRowsOf } from '../runtime/runtime-model.ts'
import { accountDisplayLabelOf } from './model.ts'
import type { RuntimeFamilyItem } from './model.ts'

export interface MergedActivityRow {
  readonly rowKey: string
  readonly kind: 'execution_with_process' | 'execution_only' | 'process_only'
  readonly executorId: string
  readonly accountId: string
  readonly accountLabel: string
  readonly sessionId?: string
  readonly executionId?: string
  readonly dispatchId?: string
  readonly roomId?: string
  readonly participantId?: string
  readonly title: string
  readonly comboLabel?: string
  readonly observedState?: string
  readonly processState?: MemberRow['state']
  readonly processStateText?: string
  readonly rssBytes?: number
  readonly memoryText?: string
  readonly memberRow?: MemberRow
}

/**
 * 按 `(executorId, sessionId)` 稳定身份合并在途执行与成员进程：
 * - 即使同名双账号、同标题且成员进程逆序返回，也能保证每行内存、停止目标、会话入口与状态精确对应原绑定；
 * - 缺少 sessionId 或存在重复匹配冲突时保留独立行，绝不按标题或数组下标猜测配对。
 */
export function mergeFamilyActivities(family: RuntimeFamilyItem): readonly MergedActivityRow[] {
  const byExecAccount = new Map(family.accounts.map(a => [a.executorId, a]))
  const activeSiblings = family.accounts.filter(a => !a.retired)

  const labelFor = (executorId: string): { readonly accountId: string; readonly accountLabel: string } => {
    const acc = byExecAccount.get(executorId)
    if (acc === undefined) return { accountId: executorId, accountLabel: executorId }
    return { accountId: acc.accountId, accountLabel: accountDisplayLabelOf(acc, activeSiblings) }
  }

  const rows: MergedActivityRow[] = []

  for (const exec of family.executors) {
    const { accountId, accountLabel } = labelFor(exec.executorId)
    const rawProcs = exec.memberProcesses ?? []
    const formatted = memberRowsOf(rawProcs)
    const inflights = exec.inflight ?? []

    // F055-CODE-012：统计两侧 sessionId 出现次数，仅当两侧均为严格唯一（1 对 1）时才合并，否则全部保留独立行
    const procGroups = new Map<string, { readonly raw: (typeof rawProcs)[number]; readonly row: MemberRow; readonly index: number }[]>()
    for (let i = 0; i < rawProcs.length; i++) {
      const raw = rawProcs[i]!
      const row = formatted[i]!
      const bucket = procGroups.get(raw.sessionId)
      if (bucket === undefined) procGroups.set(raw.sessionId, [{ raw, row, index: i }])
      else bucket.push({ raw, row, index: i })
    }
    const inflightCount = new Map<string, number>()
    for (const item of inflights) {
      if (item.sessionId !== undefined) {
        inflightCount.set(item.sessionId, (inflightCount.get(item.sessionId) ?? 0) + 1)
      }
    }
    const mergedProcIndices = new Set<number>()

    for (const item of inflights) {
      const sid = item.sessionId
      const group = sid === undefined ? undefined : procGroups.get(sid)
      const isUniquePair = sid !== undefined && group !== undefined && group.length === 1 && inflightCount.get(sid) === 1
      const hit = isUniquePair ? group[0] : undefined
      if (hit !== undefined) mergedProcIndices.add(hit.index)
      rows.push({
        rowKey: hit !== undefined ? `merged:${exec.executorId}:${hit.raw.sessionId}:${item.executionId}` : `exec:${exec.executorId}:${item.executionId}`,
        kind: hit !== undefined ? 'execution_with_process' : 'execution_only',
        executorId: exec.executorId,
        accountId,
        accountLabel,
        ...(item.sessionId === undefined ? {} : { sessionId: item.sessionId }),
        executionId: item.executionId,
        dispatchId: item.dispatchId,
        roomId: item.roomId,
        participantId: item.participantId,
        title: item.title || item.executionId,
        comboLabel: item.comboLabel,
        observedState: item.observedState,
        ...(hit === undefined ? {} : {
          processState: hit.row.state,
          processStateText: hit.row.stateText,
          ...(hit.raw.rssBytes === undefined ? {} : { rssBytes: hit.raw.rssBytes }),
          memoryText: hit.row.memory,
          memberRow: hit.row,
        }),
      })
    }

    for (let i = 0; i < rawProcs.length; i++) {
      if (mergedProcIndices.has(i)) continue
      const raw = rawProcs[i]!
      const row = formatted[i]!
      const dupCount = procGroups.get(raw.sessionId)?.length ?? 1
      rows.push({
        rowKey: dupCount > 1 ? `proc:${exec.executorId}:${raw.sessionId}:${i}` : `proc:${exec.executorId}:${raw.sessionId}`,
        kind: 'process_only',
        executorId: exec.executorId,
        accountId,
        accountLabel,
        sessionId: raw.sessionId,
        ...(raw.roomId === undefined ? {} : { roomId: raw.roomId }),
        ...(raw.participantId === undefined ? {} : { participantId: raw.participantId }),
        title: raw.title || row.owner || raw.sessionId,
        ...(raw.comboLabel === undefined ? {} : { comboLabel: raw.comboLabel }),
        processState: row.state,
        processStateText: row.stateText,
        ...(raw.rssBytes === undefined ? {} : { rssBytes: raw.rssBytes }),
        memoryText: row.memory,
        memberRow: row,
      })
    }
  }

  return rows
}

/** 单调序号加载器：并发或慢请求乱序返回时自动丢弃旧响应，绝不覆盖较新的管理态读数。 */
export function createMonotonicLoader<T>(): {
  run(fetcher: () => Promise<T | undefined>, apply: (value: T) => void): Promise<void>
} {
  let latestSeq = 0
  return {
    async run(fetcher, apply) {
      const seq = ++latestSeq
      const value = await fetcher()
      if (seq === latestSeq && value !== undefined) apply(value)
    },
  }
}
