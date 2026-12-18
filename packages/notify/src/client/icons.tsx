/**
 * 通知的线性图标（取自基线稿 `components.js` 的「通知」一族）：铃铛 + 四个通知类型各一个形状——种类不靠颜色区分（UX-003）。
 * @module @qiaozhi/orkest-notify/client/icons
 */
import type { NotifyKind } from '../types.ts'

type IconName = 'bell' | 'gear' | 'close' | 'check' | 'chat' | NotifyKind
const PATHS: Readonly<Record<IconName, readonly string[]>> = {
  gear: ['M10 2h4l.7 2.7 2 .9 2.7-1 2 3.5L19.5 10v4l1.9 1.9-2 3.5-2.7-1-2 .9L14 22h-4l-.7-2.7-2-.9-2.7 1-2-3.5L4.5 14v-4L2.6 8.1l2-3.5 2.7 1 2-.9zM15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0'],
  check: ['m4 12 5 5L20 6'],
  close: ['M6 6l12 12m0-12L6 18'],
  bell: ['M4 17c3-4 1-6 2-10a6.3 6.3 0 0 1 12 0c1 4-1 6 2 10zM10 20q2 3 4 0'],
  approval: ['M12 2 4 5v6q0 7 8 11 8-4 8-11V5L12 2Zm-4 10 3 3 5-6'],
  chat: ['M21 11.5a9 9 0 0 1-13.4 8L3 21l1.4-4.5A9 9 0 1 1 21 11.5ZM8 10h8m-8 4h5'],
  decide: ['M12 3v18', 'M5 6h11l3 2.5-3 2.5H5z', 'M19 13H8l-3 2.5L8 18h11z'],
  verify: ['M9 4h6v3H9z', 'M9 5.5H6V20h12V5.5h-3', 'm9 13.5 2 2 4-4'],
  problem: ['M12 4 3 20h18z', 'M12 10v4', 'M12 17h.01'],
}

export function Icon({ name, className = 'ntf-icon' }: { readonly name: IconName; readonly className?: string }) {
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
