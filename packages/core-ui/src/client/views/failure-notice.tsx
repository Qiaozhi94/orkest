/**
 * F033 T063（`FR-018`，D-024）—— 派工失败的提示与人工确认：
 * - 未确认：失败提示带「知道了」（`orkestDispatch.acknowledgeFailure`）；没进执行的失败是红色「✕ 指派失败」行，进了执行的失败在消息下方给一行确认入口。
 * - 已确认：收起为一行弱化的「…（已确认）」并保留失败原因——派工仍是 failed、失败码不变，历史可追溯；任务列表与提醒随之解除（派生在 core-domain）。
 * @module @qiaozhi/orkest-core-ui/client/views/failure-notice
 */
import { useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { Dispatch } from '@qiaozhi/orkest-core-service/types'

import { dispatchFailureReasonOf, failureResetCopyOf } from '../copy.ts'
import { isRejection } from '../data/api.ts'
import type { CoreApi } from '../data/api.ts'
import { muted, T } from './styles.ts'

const line = { display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px', borderRadius: 6, fontSize: 13 } as const

export function FailureNotice({ dispatch, name, hasExecution, api }: { dispatch: Dispatch; name: string; hasExecution: boolean; api: CoreApi }) {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | undefined>()
  if (dispatch.state !== 'failed') return null
  const kind = hasExecution ? '执行失败' : '指派失败'
  const reset = failureResetCopyOf(dispatch.failure_resets_at)
  const reason = [dispatchFailureReasonOf(dispatch.failure_code, dispatch.failure_detail), reset].filter(part => part !== undefined).join(' · ') || undefined
  if (dispatch.failure_acknowledged_at !== undefined) {
    return <div data-failure-acked="" style={{ ...line, color: T.tertiary }}>{kind}（已确认）· {name}{reason === undefined ? '' : ` · ${reason}`}</div>
  }
  const acknowledge = (): void => {
    setBusy(true)
    api.acknowledgeFailure(dispatch.dispatch_id).then(r => { setMessage(isRejection(r) ? r.message : undefined) }, (e: unknown) => { setMessage(String(e)) })
      .finally(() => { setBusy(false) })
  }
  const ack = <Button size="sm" variant="outline" data-ack-failure="" disabled={busy} onClick={acknowledge}>知道了</Button>
  return (
    <>
      {hasExecution
        ? <div data-failure-open="" style={{ ...line, ...muted }}>处理过这次失败了？{ack}</div>
        : <div data-dispatch-failure={dispatch.failure_code ?? ''} style={{ ...line, color: T.error }}>✕ 指派失败 · {name} · {reason}{ack}</div>}
      {message !== undefined && <div role="alert" data-ack-failure-error="" style={{ color: T.error, fontSize: 12 }}>{message}</div>}
    </>
  )
}
