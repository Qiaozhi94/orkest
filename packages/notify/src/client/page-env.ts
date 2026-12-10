/**
 * F020 T013 的浏览器接线：在场读数取自 `document` / `window` / `Notification` 与 Core 的 `orkestWorkbench.current`；
 * 用户操作（指针、键盘、滚轮、触摸）与状态变化（可见性、窗口焦点、通知授权）的事件监听。模型在 `presence-reporter.ts`。
 * @module @qiaozhi/orkest-notify/client/page-env
 */
import type { OrkestWorkbench } from '@qiaozhi/orkest-contracts/client'

import { desktopStateOf } from './desktop-state.ts'
import type { PresenceEnv } from './presence-reporter.ts'

/** 用户操作：任一发生即记一次活动（节流在上报器里）。 */
const ACTIVITY_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'] as const

export function browserPresenceEnv(workbench: () => OrkestWorkbench | undefined): PresenceEnv {
  return {
    visible: () => globalThis.document?.visibilityState === 'visible',
    hasFocus: () => globalThis.document?.hasFocus() === true,
    desktop: () => desktopStateOf(globalThis as never),
    viewing: () => {
      const current = workbench()?.current.getSnapshot()
      return current?.active === true && current.roomId !== undefined ? { roomId: current.roomId } : undefined
    },
  }
}

/** 挂上页面事件；返回撤销函数。`change` = 可能改变在场状态的事件（可见性、焦点、授权）。 */
export function watchPage(handlers: { readonly activity: () => void; readonly change: () => void }): () => void {
  const win = globalThis as unknown as Window
  const doc = globalThis.document as Document | undefined
  if (doc === undefined || typeof win.addEventListener !== 'function') return () => undefined
  const opts = { capture: true, passive: true } as const
  for (const type of ACTIVITY_EVENTS) win.addEventListener(type, handlers.activity, opts)
  doc.addEventListener('visibilitychange', handlers.change)
  win.addEventListener('focus', handlers.change)
  win.addEventListener('blur', handlers.change)
  // 授权在浏览器设置里被改时（不经本页的按钮），Permissions API 有 change 事件；不支持就只靠心跳与焦点变化时的重读。
  let permission: PermissionStatus | undefined
  let disposed = false
  try {
    void globalThis.navigator?.permissions?.query({ name: 'notifications' as PermissionName }).then(status => {
      if (disposed) return
      permission = status
      status.addEventListener('change', handlers.change)
    }, () => undefined)
  } catch { /* 不支持 */ }
  return () => {
    disposed = true
    for (const type of ACTIVITY_EVENTS) win.removeEventListener(type, handlers.activity, opts)
    doc.removeEventListener('visibilitychange', handlers.change)
    win.removeEventListener('focus', handlers.change)
    win.removeEventListener('blur', handlers.change)
    permission?.removeEventListener('change', handlers.change)
  }
}

/** 「允许桌面通知」：只能在用户手势里调用（FR-008）。拒绝 / 不支持都只是让状态行照实显示。 */
export async function requestDesktopPermission(): Promise<void> {
  const N = (globalThis as { Notification?: { requestPermission?: () => Promise<string> } }).Notification
  if (N?.requestPermission === undefined) return
  try { await N.requestPermission() } catch { /* 状态行按 permission 照实显示 */ }
}
