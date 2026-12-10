/**
 * F020 T014（`FR-004`, `UX-001`, `AC-012`；基线 VS-56，交互稿 NT-07）—— `shell.overlay` 条目 `orkest-notify-toasts`：右下角页内提示栈。
 * 最旧在上、最多 3 条（模型 `toast-queue.ts`）；每条：种类图标 + 标题 + 提醒种类 · 摘要，整条可点（打开 + 标已读）、× 只关提示；
 * 已处理的改「已处理」样式；悬停暂停计时。显示后由这里回报 `ack(shown)`（挂载即显示）。shell.overlay 整层点击穿透，
 * 每条自己恢复 pointer events（样式里 `pointer-events: auto`）。
 *
 * 外观照基线稿自绘，不用 dsh `Toast` 原语：它是点击穿透、单行、深色的顶部横幅，装不下可点、可关、两行字与已处理标记（交互稿 README）。
 * @module @qiaozhi/orkest-notify/client/toast-stack
 */
import { useEffect, useSyncExternalStore } from 'react'

import { COPY, codeLabelOf } from './copy.ts'
import type { NotifyController } from './controller.ts'
import { KindIcon } from './icons.tsx'
import { timerStateOf } from './toast-queue.ts'
import type { ToastItem } from './toast-queue.ts'
import { TOAST_CSS } from './styles.ts'

function Toast({ t, paused, notify }: { readonly t: ToastItem; readonly paused: boolean; readonly notify: NotifyController }) {
  useEffect(() => { notify.toastShown(t.id) }, [t.id, notify])
  const p = t.push
  return (
    <div className={`ntf-toast${t.handled ? ' handled' : ''}${t.leaving ? ' leaving' : ''}`} data-ntf-toast={t.id}
      data-ntf-toast-state={t.handled ? 'handled' : 'active'} data-ntf-toast-timer={timerStateOf(t, paused)} data-ntf-kind={p.kind}
      onMouseEnter={() => { notify.hoverToast(t.id, true) }} onMouseLeave={() => { notify.hoverToast(t.id, false) }}>
      <button type="button" className="ntf-toast-main" data-ntf-toast-open={t.id} onClick={() => { notify.clickToast(t.id) }}>
        <KindIcon kind={p.kind} />
        <span className="ntf-toast-body">
          <b>{p.title}</b>
          <span><span className="ntf-code">{codeLabelOf(p.code)}</span>{p.summary.length > 0 ? ` · ${p.summary}` : ''}</span>
        </span>
      </button>
      {t.handled && <span className="ntf-toast-done" data-ntf-toast-handled="">{COPY.toastHandled}</span>}
      <button type="button" className="ntf-toast-close" aria-label={COPY.toastClose} title={COPY.toastClose} data-ntf-toast-close={t.id}
        onClick={() => { notify.dismissToast(t.id) }}>×</button>
    </div>
  )
}

export function ToastOverlay({ notify }: { readonly notify: NotifyController }) {
  const view = useSyncExternalStore(notify.toasts.subscribe, notify.toasts.get)
  const panel = useSyncExternalStore(notify.panel.subscribe, notify.panel.get)
  const items = view.state.items
  if (items.length === 0 && panel.notice === undefined) return null
  return (
    <>
      <style>{TOAST_CSS}</style>
      <div className="ntf-toasts" role="region" aria-label={COPY.toastRegion} aria-live="polite" data-ntf-toasts={String(items.filter(t => !t.leaving).length)}>
        {items.map(t => <Toast key={t.id} t={t} paused={view.paused} notify={notify} />)}
        {panel.notice !== undefined && <p className="ntf-toast-notice" role="status" data-ntf-notice="">{panel.notice}</p>}
      </div>
    </>
  )
}
