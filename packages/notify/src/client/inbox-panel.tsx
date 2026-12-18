/**
 * F020 T016（`FR-006`, `FR-008`, `UX-002`, `UX-003`, `AC-006`, `AC-008`；基线 VS-55，交互稿 NT-02～NT-05）—— `shell.overlay` 条目
 * `orkest-notify-inbox`：收件箱弹层，贴竖栏入口右侧、底边对齐竖栏底部。标题 + 未读数、渠道状态行（含「允许桌面通知」，授权只在
 * 这次点击里发起）、列表或三态（读取中骨架 / 暂无通知 / 读取失败 + 重试）、顶栏「全部标为已读」和全部 / 未读 / 待处理筛选。点一条 = 关闭弹层、打开目标
 * 并标已读；Esc、点弹层外面、再点入口都关闭。shell.overlay 整层点击穿透，弹层自己恢复 pointer events（样式里 `pointer-events: auto`）。
 * 排版只按 `inbox-model.ts` 的结果。
 * @module @qiaozhi/orkest-notify/client/inbox-panel
 */
import { Fragment, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'

import { COPY } from './copy.ts'
import type { NotifyController } from './controller.ts'
import { Icon } from './icons.tsx'
import { inboxPanelOf } from './inbox-model.ts'
import type { ChannelLine, InboxPanel as PanelView, InboxRow } from './inbox-model.ts'
import { INBOX_CSS } from './styles.ts'

declare const __ORKEST_NOTICE_CSS__: string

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
  const title = row.summary || row.title
  const targets = row.requests?.length ? row.requests : [undefined]
  // 一条历史通知可以指向多项请求，未读和标记操作仍属于整条通知。
  return (
    <div role="listitem" data-ntf-row={row.id} data-ntf-read={String(!row.unread)} data-ntf-needs={String(row.needs)}
      data-ntf-delivery={row.delivery} data-ntf-kind={row.kind}>
      {targets.map((req, index) => {
        const approval = req ? req.kind === 'approval' : row.kind === 'approval'
        const tone = row.needs ? (approval ? 'amber' : 'blue') : ''
        const target = req ? { ...row.target, requestId: req.requestId, executionId: req.executionId, requestKind: req.kind } : row.target
        const label = req ? (req.kind === 'approval' ? '审批' : '提问') : row.codeLabel
        const heading = targets.length > 1 ? `${title}（${label} ${index + 1}）` : title
        return (
          <article key={req ? JSON.stringify([req.kind, req.executionId, req.requestId]) : row.id}
            className={row.unread ? 'notice-row unseen' : 'notice-row'} title={row.why}>
            <button type="button" className="notice-main" data-ntf-open={targets.length === 1 ? row.id : undefined}
              data-notify-request={req?.requestId} onClick={() => { void notify.openTarget(target, [row.id]) }}>
              <span className={`badge ${tone}`}><Icon name={req?.kind === 'input' ? 'chat' : row.kind} /></span>
              <span className="notice-copy">
                <span className="line">
                  {row.unread && <span className="ntf-sr">{COPY.unreadMark}</span>}
                  <span className={`tag ${tone}`} data-ntf-code={row.code} data-ntf-needs-tag={row.needs ? '' : undefined}>
                    {row.needsText && `${row.needsText} · `}{row.codeLabel}
                  </span>
                  <time>{row.time}</time>
                </span>
                <strong>{heading}</strong>
                {row.summary && row.summary !== row.title && <small>{row.title}</small>}
                <small className="ntf-why" data-ntf-why={row.delivery}>{row.why}</small>
              </span>
            </button>
            {row.unread && index === 0 && <button type="button" className="read-one" data-ntf-mark={row.id}
              aria-label={`${COPY.markOne} · ${title}`} title={COPY.markOne} onClick={() => { notify.markOne(row.id) }}><Icon name="check" /></button>}
          </article>
        )
      })}
    </div>
  )
}

type Filter = 'all' | 'unread' | 'needs'

