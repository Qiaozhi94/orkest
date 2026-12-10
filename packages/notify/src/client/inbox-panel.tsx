/**
 * F020 T016（`FR-006`, `FR-008`, `UX-002`, `UX-003`, `AC-006`, `AC-008`；基线 VS-55，交互稿 NT-02～NT-05）—— `shell.overlay` 条目
 * `orkest-notify-inbox`：收件箱弹层，贴竖栏入口右侧、底边对齐竖栏底部。标题 + 未读数、渠道状态行（含「允许桌面通知」，授权只在
 * 这次点击里发起）、列表或三态（读取中骨架 / 暂无通知 / 读取失败 + 重试）、底部「全部标为已读」。点一条 = 关闭弹层、打开目标
 * 并标已读；Esc、点弹层外面、再点入口都关闭。shell.overlay 整层点击穿透，弹层自己恢复 pointer events（样式里 `pointer-events: auto`）。
 * 排版只按 `inbox-model.ts` 的结果。
 * @module @qiaozhi/orkest-notify/client/inbox-panel
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'

import { COPY } from './copy.ts'
import type { NotifyController } from './controller.ts'
import { KindIcon } from './icons.tsx'
import { inboxPanelOf } from './inbox-model.ts'
import type { ChannelLine, InboxPanel as PanelView, InboxRow } from './inbox-model.ts'
import { INBOX_CSS } from './styles.ts'

const RAIL_FALLBACK_LEFT = 64

function Channel({ line, notify }: { readonly line: ChannelLine; readonly notify: NotifyController }) {
  const tone = line.state === 'granted' ? ' ok' : line.state === 'default' ? ' ask' : ' down'
  return (
    <p className={`ntf-channel${tone}`} role="status" data-ntf-channel={line.state}>
      <span>{line.text}</span>
      {line.canAllow && <button type="button" className="ntf-btn primary" data-ntf-allow="" onClick={() => { void notify.allowDesktop() }}>{COPY.channel.allow}</button>}
      {line.inAppOff !== undefined && <span data-ntf-inapp-off="">{line.inAppOff}</span>}
    </p>
  )
}

function Row({ row, notify }: { readonly row: InboxRow; readonly notify: NotifyController }) {
  return (
    <div className={`ntf-row${row.unread ? ' unread' : ''}${row.needs ? ' needs' : ''}`} role="listitem" title={row.why}
      data-ntf-row={row.id} data-ntf-read={String(!row.unread)} data-ntf-needs={String(row.needs)} data-ntf-delivery={row.delivery} data-ntf-kind={row.kind}>
      <button type="button" className="ntf-row-main" data-ntf-open={row.id} onClick={() => { void notify.openTarget(row.target, [row.id]) }}>
        <i className="ntf-dot" aria-hidden="true" />
        <KindIcon kind={row.kind} />
        <span className="ntf-row-body">
          <span className="ntf-row-title">
            {row.unread && <span className="ntf-sr">{`${COPY.unreadMark} · `}</span>}
            <b>{row.title}</b>
            <time>{row.time}</time>
          </span>
          <span className="ntf-row-meta"><span className="ntf-code" data-ntf-code={row.code}>{row.codeLabel}</span>{row.summary.length > 0 ? ` · ${row.summary}` : ''}</span>
          <span className="ntf-why" data-ntf-why={row.delivery}>{row.why}</span>
        </span>
      </button>
      <span className="ntf-row-side">
        {row.needsText !== undefined && <span className="ntf-tag" data-ntf-needs-tag="">{row.needsText}</span>}
        {row.unread && <button type="button" className="ntf-mark" data-ntf-mark={row.id} onClick={() => { notify.markOne(row.id) }}>{COPY.markOne}</button>}
      </span>
    </div>
  )
}

function Body({ view, notify }: { readonly view: PanelView; readonly notify: NotifyController }) {
  if (view.state === 'loading') {
    return (
      <div className="ntf-state" aria-busy="true" aria-label={COPY.loading} data-ntf-state="loading">
        {[0, 1, 2].map(i => <span key={i} className="ntf-sk"><i /><b /><b /></span>)}
      </div>
    )
  }
  if (view.state === 'error') {
    return (
      <div className="ntf-state" role="alert" data-ntf-state="error">
        <p style={{ margin: 0 }}>{view.errorText}</p>
        <div><button type="button" className="ntf-btn" data-ntf-retry="" onClick={() => { notify.retryInbox() }}>{COPY.retry}</button></div>
      </div>
    )
  }
  if (view.state === 'empty') return <p className="ntf-empty" data-ntf-state="empty">{view.emptyText}</p>
  return <div className="ntf-list" role="list" data-ntf-state="ready">{view.rows.map(r => <Row key={r.id} row={r} notify={notify} />)}</div>
}

/** 弹层开着时每分钟刷新相对时间。 */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return undefined
    setNow(Date.now())
    const timer = setInterval(() => { setNow(Date.now()) }, 60_000)
    return () => { clearInterval(timer) }
  }, [active])
  return now
}

export function InboxOverlay({ notify }: { readonly notify: NotifyController }) {
  const stream = useSyncExternalStore(notify.inbox.subscribe, notify.inbox.get)
  const panel = useSyncExternalStore(notify.panel.subscribe, notify.panel.get)
  const ref = useRef<HTMLElement>(null)
  const now = useNow(panel.open)
  useEffect(() => {
    if (!panel.open) return undefined
    ref.current?.focus()
    const onDown = (event: PointerEvent): void => {
      const target = event.target as Element | null
      if (target === null || ref.current?.contains(target) === true || target.closest('[data-ntf-bell]') !== null) return
      notify.closePanel()
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      notify.closePanel()
      globalThis.document.querySelector<HTMLElement>('[data-ntf-bell]')?.focus()
    }
    globalThis.document.addEventListener('pointerdown', onDown, true)
    globalThis.document.addEventListener('keydown', onKey)
    return () => {
      globalThis.document.removeEventListener('pointerdown', onDown, true)
      globalThis.document.removeEventListener('keydown', onKey)
    }
  }, [panel.open, notify])
  if (!panel.open) return null
  // 渠道状态行优先取本页实时能力；`panel.revision` 在授权 / 焦点变化时递增，触发这里重读。
  const view = inboxPanelOf(stream, { now, localDesktop: notify.reporter.snapshot().desktop })
  return (
    <>
      <style>{INBOX_CSS}</style>
      <section ref={ref} className="ntf-inbox" role="dialog" aria-label={COPY.title} tabIndex={-1} data-ntf-inbox={view.state} data-ntf-revision={panel.revision}
        style={{ left: panel.left ?? RAIL_FALLBACK_LEFT }}>
        <header className="ntf-inbox-head">
          <strong>{COPY.title}</strong>
          <small data-ntf-unread-count={String(view.unreadCount)}>{view.unreadText}</small>
        </header>
        <Channel line={view.channel} notify={notify} />
        {view.coreNotice !== undefined && <p className="ntf-notice" role="status" data-ntf-core="not_ready">{view.coreNotice}</p>}
        <Body view={view} notify={notify} />
        <footer className="ntf-inbox-foot">
          <button type="button" className="ntf-btn" aria-disabled={view.canMarkAll ? undefined : 'true'} title={view.canMarkAll ? '' : COPY.markAllNone}
            data-ntf-mark-all="" onClick={() => { if (view.canMarkAll) notify.markAll() }}>{COPY.markAll}</button>
        </footer>
      </section>
    </>
  )
}
