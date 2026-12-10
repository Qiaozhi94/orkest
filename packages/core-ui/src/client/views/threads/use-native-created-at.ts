/**
 * F038（IR-004；CODE-033）—— 原生会话创建时间的取数 hook：防抖、只请求缺失且近期没试过的 id（规则在 `native-created-at.ts`）；
 * 组件卸载后丢弃响应，期间目录变化不丢弃有效旧响应。
 * @module @qiaozhi/orkest-core-ui/client/views/threads/use-native-created-at
 */
import { useEffect, useRef, useState } from 'react'

import type { CoreApi } from '../../data/api.ts'

import { CREATED_AT_DEBOUNCE_MS, createdAtRequestOf, mergeCreatedAt, nativeCreatedAtCandidates } from './native-created-at.ts'
import type { MemberIds, NativeSessionList } from './native-model.ts'

/** 会话面用：返回已知的原生会话创建时间表（ms，按会话 id）。 */
export function useNativeCreatedAt(api: CoreApi, list: NativeSessionList | undefined, member: MemberIds): Readonly<Record<string, number>> {
  const [known, setKnown] = useState<Readonly<Record<string, number>>>({})
  const tried = useRef(new Map<string, number>())
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => {
    const ids = createdAtRequestOf({ candidates: nativeCreatedAtCandidates(list, member), known, tried: tried.current, now: Date.now() })
    if (ids.length === 0) return undefined
    const timer = setTimeout(() => {
      const now = Date.now()
      for (const id of ids) tried.current.set(id, now)
      api.nativeCreatedAt(ids).then(rows => { if (alive.current) setKnown(prev => mergeCreatedAt(prev, rows)) }, () => undefined)
    }, CREATED_AT_DEBOUNCE_MS)
    return () => { clearTimeout(timer) }
  }, [api, list, member, known])
  return known
}
