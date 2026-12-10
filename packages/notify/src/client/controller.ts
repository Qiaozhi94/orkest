/**
 * F020 浏览器半边的装配（T013～T016）：一个页面一份控制器，把 Remote、在场上报器、提示栈、桌面通知器与收件箱串起来，
 * 界面组件（竖栏入口、收件箱弹层、提示栈）只订阅这里的可观察值、调这里的动作。
 *
 * - Remote 就绪后开投递流与收件箱流（各自保活重开，取消信号随卸载传下去，#25）；**每次打开投递流后立即上报一次在场**。
 * - 投递：页内 → 提示栈（组件显示后 `ack(shown)`）；桌面 → 桌面通知器（构造失败 `ack(failed)` + 本页报 `unsupported`，不改投）。
 * - 收件箱流的每一项同时更新提示栈的「已处理」。
 * - 点击（提示 / 收件箱）→ `orkestWorkbench.open(target)` → `markRead(ids, 'open')`；`open` 缺席（Core 浏览器端未装）时只标已读。
 * - 提示计时：有提示时每 250ms 推进一次；页面闲置（3 分钟无操作）或不可见时暂停。
 * @module @qiaozhi/orkest-notify/client/controller
 */
import type { OrkestWorkbench } from '@qiaozhi/orkest-contracts/client'

import type { DeliveryPush, NotifyTarget } from '../types.ts'
import type { NotifyApi } from './api.ts'
import { cell } from './cell.ts'
import type { Cell } from './cell.ts'
import type { Clock } from './clock.ts'
import { openNoticeOf } from './copy.ts'
import { createDesktopNotifier } from './desktop-notifier.ts'
import type { NotificationCtor } from './desktop-notifier.ts'
import type { InboxStream } from './inbox-model.ts'
import { browserPresenceEnv, requestDesktopPermission, watchPage } from './page-env.ts'
import { createPresenceReporter, newPageId } from './presence-reporter.ts'
import type { PresenceReporter } from './presence-reporter.ts'
import { runStreamLoop } from './stream-loop.ts'
import { addToast, applyInbox, dismissToast, emptyToasts, hoverToast, isIdle, tickToasts } from './toast-queue.ts'
import type { ToastState } from './toast-queue.ts'

export const TOAST_TICK_MS = 250
const NOTICE_MS = 4000

export interface ToastView {
  readonly state: ToastState
  /** 页面闲置或不可见：提示不计时。 */
  readonly paused: boolean
}

export interface PanelState {
  readonly open: boolean
  /** 弹层左缘（贴竖栏入口右侧）。 */
  readonly left?: number
  /** 一次性提示（打开目标只读 / 没找到）。 */
  readonly notice?: string
  /** 本页桌面能力变化时递增（状态行重读）。 */
  readonly revision: number
}

export interface NotifyController {
  readonly inbox: Cell<InboxStream>
  readonly toasts: Cell<ToastView>
  readonly panel: Cell<PanelState>
  readonly reporter: PresenceReporter
  setApi(api: NotifyApi | undefined): void
  setWorkbench(workbench: OrkestWorkbench | undefined): void
  togglePanel(anchorRight?: number): void
  closePanel(): void
  openTarget(target: NotifyTarget, ids: readonly string[]): Promise<void>
  markOne(id: string): void
  markAll(): void
  retryInbox(): void
  allowDesktop(): Promise<void>
  toastShown(id: string): void
  hoverToast(id: string, hovered: boolean): void
  dismissToast(id: string): void
  clickToast(id: string): void
  dispose(): void
}

const quiet = (p: Promise<unknown> | undefined): void => { p?.catch(() => undefined) }

