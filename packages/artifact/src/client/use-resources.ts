/**
 * F015 T024 —— 资源视图的数据读取：产出列表（本插件 Remote）、变更集（Core `orkestWorkspace`）与派工标签（Core 投影，可缺席）。
 *
 * 每部分独立的 loading / error / ready（UX-001）；命名空间未就绪、或服务返回 `not_ready`（激活 / 启动中）时停在读取中并延时重试
 * （F015-CODE-016）。没有推送流：打开时读一次、用户动作后重读；
 * 轮询按 {@link pollPlanOf}（F015-CODE-006）：有派工在跑、交付件未结算或已结算的产出还没出现时每 {@link POLL_MS} 重读变更、
 * 产出与派工标签；否则每 {@link IDLE_POLL_MS} 只重读派工标签，新派工出现即转回轮询。
 * @module @qiaozhi/orkest-artifact/client/use-resources
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { WorkspaceChangeSet } from '@qiaozhi/orkest-contracts'

import type { ArtifactListView } from '../types.ts'
import { queryFailureOf } from './api.ts'
import type { ResourcesConnection } from './connection.ts'
import { createLatestGate } from './latest.ts'
import { dispatchLabelsOf } from './labels.ts'
import type { DispatchLabelSource, LabelOf } from './labels.ts'
import { IDLE_POLL_MS, POLL_MS, pollPlanOf } from './poll-model.ts'
import type { Query } from './resources-model.ts'

export { POLL_MS }

export interface ResourcesData {
  readonly outputs: Query<ArtifactListView>
  readonly changes: Query<readonly WorkspaceChangeSet[]>
  readonly labelOf: LabelOf
  /** `silent`：不回到读取中（用户动作后的刷新），重试时才显示读取中。 */
  reloadOutputs(silent?: boolean): void
  reloadChanges(silent?: boolean): void
  /** 静默重读产出并在新数据落地后返回（登记为产出之后据此定位到新 revision）。 */
  refreshOutputs(): Promise<void>
}

export function useResources(conn: ResourcesConnection, taskId: string): ResourcesData {
  const [outputs, setOutputs] = useState<Query<ArtifactListView>>({ status: 'loading' })
  const [changes, setChanges] = useState<Query<readonly WorkspaceChangeSet[]>>({ status: 'loading' })
  const [labels, setLabels] = useState<DispatchLabelSource | undefined>(undefined)
  const [outputsTick, setOutputsTick] = useState(0)
  const [changesTick, setChangesTick] = useState(0)
  const [labelsTick, setLabelsTick] = useState(0)
  const { artifacts, workspace, labels: labelsApi } = conn

  // 轮询与登记后的刷新共用一个序号闸：更早发出、更晚返回的列表不覆盖新的（F015-CODE-013）。
  const outputsGate = useMemo(() => createLatestGate(), [artifacts, taskId])
  useEffect(() => {
    if (artifacts === undefined) { setOutputs({ status: 'loading' }); return undefined }
    let live = true
    let retry: ReturnType<typeof setTimeout> | undefined
    void outputsGate.run(artifacts.list(taskId),
      value => { if (live) setOutputs({ status: 'ready', value }) },
      (error: unknown) => {
        if (!live) return
        const failure = queryFailureOf(error)
        setOutputs(failure.query)
        if (failure.retryMs !== undefined) retry = setTimeout(() => { setOutputsTick(t => t + 1) }, failure.retryMs)
      })
    return () => { live = false; clearTimeout(retry) }
  }, [artifacts, taskId, outputsTick, outputsGate])

  useEffect(() => {
    if (workspace === undefined) { setChanges({ status: 'loading' }); return undefined }
    let live = true
    let retry: ReturnType<typeof setTimeout> | undefined
    workspace.listChangeSets(taskId).then(
      value => { if (live) setChanges({ status: 'ready', value }) },
      (error: unknown) => {
        if (!live) return
        const failure = queryFailureOf(error)
        setChanges(failure.query)
        if (failure.retryMs !== undefined) retry = setTimeout(() => { setChangesTick(t => t + 1) }, failure.retryMs)
      },
    )
    return () => { live = false; clearTimeout(retry) }
  }, [workspace, taskId, changesTick])

  useEffect(() => {
    if (labelsApi === undefined) return undefined
    let live = true
    void labelsApi.labelSource(taskId).then(source => { if (live) setLabels(source) })
    return () => { live = false }
  }, [labelsApi, taskId, changesTick, labelsTick])

  const plan = pollPlanOf({ changes, outputs, now: new Date(), ...(labels === undefined ? {} : { dispatches: labels.dispatches }) })
  useEffect(() => {
    // 轮询：每次新数据落地重新排一次（请求慢时不叠加）。
    if (plan !== 'active') return undefined
    const timer = setTimeout(() => { setChangesTick(t => t + 1); setOutputsTick(t => t + 1) }, POLL_MS)
    return () => { clearTimeout(timer) }
  }, [plan, changes, outputs])
  useEffect(() => {
    // 空闲：只低频重读派工标签（发现新派工）；没有投影命名空间时无从发现，靠用户重进页签。
    if (plan !== 'idle' || labelsApi === undefined) return undefined
    const timer = setInterval(() => { setLabelsTick(t => t + 1) }, IDLE_POLL_MS)
    return () => { clearInterval(timer) }
  }, [plan, labelsApi])

  const labelOf = useMemo(() => dispatchLabelsOf(labels), [labels])
  const reloadOutputs = useCallback((silent = false) => { if (!silent) setOutputs({ status: 'loading' }); setOutputsTick(t => t + 1) }, [])
  const reloadChanges = useCallback((silent = false) => { if (!silent) setChanges({ status: 'loading' }); setChangesTick(t => t + 1) }, [])
  const refreshOutputs = useCallback(async () => {
    if (artifacts === undefined) return
    await outputsGate.run(artifacts.list(taskId),
      value => { setOutputs({ status: 'ready', value }) },
      (error: unknown) => {
        const failure = queryFailureOf(error)
        setOutputs(failure.query)
        // 还在启动：交给读取 effect（它按间隔重试）。
        if (failure.retryMs !== undefined) setOutputsTick(t => t + 1)
      })
  }, [artifacts, taskId, outputsGate])
  return { outputs, changes, labelOf, reloadOutputs, reloadChanges, refreshOutputs }
}
