/**
 * `@qiaozhi/orkest-notify` 的浏览器半边（F020 T013～T016）。
 *
 * 1. 挂载本包生成的 Typert Remote（`./remote`）——命名空间 `remote.orkestNotify` 异步就绪，就绪后开投递流与收件箱流；
 * 2. 可选注入 Core 浏览器端服务 `orkestWorkbench`（IR-002）：在场上报的「正在看的 Room」与点击通知后的打开目标都经它；
 *    缺席（Core 浏览器端未装）时点击只标已读、不导航，在场上报不带正在看的 Room；
 * 3. 注册三个自有条目：竖栏底部 `sidebar.footer.action` 的 `orkest-notify-bell`（座位由 core-ui 竖栏声明）、dsh `shell.overlay` 的
 *    `orkest-notify-inbox`（收件箱弹层）与 `orkest-notify-toasts`（页内提示栈）。都是 list 座位上新增自有 id，不替换上游条目、
 *    不依赖 slot fallback（静默失效 #3 / #4 不涉及）；座位声明出现才注册、收回即撤销。
 *
 * 只做类型导入（contracts / 本包类型），不 value-import Core 或别的插件（静默失效 #5）。卸载时注册、挂载、流（#25）与页面监听
 * 随本插件上下文一起撤销。
 * @module @qiaozhi/orkest-notify/client
 */
import type { Context } from '@deepseek-ai/cordis'
// Type-only：ui-renderer 的 `ctx.slots` Context 合并；ui-layout 的 `shell.overlay` 与 ui-sidebar 的 `sidebar.footer.action` 座位契约。
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { OrkestWorkbench } from '@qiaozhi/orkest-contracts/client'
import notifyRemote from '@qiaozhi/orkest-notify/remote'

import { notifyApiOf } from './api.ts'
import type { Namespace } from './api.ts'
import { NotifyBell } from './bell.tsx'
import { browserClock } from './clock.ts'
import { createNotifyController } from './controller.ts'
import { InboxOverlay } from './inbox-panel.tsx'
import { ToastOverlay } from './toast-stack.tsx'
import { installNotifySettings } from './settings-model.ts'
import type { NotifySettingsScope } from './settings-model.ts'
import { notifyRowConfigOf, notifySectionOf } from './settings-section.tsx'

export const name = '@qiaozhi/orkest-notify'
export const inject = ['slots', 'remote'] as const

/** 三个条目的自有 id（list 座位上新增，不顶替上游条目）。 */
export const ENTRY_IDS = { bell: 'orkest-notify-bell', inbox: 'orkest-notify-inbox', toasts: 'orkest-notify-toasts' } as const

interface SlotsLike {
  inject(key: string, fn: () => () => void): () => void
  register(options: { readonly name: string; readonly id?: string; readonly order?: number; readonly inject?: () => Record<string, unknown> }, component: unknown): () => void
}

interface Host {
  readonly slots: SlotsLike
  readonly remote: { $mount(contribution: unknown): Promise<unknown> }
  inject(deps: readonly string[], fn: (scope: Record<string, unknown> & { readonly remote?: Readonly<Record<string, Namespace | undefined>> }) => () => void): void
  effect(fn: () => () => void, label?: string): void
}

export function apply(ctx: Context): void {
  const host = ctx as unknown as Host
  void host.remote.$mount(notifyRemote).catch((error: unknown) => { console.error('[orkest-notify] remote mount failed', error) })
  const notify = createNotifyController(browserClock)
  host.effect(() => () => { notify.dispose() }, 'orkest-notify: controller')
  host.inject(['remote', 'remote.orkestNotify'], scope => {
    notify.setApi(notifyApiOf(scope.remote?.orkestNotify ?? {}))
    return () => { notify.setApi(undefined) }
  })
  host.inject(['orkestWorkbench'], scope => {
    notify.setWorkbench(scope.orkestWorkbench as OrkestWorkbench)
    return () => { notify.setWorkbench(undefined) }
  })
  // F013 T022（FR-007）：dsh 设置里的「通知」页（configForms / remote.settings 可选注入；缺席只是没有设置页）。
  host.inject(['slots', 'configForms', 'remote', 'remote.settings'], scope => installNotifySettings(scope as unknown as NotifySettingsScope, notifySectionOf, notifyRowConfigOf))
  const props = (): Record<string, unknown> => ({ notify })
  host.effect(() => host.slots.inject('sidebar.footer.action', () => host.slots.register(
    { name: 'sidebar.footer.action', id: ENTRY_IDS.bell, inject: props }, NotifyBell,
  )), 'orkest-notify: sidebar.footer.action bell')
  host.effect(() => host.slots.inject('shell.overlay', () => host.slots.register(
    { name: 'shell.overlay', id: ENTRY_IDS.inbox, inject: props }, InboxOverlay,
  )), 'orkest-notify: shell.overlay inbox')
  host.effect(() => host.slots.inject('shell.overlay', () => host.slots.register(
    { name: 'shell.overlay', id: ENTRY_IDS.toasts, inject: props }, ToastOverlay,
  )), 'orkest-notify: shell.overlay toasts')
}
