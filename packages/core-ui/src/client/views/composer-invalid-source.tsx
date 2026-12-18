/**
 * F056 T027（`FR-007`, `AC-009`）—— 固定 F016 发现材料绑定条与双窗口失效阻断提示。
 *
 * 当用户在验证页点击携带发现摘要进入会话，或推荐附带固定发现摘要时，轮询校验这些发现是否仍有效；
 * 若另一窗口关闭了全部绑定发现，则展示 `[data-composer-invalid-source]` 并阻断发送，保留用户已编辑/未编辑正文，
 * 直到用户点击 `[data-composer-remove-invalid-source]` 显式移除。
 * @module @qiaozhi/orkest-core-ui/client/views/composer-invalid-source
 */
import { useEffect, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'

import { getRoomBrief, markRoomBriefInvalid, setRoomBrief, subscribeRoomBrief } from './room-draft-store.ts'
import { checkFindingsStillOpen, shouldConsumePendingBrief } from '../composer-brief-guard.ts'
import type { PendingBriefDetail } from '../composer-brief-guard.ts'
import { T } from './styles.ts'

export { checkFindingsStillOpen }

export function useRoomBoundBrief(roomId: string, taskId?: string) {
  const brief = useSyncExternalStore(subscribeRoomBrief, () => getRoomBrief(roomId))

  useEffect(() => {
    const consume = (detail: PendingBriefDetail | undefined): boolean => {
      if (!shouldConsumePendingBrief(taskId, roomId, detail)) return false
      setRoomBrief(roomId, {
        taskId: detail.taskId,
        ...(detail.dispatchId === undefined ? {} : { dispatchId: detail.dispatchId }),
        findingIds: detail.findingIds,
        summaryText: detail.summaryText ?? `发现摘要（${String(detail.findingIds.length)} 条）`,
      })
      return true
    }
    const g = globalThis as Record<string, unknown>
    const pending = g.__orkestPendingFindingBrief as PendingBriefDetail | undefined
    if (consume(pending)) {
      delete g.__orkestPendingFindingBrief
    }
    const onBind = (event: Event): void => {
      consume((event as CustomEvent<PendingBriefDetail>).detail)
    }
    globalThis.addEventListener?.('orkest:bind-finding-brief', onBind)
    return () => { globalThis.removeEventListener?.('orkest:bind-finding-brief', onBind) }
  }, [roomId, taskId])

  useEffect(() => {
    if (brief === undefined || brief.invalidReason !== undefined) return undefined
    let live = true
    const run = async (): Promise<void> => {
      const outcome = await checkFindingsStillOpen(brief.taskId, brief.findingIds)
      if (live && outcome.status === 'closed') {
        markRoomBriefInvalid(roomId, '绑定的发现已关闭或不再有效，请移除失效来源后重新确认再发送')
      }
    }
    void run()
    const timer = setInterval(() => { void run() }, 1500)
    return () => { live = false; clearInterval(timer) }
  }, [roomId, brief])

  return {
    brief,
    isInvalid: brief?.invalidReason !== undefined,
    remove: () => { setRoomBrief(roomId, undefined) },
  }
}

export function BoundBriefBanner({ roomId, taskId, onRemove }: { readonly roomId: string; readonly taskId?: string; readonly onRemove?: () => void }): ReactNode {
  const { brief, isInvalid, remove } = useRoomBoundBrief(roomId, taskId)
  const handleRemove = (): void => { remove(); onRemove?.() }
  if (brief === undefined) return null
  if (isInvalid) {
    return (
      <div
        role="alert"
        data-composer-invalid-source=""
        style={{
          display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
          padding: '6px 10px', borderRadius: 8, border: `1px solid ${T.error}`, background: T.warnBg, color: T.warnLabel, fontSize: 12,
        }}
      >
        <span>⚠ {brief.invalidReason}</span>
        <button
          type="button"
          data-composer-remove-invalid-source=""
          onClick={handleRemove}
          style={{ border: `1px solid ${T.border2}`, borderRadius: 6, background: T.layer1, color: T.label, padding: '2px 8px', font: 'inherit', cursor: 'pointer', flexShrink: 0 }}
        >
          移除失效来源
        </button>
      </div>
    )
  }
  return (
    <div
      data-composer-bound-brief=""
      style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: '4px 10px', borderRadius: 6, background: T.tint, color: T.secondary, fontSize: 12 }}
    >
      <span>固定来源：{brief.summaryText}</span>
      <button type="button" onClick={handleRemove} style={{ border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer', font: 'inherit' }}>移除</button>
    </div>
  )
}