function Body({ view, notify, filter }: { readonly view: PanelView; readonly notify: NotifyController; readonly filter: Filter }) {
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
  const rows = filter === 'all' ? view.rows : view.rows.filter(row => row[filter])
  if (rows.length === 0) return <p className="ntf-empty" role="status">{filter === 'unread' ? '暂无未读通知' : '暂无待处理通知'}</p>
  return <div key={filter} className="notice-feed" role="list" data-ntf-state="ready">
    {rows.map((r, i) => <Fragment key={r.id}>
      {rows[i - 1]?.day !== r.day && <h3>{r.day}</h3>}
      <Row row={r} notify={notify} />
    </Fragment>)}
  </div>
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
  const [filter, setFilter] = useState<Filter>('all')
  // 对齐 v2.0 inbox.js 的 positionInbox。竖栏留有内边距，按钮右边界并不是竖栏边界。
  useLayoutEffect(() => {
    const box = ref.current
    if (!panel.open || !box) return
    const bell = document.querySelector<HTMLElement>('[data-ntf-bell][aria-expanded="true"]')
    const rail = bell?.closest('nav')
    const place = () => {
      const rect = bell?.getBoundingClientRect()
      const edge = rail?.getBoundingClientRect()
      let bottom = innerHeight - 12
      let left = panel.left ?? RAIL_FALLBACK_LEFT
      if (rect && rect.width > 0 && edge) {
        bottom = rect.bottom > edge.top && rect.top < edge.bottom ? rect.bottom : edge.bottom - 10
        left = edge.right + 8
      }
      const gap = Math.max(10, Math.min(innerHeight - bottom, innerHeight * 0.3 - 10))
      box.style.setProperty('--anchor-left', `${Math.min(left, Math.max(10, innerWidth - 250))}px`)
      box.style.setProperty('--anchor-gap', `${gap}px`)
    }
    place()
    const observer = new ResizeObserver(place)
    if (rail) observer.observe(rail)
    if (bell) observer.observe(bell)
    window.addEventListener('resize', place)
    rail?.addEventListener('scroll', place)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', place)
      rail?.removeEventListener('scroll', place)
    }
  }, [panel.open, panel.left])
  useEffect(() => {
    if (!panel.open) { setFilter('all'); return undefined }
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
      <style>{INBOX_CSS}{__ORKEST_NOTICE_CSS__}</style>
      <section ref={ref} className="ntf-inbox" role="dialog" aria-label={COPY.title} tabIndex={-1} data-ntf-inbox={view.state} data-ntf-revision={panel.revision}>
        <header>
          <div className="line ntf-inbox-head">
          <h2>{COPY.title}</h2>
          <small data-ntf-unread-count={String(view.unreadCount)}>{view.unreadText}</small>
          <button type="button" className="ntf-btn" aria-disabled={view.canMarkAll ? undefined : 'true'} title={view.canMarkAll ? '' : COPY.markAllNone}
            data-ntf-mark-all="" onClick={() => { if (view.canMarkAll) notify.markAll() }}><Icon name="check" />{COPY.markAll}</button>
          <button type="button" className="ntf-close" aria-label="通知设置" data-ntf-settings=""
            disabled={!document.querySelector('[data-rail-settings] button')} onClick={() => {
              notify.closePanel()
              document.dispatchEvent(new CustomEvent('orkest:open-notify-settings'))
            }}><Icon name="gear" /></button>
          <button type="button" className="ntf-close" aria-label="关闭通知" onClick={() => {
            notify.closePanel()
            document.querySelector<HTMLElement>('[data-ntf-bell]')?.focus()
          }}><Icon name="close" /></button>
          </div>
          <div role="group" aria-label="筛选通知" className="tabs ntf-filters">
          {(['all', 'unread', 'needs'] as const).map(key => (
            <button type="button" key={key} data-ntf-filter={key} aria-pressed={filter === key} onClick={() => { setFilter(key) }}>
              {key === 'all' ? '全部' : key === 'unread' ? `未读 ${view.unreadCount}` : `待处理 ${view.rows.filter(row => row.needs).length}`}
            </button>
          ))}
          </div>
        </header>
        {view.coreNotice !== undefined && <p className="ntf-notice" role="status" data-ntf-core="not_ready">{view.coreNotice}</p>}
        <Body view={view} notify={notify} filter={filter} />
        <footer className="ntf-inbox-foot">
          <Channel line={view.channel} notify={notify} />
        </footer>
      </section>
    </>
  )
}
