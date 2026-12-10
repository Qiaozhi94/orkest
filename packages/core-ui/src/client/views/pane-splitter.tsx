/**
 * BUG-20261004006 — 三栏之间的分隔线：拖动改宽、双击恢复默认、聚焦后方向键微调。
 * 叠在两栏的边框上（左右负外边距抵消自身宽度），不占布局宽度；宽度计算全在 `pane-widths.ts`。
 * @module @qiaozhi/orkest-core-ui/client/views/pane-splitter
 */
import { useRef, useState } from 'react'

import { KEY_STEP } from './pane-widths.ts'
import { T } from './styles.ts'

const HIT = 6

export function PaneSplitter(props: {
  /** 分隔线位置：`left` 在任务列表与会话之间，`right` 在会话与副栏之间。 */
  readonly which: 'left' | 'right'
  readonly label: string
  readonly value: number
  readonly min: number
  readonly max: number
  /** 按下时登记起点宽度（之后的位移都相对它）。 */
  readonly onStart: () => void
  /** 相对按下点的水平位移（向右为正）。 */
  readonly onMove: (dx: number) => void
  readonly onReset: () => void
}) {
  const start = useRef<number | undefined>(undefined)
  const [active, setActive] = useState(false)
  return (
    <div
      role="separator" aria-orientation="vertical" aria-label={props.label} aria-valuenow={props.value} aria-valuemin={props.min} aria-valuemax={props.max}
      tabIndex={0} title={props.label} data-pane-splitter={props.which}
      style={{ flex: `0 0 ${HIT}px`, width: HIT, margin: `0 -${HIT / 2}px`, zIndex: 1, alignSelf: 'stretch', cursor: 'col-resize', touchAction: 'none', background: active ? T.brand : 'transparent', opacity: active ? 0.5 : 1 }}
      onPointerDown={e => {
        if (e.button !== 0) return
        e.preventDefault()
        e.currentTarget.setPointerCapture(e.pointerId)
        start.current = e.clientX
        setActive(true)
        props.onStart()
      }}
      onPointerMove={e => { if (start.current !== undefined) props.onMove(e.clientX - start.current) }}
      onPointerUp={e => { start.current = undefined; setActive(false); e.currentTarget.releasePointerCapture(e.pointerId) }}
      onPointerCancel={() => { start.current = undefined; setActive(false) }}
      onDoubleClick={props.onReset}
      onKeyDown={e => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
        e.preventDefault()
        props.onStart()
        props.onMove(e.key === 'ArrowRight' ? KEY_STEP : -KEY_STEP)
      }}
      onMouseEnter={() => { if (start.current === undefined) setActive(true) }}
      onMouseLeave={() => { if (start.current === undefined) setActive(false) }}
    />
  )
}
