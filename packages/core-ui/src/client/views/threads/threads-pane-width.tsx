/**
 * BUG-20261012007 —— 会话面左栏（会话列表）与主界面之间的分隔线：拖动改宽、双击恢复默认、方向键微调，宽度记在本机。
 * 与任务面左栏同一套规则（BUG-20261004006 的 `pane-widths.ts` / `PaneSplitter`）：默认 258px、左栏最小 200px、主界面最小 480px；
 * 宽度单独记一份（会话面没有副栏，与任务面互不影响）。
 * @module @qiaozhi/orkest-core-ui/client/views/threads/threads-pane-width
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'

import { PaneSplitter } from '../pane-splitter.tsx'
import { DEFAULT_WIDTHS, dragLeft, effectiveWidths, MIN_WIDTHS, parseStoredWidths } from '../pane-widths.ts'
import { threadsSingleColumnOf } from './threads-model.ts'

/** 本机记忆的键（每个浏览器各一份；读写失败按默认宽度处理）。 */
export const THREADS_WIDTH_KEY = 'orkest.threadsPaneWidth.v1'

function readStored(): number {
  try { return parseStoredWidths(globalThis.localStorage?.getItem(THREADS_WIDTH_KEY)).left } catch { return DEFAULT_WIDTHS.left }
}

function writeStored(left: number): void {
  try { globalThis.localStorage?.setItem(THREADS_WIDTH_KEY, JSON.stringify({ left })) } catch { /* 记不住只影响下次打开的宽度 */ }
}

/**
 * 会话面左栏宽度。`ref` 挂在会话面根容器上（量总宽，窗口变窄时先压主界面、主界面到最小再压左栏）；
 * `splitter` 放在左栏与主界面之间。
 */
export function useThreadsPaneWidth(): { readonly ref: (el: HTMLDivElement | null) => void; readonly left: number; readonly total: number; readonly singleColumn: boolean; readonly splitter: ReactElement } {
  const [desired, setDesired] = useState(readStored)
  const [total, setTotal] = useState(0)
  const observer = useRef<ResizeObserver | undefined>(undefined)
  const ref = useCallback((el: HTMLDivElement | null) => {
    observer.current?.disconnect()
    observer.current = undefined
    if (el === null) return
    const initial = el.getBoundingClientRect().width
    if (initial > 0) setTotal(initial)
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(entries => { const w = entries[0]?.contentRect.width; if (w !== undefined) setTotal(w) })
    ro.observe(el)
    observer.current = ro
  }, [])
  const singleColumn = threadsSingleColumnOf(total)
  const left = total > 0 ? effectiveWidths({ left: desired, right: 0 }, total, false).left : desired
  const base = useRef(left)
  const commit = (next: number): void => { setDesired(next); writeStored(next) }
  const splitter = (
    <PaneSplitter which="left" label="会话列表宽度" value={left} min={MIN_WIDTHS.left} max={Math.max(MIN_WIDTHS.left, total - MIN_WIDTHS.center)}
      onStart={() => { base.current = left }} onMove={dx => { commit(dragLeft({ left: base.current, right: 0 }, dx, total || Infinity, 0).left) }}
      onReset={() => { commit(DEFAULT_WIDTHS.left) }} />
  )
  return { ref, left, total, singleColumn, splitter }
}

/** 窄窗单列抽屉打开时按 Esc 关闭。 */
export function useEscapeClose(active: boolean, onClose: () => void): void {
  useEffect(() => {
    if (!active) return undefined
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') onClose() }
    globalThis.document?.addEventListener('keydown', onKey)
    return () => { globalThis.document?.removeEventListener('keydown', onKey) }
  }, [active, onClose])
}
