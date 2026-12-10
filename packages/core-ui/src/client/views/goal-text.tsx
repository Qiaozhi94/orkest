/**
 * F011 T027（`FR-008`；design §5「目标版本的冻结」）——「这次给了它什么」里的目标按版本显示当次下发的正文（`orkestProjection.goalText`），
 * 不显示当前目标。读取经工作面提供的上下文（没有时只写版本号）；同一 (任务, 版本) 只读一次。
 * @module @qiaozhi/orkest-core-ui/client/views/goal-text
 */
import { createContext, useContext, useEffect, useState } from 'react'

import { isRejection } from '../data/api.ts'
import type { CoreApi } from '../data/api.ts'
import { revisionText } from './task/lifecycle-model.ts'
import { muted } from './styles.ts'

export const GoalTextContext = createContext<CoreApi['goalText'] | undefined>(undefined)

const cache = new Map<string, Promise<string | undefined>>()

function clip(text: string, n = 60): string {
  const flat = text.replace(/\s+/gu, ' ').trim()
  return flat.length > n ? `${flat.slice(0, n)}…` : flat
}

export function GoalTextLine({ taskId, revision }: { taskId: string | undefined; revision: number }) {
  const read = useContext(GoalTextContext)
  const [text, setText] = useState<string | undefined>()
  useEffect(() => {
    if (read === undefined || taskId === undefined) return
    const key = `${taskId}@${String(revision)}`
    let loading = cache.get(key)
    if (loading === undefined) {
      loading = read(taskId, revision).then(r => (isRejection(r) ? undefined : r.goal), () => undefined)
      cache.set(key, loading)
    }
    let live = true
    void loading.then(t => { if (live) setText(t) })
    return () => { live = false }
  }, [read, taskId, revision])
  return (
    <span data-given-goal-text="" style={{ ...muted, marginLeft: 6 }}>
      {revisionText(revision)}{text === undefined ? '' : `：${clip(text)}`}
    </span>
  )
}
