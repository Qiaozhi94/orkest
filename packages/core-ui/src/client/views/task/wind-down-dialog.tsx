/**
 * F011 T028（`FR-009`、`UX-005`；基线 `VS-08` 先停再关确认框）——关闭任务、归档任务、结束会话共用的确认框（dsh `Modal` + `WIDE_MODAL`）。
 *
 * 打开即预览（`previewWindDown`）：列出在跑成员（交付中写「正在交给执行器」，不支持停止 / 状态未知置灰确认键）与将作废的推荐 / 排期；
 * 确认后带预览给的指纹与本次打开的幂等键调动作（关闭 / 归档 / 结束会话）——Core 先停再写；在飞集合变了（`scope_changed`）重新预览、
 * 换新键再确认；停不下来（`stop_failed`）就地写明哪个成员与原因，作用域保持原状。停止进行中不能关掉（结果要在这里交代）。
 * 会话面（独立会话的「结束会话」）也用它。
 * @module @qiaozhi/orkest-core-ui/client/views/task/wind-down-dialog
 */
import { useEffect, useRef, useState } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { LifecycleScope, Room, Task, WindDownAction, WindDownPreview } from '@qiaozhi/orkest-core-service/types'

import type { CoreApi } from '../../data/api.ts'
import { isRejection } from '../../data/api.ts'
import { muted, T } from '../styles.ts'
import { WIDE_MODAL, WideModalStyle } from '../wide-modal.tsx'
import { windDownFailureOf, windDownViewOf } from './wind-down-model.ts'
import type { WindDownFailure, WindDownPhase } from './wind-down-model.ts'

export interface WindDownDialogProps {
  readonly open: boolean
  readonly api: Pick<CoreApi, 'previewWindDown' | 'closeTask' | 'archiveTask' | 'endRoom'>
  readonly scope: LifecycleScope
  readonly action: WindDownAction
  /** 标题里的名字（任务 key / 会话名）；缺省取作用域 id。 */
  readonly label?: string
  readonly onClose: () => void
  /** 动作成功（关闭 / 归档返回 Task，结束会话返回 Room）。 */
  readonly onDone: (result: Task | Room) => void
}

const newKey = (): string => (globalThis.crypto?.randomUUID?.() ?? `wd-${String(Date.now())}-${String(Math.random()).slice(2)}`)
const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e))

