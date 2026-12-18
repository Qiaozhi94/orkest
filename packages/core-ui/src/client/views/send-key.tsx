/**
 * F033 T058（`FR-017`）—— 输入框的发送键：按 `send-key-model.ts` 的四种形态渲染。停止 / 撤销直调 Core（`stop` /
 * `cancelPendingStart`），未 @ 时的停止弹出在跑成员列表（dsh `Menu`）；停不了的置灰并给原因（能力位说明，不写「后续版本开放」）。
 * @module @qiaozhi/orkest-core-ui/client/views/send-key
 */
import { RoomSend } from './task/room-view.tsx'
import { useState } from 'react'
import { WorkbenchIcon } from './workbench-icon.tsx'
import { Button, Menu } from '@deepseek-ai/dsh-client-ui-primitives'

import { isRejection } from '../data/api.ts'
import type { CoreApi } from '../data/api.ts'
import type { SendKey as SendKeyModel } from '../send-key-model.ts'
import { greyed, T } from './styles.ts'

export function SendKey({ taskRoom, model, api, sending, canSend, onSend, waitingText, idleText }: {
  taskRoom?: boolean; model: SendKeyModel; api: CoreApi | undefined; sending: boolean; canSend: boolean; onSend: () => void
  /** F033 FR-013 / FR-016：带推荐关联发送要等执行器探测时，发送键写明在做什么（「正在检查执行器… N 秒」）。 */
  waitingText?: string
  /** BUG-20261012006：输入框里是推荐草稿时写「接受并发送」——发出即接受这条推荐（F033 FR-013）。 */
  idleText?: string
}) {
  const [menu, setMenu] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const report = (p: Promise<unknown>): void => { p.then(r => { setError(isRejection(r) ? r.message : undefined) }, (e: unknown) => { setError(String(e)) }) }
  const errorLine = error === undefined ? null : <span role="alert" data-send-key-error="" style={{ color: T.error, fontSize: 12 }}>{error}</span>
  if (model.kind === 'send' || api === undefined) {
    if (idleText === undefined && waitingText === undefined) {
      if (taskRoom) return <RoomSend disabled={sending || !canSend} onSend={onSend} title="发送"><WorkbenchIcon name="send" size={18} /></RoomSend>
      return <button type="button" data-send="" data-send-key="send" disabled={sending || !canSend} onClick={onSend} aria-label="发送" title="发送"
        style={{ display: 'grid', placeItems: 'center', width: 32, height: 32, padding: 0, borderRadius: '50%', border: 0,
          color: canSend ? T.foreground : T.bg, background: canSend ? T.link : T.label, cursor: canSend ? 'pointer' : 'not-allowed', opacity: canSend && !sending ? 1 : 0.4 }}>
        <WorkbenchIcon name="send" size={18} />
      </button>
    }
    return <Button variant="primary" data-send="" data-send-key="send" disabled={sending || !canSend} onClick={onSend}>{sending && waitingText !== undefined ? waitingText : idleText ?? '发送'}</Button>
  }
  if (model.kind === 'undo') {
    return <span style={{ display: 'inline-flex', flexDirection: 'column', gap: 2 }}><Button variant="outline" data-send="" data-send-key="undo" onClick={() => { report(api.cancelPendingStart(model.dispatchId)) }}>撤销</Button>{errorLine}</span>
  }
  if (model.kind === 'stop') {
    const why = model.target.disabledReason
    return (
      <span style={{ display: 'inline-flex', flexDirection: 'column', gap: 2 }}>
        <Button variant="outline" data-send="" data-send-key="stop" data-stop-dispatch={model.target.dispatchId} aria-disabled={why === undefined ? undefined : 'true'} title={why ?? `停止 ${model.target.label}`}
          style={why === undefined ? undefined : greyed} onClick={() => { if (why === undefined) report(api.stop(model.target.dispatchId)) }}>■ 停止</Button>
        {errorLine}
      </span>
    )
  }
  return (
    <span style={{ display: 'inline-flex', flexDirection: 'column', gap: 2 }}>
      <Menu
        open={menu} side="top" align="end" portal onClose={() => { setMenu(false) }}
        items={model.targets.map(t => ({
          id: t.dispatchId, disabled: t.disabledReason !== undefined,
          label: <span data-stop-option={t.dispatchId} title={t.disabledReason}>{t.label}{t.disabledReason !== undefined && <small style={{ display: 'block', color: T.tertiary }}>{t.disabledReason}</small>}</span>,
        }))}
        onSelect={id => { setMenu(false); report(api.stop(id)) }}
        anchor={<Button variant="outline" data-send="" data-send-key="stop_menu" aria-expanded={menu} title="选择要停止的成员" onClick={() => { setMenu(m => !m) }}>■ 停止</Button>}
      />
      {errorLine}
    </span>
  )
}
