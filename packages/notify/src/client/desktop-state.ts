/**
 * F020 T013（`NFR-005`, design §7）—— 本页的桌面通知能力，按浏览器实际提供判定，不按 UA 猜：
 * `Notification` 不存在 → `unsupported`；非安全上下文 → `insecure`；否则取 `Notification.permission`
 * （dsh 桌面版对通知权限由宿主直接放行时这里照实是 `granted`，DQ-002）。
 * @module @qiaozhi/orkest-notify/client/desktop-state
 */
import type { DesktopState } from '../types.ts'

/** 只用到的全局面（`globalThis` 即满足）。 */
export interface DesktopGlobals {
  readonly isSecureContext?: boolean
  readonly Notification?: { readonly permission: string }
}

export function desktopStateOf(g: DesktopGlobals): DesktopState {
  let ctor: DesktopGlobals['Notification']
  try { ctor = g.Notification } catch { return 'unsupported' }
  if (ctor === undefined || ctor === null) return 'unsupported'
  if (g.isSecureContext === false) return 'insecure'
  const p = ctor.permission
  return p === 'granted' || p === 'denied' ? p : 'default'
}
