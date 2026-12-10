/**
 * 通知的线性图标（取自基线稿 `components.js` 的「通知」一族）：铃铛 + 四个通知类型各一个形状——种类不靠颜色区分（UX-003）。
 * @module @qiaozhi/orkest-notify/client/icons
 */
import type { NotifyKind } from '../types.ts'

const PATHS: Readonly<Record<'bell' | NotifyKind, readonly string[]>> = {
  bell: ['M6 10a6 6 0 0 1 12 0v4l1.6 3H4.4L6 14z', 'M10 20a2 2 0 0 0 4 0'],
  approval: ['M12 3 19 6v5c0 4.4-2.9 8.2-7 10-4.1-1.8-7-5.6-7-10V6z', 'm9 12 2 2 4-4'],
  decide: ['M12 3v18', 'M5 6h11l3 2.5-3 2.5H5z', 'M19 13H8l-3 2.5L8 18h11z'],
  verify: ['M9 4h6v3H9z', 'M9 5.5H6V20h12V5.5h-3', 'm9 13.5 2 2 4-4'],
  problem: ['M12 4 3 20h18z', 'M12 10v4', 'M12 17h.01'],
}

export function Icon({ name, className = 'ntf-icon' }: { readonly name: 'bell' | NotifyKind; readonly className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={className}>
      {(PATHS[name] ?? PATHS.decide).map(d => <path key={d} d={d} />)}
    </svg>
  )
}

/** 种类图标（四类四形状；颜色只作辅助）。 */
export function KindIcon({ kind }: { readonly kind: NotifyKind }) {
  return <span className={`ntf-kind-icon ${kind}`}><Icon name={kind} /></span>
}