export function WindDownDialog({ open, api, scope, action, label, onClose, onDone }: WindDownDialogProps) {
  const [preview, setPreview] = useState<WindDownPreview | undefined>()
  const [loadError, setLoadError] = useState<string | undefined>()
  const [phase, setPhase] = useState<WindDownPhase>('preview')
  const [failure, setFailure] = useState<WindDownFailure | undefined>()
  const [notice, setNotice] = useState<string | undefined>()
  const [now, setNow] = useState(Date.now())
  const key = useRef(newKey())
  const scopeKey = scope.taskId ?? scope.roomId ?? ''

  const load = (): void => {
    setLoadError(undefined)
    api.previewWindDown(scope, action).then(r => {
      if (isRejection(r)) { setPreview(undefined); setLoadError(r.message); return }
      setPreview(r)
      setNow(Date.now())
    }, (e: unknown) => { setLoadError(errorText(e)) })
  }

  // 每次打开：重新预览、换新幂等键（失败后再试须新键）。
  useEffect(() => {
    if (!open) return
    key.current = newKey()
    setPhase('preview')
    setFailure(undefined)
    setNotice(undefined)
    setPreview(undefined)
    load()
  }, [open, scopeKey, action])

  const close = (): void => { if (phase !== 'stopping') onClose() }

  const confirm = (): void => {
    if (preview === undefined) return
    if (phase === 'failed') { onClose(); return }
    setPhase('stopping')
    setNotice(undefined)
    const input = { fingerprint: preview.fingerprint, idempotencyKey: key.current }
    const call = action === 'end_room'
      ? api.endRoom({ roomId: scope.roomId ?? '', ...input })
      : action === 'archive' ? api.archiveTask({ taskId: scope.taskId ?? '', ...input }) : api.closeTask({ taskId: scope.taskId ?? '', ...input })
    void (call as Promise<unknown>).then(r => {
      if (!isRejection(r)) { onDone(r as Task | Room); onClose(); return }
      const f = windDownFailureOf(action, r)
      if (f.kind === 'scope_changed') {
        key.current = newKey()
        setPhase('preview')
        setNotice(f.text)
        load()
        return
      }
      setFailure(f)
      setPhase('failed')
    }, (e: unknown) => {
      setFailure({ kind: 'other', text: errorText(e) })
      setPhase('failed')
    })
  }

  const view = preview === undefined ? undefined : windDownViewOf({ action, name: label ?? scopeKey, preview, now, phase, ...(failure === undefined ? {} : { failure }) })
  const footer = (
    <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
      {phase !== 'failed' && <Button data-wind-down-cancel="" disabled={phase === 'stopping'} onClick={close}>取消</Button>}
      <Button variant="primary" data-wind-down-confirm="" disabled={view === undefined || view.confirm.disabled} title={view?.confirm.title} onClick={confirm}
        style={view?.confirm.danger === true ? { background: T.error, borderColor: T.error } : undefined}>
        {view?.confirm.label ?? '正在读取…'}
      </Button>
    </div>
  )

  return (
    <Modal {...WIDE_MODAL} open={open} onClose={close} title={view?.title ?? '确认'} description={view?.kind} closeLabel="关闭确认框" footer={footer}>
      <div data-wind-down="" data-wind-down-action={action} data-wind-down-phase={phase} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <WideModalStyle />
        {loadError !== undefined && <div role="alert" data-wind-down-error="" style={{ color: T.warnLabel }}>{loadError}</div>}
        {view === undefined && loadError === undefined && <span style={muted}>正在读取在跑的成员…</span>}
        {view !== undefined && (
          <>
            {notice !== undefined && <div role="status" data-wind-down-notice="" style={{ color: T.warnLabel, fontSize: 12 }}>{notice}</div>}
            <p style={{ margin: 0 }}>{view.lead}</p>
            {view.members.length > 0 && (
              <>
                <strong style={{ fontSize: 12, color: T.secondary }}>在跑的成员</strong>
                <ul data-wind-down-running={String(view.members.length)} style={{ margin: 0, paddingLeft: 18 }}>
                  {view.members.map(m => (
                    <li key={m.id} data-wind-down-member={m.id} data-wind-down-member-state={m.state}>
                      <b>{m.label}</b> <span style={muted}>{m.mode}</span> <small style={{ color: m.state === 'stop_failed' || m.state === 'unstoppable' || m.state === 'unknown' ? T.warnLabel : T.tertiary }}>{m.note}</small>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {view.voids.length > 0 && (
              <>
                <strong style={{ fontSize: 12, color: T.secondary }}>将作废</strong>
                <ul data-wind-down-void={`${String(preview?.proposals.length ?? 0)}/${String(preview?.schedules.length ?? 0)}`} style={{ margin: 0, paddingLeft: 18 }}>
                  {view.voids.map(v => <li key={v}>{v}</li>)}
                </ul>
              </>
            )}
            {view.keep.length > 0 && (
              <>
                <strong style={{ fontSize: 12, color: T.secondary }}>保留</strong>
                <ul style={{ margin: 0, paddingLeft: 18, ...muted }}>{view.keep.map(k => <li key={k}>{k}</li>)}</ul>
              </>
            )}
            {view.failed !== undefined && <p role="alert" data-wind-down-failed={failure?.kind === 'stop_failed' ? failure.dispatchId : 'other'} style={{ margin: 0, color: T.warnLabel }}>{view.failed}</p>}
          </>
        )}
      </div>
    </Modal>
  )
}
