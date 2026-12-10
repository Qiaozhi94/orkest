/**
 * F016 T029 — 验收视图的数据读取：打开时读一次、每 {@link POLL_MS} 重读、用户动作后立即重读；`not_ready`（插件激活 / Core 启动中）
 * 显示读取中并重试，其余失败为出错态（UX-001）。打开即记「上次查看」（只影响变更行的高亮）。
 * @module @qiaozhi/orkest-evidence/client/use-acceptance
 */
import { useCallback, useEffect, useRef, useState } from 'react'

import type { AcceptanceView, EvidenceActionResult } from '../types.ts'
import { isRejection, requestIdOf } from './api.ts'
import type { EvidenceAction, EvidenceApi } from './api.ts'

export const POLL_MS = 5000

export type Query = { readonly status: 'loading' } | { readonly status: 'error'; readonly message: string } | { readonly status: 'ready'; readonly value: AcceptanceView }

export interface AcceptanceData {
  readonly query: Query
  readonly notice: string | undefined
  /** 动作带上请求 id（幂等），成功后重读；失败把说明放进 notice。 */
  act(action: EvidenceAction, input: Record<string, unknown>): Promise<EvidenceActionResult | undefined>
}

export function useAcceptance(api: EvidenceApi | undefined, taskId: string): AcceptanceData {
  const [query, setQuery] = useState<Query>({ status: 'loading' })
  const [tick, setTick] = useState(0)
  const [notice, setNotice] = useState<string | undefined>()
  const seen = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (api === undefined) { setQuery({ status: 'loading' }); return undefined }
    let live = true
    const timer = setTimeout(() => { setTick(t => t + 1) }, POLL_MS)
    void api.view(taskId).then(v => {
      if (!live) return
      if (isRejection(v)) { setQuery(v.code === 'not_ready' ? { status: 'loading' } : { status: 'error', message: v.message }); return }
      setQuery({ status: 'ready', value: v })
    }, (e: unknown) => { if (live) setQuery({ status: 'error', message: e instanceof Error ? e.message : String(e) }) })
    return () => { live = false; clearTimeout(timer) }
  }, [api, taskId, tick])
  useEffect(() => {
    if (api === undefined || seen.current === taskId) return
    seen.current = taskId
    // 先读到「上次查看后」的变化，再记这次查看（下次打开才清掉高亮）。
    const t = setTimeout(() => { void api.act('markSeen', { taskId }) }, POLL_MS)
    return () => { clearTimeout(t) }
  }, [api, taskId])
  const act = useCallback(async (action: EvidenceAction, input: Record<string, unknown>) => {
    if (api === undefined) return undefined
    setNotice(undefined)
    const r = await api.act(action, { requestId: requestIdOf(), ...input })
    if (!r.ok) setNotice(r.message)
    setTick(t => t + 1)
    return r
  }, [api])
  return { query, notice, act }
}
