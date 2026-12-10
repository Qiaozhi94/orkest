/**
 * BUG-20261017016：时间线的阅读辅助（判定见 timeline-follow-model.ts）。
 * - `MessageBody`：长消息默认折叠，可展开 / 收起。
 * - `useFollowBottom`：用户停在底部附近时，新内容（成员输出、审批卡）出现自动滚到底。
 * - `PendingJump`：待审批 / 待回答在视口外时，底部浮出「有 N 项待你处理 ↓」，点一下跳过去。
 * @module @qiaozhi/orkest-core-ui/client/views/timeline-follow
 */
import { useEffect, useRef, useState } from 'react'
import type { CSSProperties, RefObject } from 'react'

import { COLLAPSE_LINES, isLongMessage, isNearBottom, offscreenOf, PENDING_SELECTOR, pendingJumpText } from './timeline-follow-model.ts'
import { T } from './styles.ts'

/** 最近的纵向滚动容器。 */
function scrollParentOf(el: HTMLElement | null): HTMLElement | null {
  for (let p = el?.parentElement ?? null; p !== null; p = p.parentElement) {
    const y = getComputedStyle(p).overflowY
    if (y === 'auto' || y === 'scroll') return p
  }
  return null
}

export function MessageBody({ body, style }: { body: string; style: CSSProperties }) {
  const [open, setOpen] = useState(false)
  if (!isLongMessage(body)) return <div style={style}>{body}</div>
  return (
    <div style={style} data-message-long={open ? 'open' : 'collapsed'}>
      <div style={open ? undefined : { maxHeight: `${String(COLLAPSE_LINES * 1.6)}em`, overflow: 'hidden', lineHeight: 1.6 }}>{body}</div>
      <button type="button" data-message-expand="" onClick={() => { setOpen(!open) }}
        style={{ marginTop: 4, padding: 0, border: 'none', background: 'transparent', color: T.brand, font: 'inherit', fontSize: 12, cursor: 'pointer' }}>
        {open ? '收起' : '展开全文'}
      </button>
    </div>
  )
}

/** 挂在时间线根节点上：内容变高时，若用户原本在底部附近，就跟到底。 */
export function useFollowBottom(rootRef: RefObject<HTMLElement | null>, mounted: boolean): void {
  const atBottom = useRef(true)
  useEffect(() => {
    const root = rootRef.current
    const scroller = scrollParentOf(root)
    if (root === null || scroller === null) return undefined
    const onScroll = (): void => { atBottom.current = isNearBottom(scroller) }
    const ro = new ResizeObserver(() => { if (atBottom.current) scroller.scrollTop = scroller.scrollHeight })
    scroller.addEventListener('scroll', onScroll, { passive: true })
    ro.observe(root)
    return () => { scroller.removeEventListener('scroll', onScroll); ro.disconnect() }
  }, [rootRef, mounted])
}

export function PendingJump({ rootRef }: { rootRef: RefObject<HTMLElement | null> }) {
  const [count, setCount] = useState(0)
  useEffect(() => {
    const root = rootRef.current
    const scroller = scrollParentOf(root)
    if (root === null || scroller === null) return undefined
    const tick = (): void => {
      const view = scroller.getBoundingClientRect()
      const items = Array.from(root.querySelectorAll(PENDING_SELECTOR)).map(e => e.getBoundingClientRect())
      setCount(offscreenOf(items, view).length)
    }
    tick()
    const timer = setInterval(tick, 1000)
    scroller.addEventListener('scroll', tick, { passive: true })
    return () => { clearInterval(timer); scroller.removeEventListener('scroll', tick) }
  }, [rootRef])
  if (count === 0) return null
  const jump = (): void => {
    const root = rootRef.current
    const scroller = scrollParentOf(root)
    if (root === null || scroller === null) return
    const view = scroller.getBoundingClientRect()
    const els = Array.from(root.querySelectorAll(PENDING_SELECTOR))
    const first = offscreenOf(els.map(e => e.getBoundingClientRect()), view)[0]
    if (first !== undefined) els[first]?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }
  return (
    <div style={{ position: 'sticky', bottom: 8, display: 'flex', justifyContent: 'center', pointerEvents: 'none', zIndex: 2 }}>
      <button type="button" data-pending-jump={count} onClick={jump}
        style={{ pointerEvents: 'auto', padding: '4px 12px', borderRadius: 14, border: `1px solid ${T.warnLabel}`, background: T.bg, color: T.warnLabel, font: 'inherit', fontSize: 12, cursor: 'pointer', boxShadow: '0 2px 8px rgba(0,0,0,.12)' }}>
        {pendingJumpText(count)}
      </button>
    </div>
  )
}