export function createNotifyController(clock: Clock): NotifyController {
  const pageId = newPageId()
  let api: NotifyApi | undefined
  let workbench: OrkestWorkbench | undefined
  let deliveryStream: AbortController | undefined
  let inboxStream: AbortController | undefined
  let offWorkbench: (() => void) | undefined
  let tickTimer: unknown
  let lastTick = clock.now()
  let noticeTimer: unknown
  const acked = new Set<string>()
  const inbox = cell<InboxStream>({ status: 'loading' })
  const toasts = cell<ToastView>({ state: emptyToasts(), paused: false })
  const panel = cell<PanelState>({ open: false, revision: 0 })

  const reporter = createPresenceReporter({ pageId, env: browserPresenceEnv(() => workbench), clock, send: r => api?.presence(r) })
  const bumpPanel = (): void => { panel.update(p => ({ ...p, revision: p.revision + 1 })) }
  const pausedNow = (): boolean => isIdle(clock.now(), reporter.lastActivityAt()) || globalThis.document?.visibilityState === 'hidden'

  const tick = (): void => {
    tickTimer = undefined
    const now = clock.now()
    const paused = pausedNow()
    const view = toasts.get()
    const state = tickToasts(view.state, now - lastTick, { paused })
    lastTick = now
    if (state !== view.state || paused !== view.paused) toasts.set({ state, paused })
    if (state.items.length > 0) tickTimer = clock.setTimeout(tick, TOAST_TICK_MS)
  }
  const ensureTicking = (): void => {
    if (tickTimer !== undefined) return
    lastTick = clock.now()
    tickTimer = clock.setTimeout(tick, TOAST_TICK_MS)
  }
  const setToasts = (fn: (s: ToastState) => ToastState): void => {
    const view = toasts.get()
    const state = fn(view.state)
    if (state === view.state) return
    toasts.set({ ...view, state })
    if (state.items.length > 0) ensureTicking()
  }

  const showNotice = (text: string | undefined): void => {
    if (noticeTimer !== undefined) clock.clearTimeout(noticeTimer)
    noticeTimer = undefined
    panel.update(p => {
      const { notice: _drop, ...rest } = p
      return text === undefined ? rest : { ...rest, notice: text }
    })
    if (text !== undefined) noticeTimer = clock.setTimeout(() => { noticeTimer = undefined; showNotice(undefined) }, NOTICE_MS)
  }

  const markRead = async (ids: readonly string[], via: 'open' | 'mark'): Promise<void> => {
    if (ids.length > 0) await api?.markRead(ids, via)
  }
  const openTarget = async (target: NotifyTarget, ids: readonly string[]): Promise<void> => {
    try {
      const result = await workbench?.open(target)
      if (result !== undefined) showNotice(openNoticeOf(result))
    } catch { /* 打开失败也标已读：用户已点开它（FR-005） */ }
    await markRead(ids, 'open')
  }

  const desktop = createDesktopNotifier({
    ctor: () => (globalThis as { Notification?: NotificationCtor }).Notification,
    focus: () => { globalThis.focus?.() },
    open: async target => {
      const result = await workbench?.open(target)
      if (result !== undefined) showNotice(openNoticeOf(result))
      return result
    },
    markRead: (ids, via) => markRead(ids, via),
    ack: async (id, result, reason) => api?.ack(id, result, reason),
    onUnsupported: () => { reporter.markDesktopUnsupported(); bumpPanel() },
  })

  const onDelivery = (push: DeliveryPush): void => {
    if (push.channel === 'desktop') { desktop.show(push); return }
    setToasts(s => addToast(s, push))
  }

  const openInbox = (): void => {
    inboxStream?.abort()
    inboxStream = undefined
    const current = api
    if (current === undefined) return
    const ctl = new AbortController()
    inboxStream = ctl
    runStreamLoop(signal => current.inbox(pageId, signal), ctl.signal, clock, {
      onItem: view => {
        inbox.set({ status: 'ready', view })
        if (view.ok) setToasts(s => applyInbox(s, view.items))
      },
      onFailure: message => { inbox.set({ status: 'error', message }) },
      // 记录库打不开：服务端推一次原因即结束流——那条原因就是失败态要显示的，结束本身不再改写它（CODE-005）。
      terminal: view => !view.ok,
    })
  }
  const openDeliveries = (): void => {
    deliveryStream?.abort()
    deliveryStream = undefined
    const current = api
    if (current === undefined) return
    const ctl = new AbortController()
    deliveryStream = ctl
    runStreamLoop(signal => current.deliveries(pageId, signal), ctl.signal, clock, { opened: () => { reporter.streamOpened() }, onItem: onDelivery })
  }
  const closeStreams = (): void => {
    deliveryStream?.abort()
    inboxStream?.abort()
    deliveryStream = undefined
    inboxStream = undefined
  }

  const offPage = watchPage({
    activity: () => { reporter.activity() },
    change: () => { reporter.refresh(); bumpPanel(); if (toasts.get().state.items.length > 0) ensureTicking() },
  })
  reporter.start()

  return {
    inbox, toasts, panel, reporter,
    setApi(next) {
      api = next
      closeStreams()
      inbox.set({ status: 'loading' })
      if (next === undefined) return
      openDeliveries()
      openInbox()
    },
    setWorkbench(next) {
      offWorkbench?.()
      offWorkbench = undefined
      workbench = next
      if (next !== undefined) offWorkbench = next.current.subscribe(() => { reporter.refresh() })
      reporter.refresh()
    },
    togglePanel(anchorRight) {
      panel.update(p => (p.open ? { ...p, open: false } : { ...p, open: true, ...(anchorRight === undefined ? {} : { left: anchorRight + 8 }) }))
    },
    closePanel() { panel.update(p => (p.open ? { ...p, open: false } : p)) },
    openTarget: async (target, ids) => {
      panel.update(p => (p.open ? { ...p, open: false } : p))
      await openTarget(target, ids)
    },
    markOne(id) { quiet(markRead([id], 'mark')) },
    markAll() { quiet(api?.markAllRead()) },
    retryInbox() {
      inbox.set({ status: 'loading' })
      openInbox()
    },
    async allowDesktop() {
      await requestDesktopPermission()
      reporter.refresh()
      bumpPanel()
    },
    toastShown(id) {
      if (acked.has(id)) return
      acked.add(id)
      quiet(api?.ack(id, 'shown'))
    },
    hoverToast(id, hovered) { setToasts(s => hoverToast(s, id, hovered)) },
    dismissToast(id) { setToasts(s => dismissToast(s, id)) },
    clickToast(id) {
      const hit = toasts.get().state.items.find(t => t.id === id)
      setToasts(s => dismissToast(s, id))
      if (hit !== undefined) quiet(openTarget(hit.push.target, hit.push.mergedIds))
    },
    dispose() {
      closeStreams()
      offWorkbench?.()
      offPage()
      reporter.dispose()
      if (tickTimer !== undefined) clock.clearTimeout(tickTimer)
      if (noticeTimer !== undefined) clock.clearTimeout(noticeTimer)
    },
  }
}
