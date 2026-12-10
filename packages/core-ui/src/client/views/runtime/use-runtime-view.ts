/**
 * F014 T021：订阅运行时视图。先读一次（首屏不等探测），再挂推送流；流断了退避重连（Core 重启、网关重连）。重新检查的结论经 `onExecutorsChanged` 同步到派工弹窗与 Room（FR-017）。
 * @module @qiaozhi/orkest-core-ui/client/views/runtime/use-runtime-view
 */
import { useEffect, useRef, useState } from 'react'
import type { RuntimeView } from '@qiaozhi/orkest-core-service/types'

import type { CoreApi } from '../../data/api.ts'

export type RuntimeViewState =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'ready'; readonly view: RuntimeView }

/** 结论过了这么久，页面开着也重新读一次（在线、额度会变；`runtimeView` 过期才真的探测）。 */
const REFRESH_MS = 30_000
const RETRY_MS = 3_000

export function useRuntimeView(api: CoreApi, onProbeSettled: () => void): RuntimeViewState {
  const [state, setState] = useState<RuntimeViewState>({ status: 'loading' })
  const settled = useRef(onProbeSettled)
  settled.current = onProbeSettled
  useEffect(() => {
    let disposed = false
    let wasProbing = false
    let retry: ReturnType<typeof setTimeout> | undefined
    let iterator: AsyncIterator<RuntimeView> | undefined
    const accept = (view: RuntimeView): void => {
      if (disposed) return
      if (wasProbing && !view.probing) settled.current()
      wasProbing = view.probing
      setState({ status: 'ready', view })
    }
    const fail = (error: unknown): void => { if (!disposed) setState(s => (s.status === 'ready' ? s : { status: 'error', message: error instanceof Error ? error.message : String(error) })) }
    const watch = async (): Promise<void> => {
      try {
        iterator = api.watchRuntime()[Symbol.asyncIterator]()
        for (;;) {
          const next = await iterator.next()
          if (next.done === true || disposed) break
          accept(next.value)
        }
      } catch (error) { fail(error) }
      if (!disposed) retry = setTimeout(() => { void watch() }, RETRY_MS)
    }
    void api.runtimeView().then(accept, fail)
    void watch()
    const timer = setInterval(() => { void api.runtimeView().then(accept, () => undefined) }, REFRESH_MS)
    return () => {
      disposed = true
      clearInterval(timer)
      if (retry !== undefined) clearTimeout(retry)
      void iterator?.return?.().catch(() => undefined)
    }
  }, [api])
  return state
}
