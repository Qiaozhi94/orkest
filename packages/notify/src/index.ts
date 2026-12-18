/**
 * `@qiaozhi/orkest-notify` —— 外部通知插件（F020）。
 *
 * 订阅 Core 的 Attention（只读，`orkestAttention`），把每个强提醒的「一次出现」按页面在场状态路由到页内提示或浏览器
 * 桌面通知，并提供收件箱（未读与需处理正交）。插件只经 Cordis 服务与 Core 协作：类型取自 contracts / core-domain，
 * 不 value-import Core 或别的插件（静默失效 #5）；自有 domain `orkest-notify`（#2）。
 *
 * 装配（T009）：hub（在场表 + 推送流 + 标已读 / 送达确认）→ 打开记录库（有实例锁先取锁）→ 交给 hub → 跑 Watcher（在场取自
 * hub、设置取自 Config、投递推到 hub）。卸载 / 宿主关停：停 Watcher、结束全部流（#25）、关记录库。浏览器 Remote 门面
 * `orkestNotify` 带装饰器，只在宿主入口 `host.ts` 里注册（node 测试按源码装本文件）。
 */
import type { Context } from '@deepseek-ai/cordis'

import { settingsOf } from './config.ts'
import type { Config as NotifyConfig } from './config.ts'
import { createHub } from './hub.ts'
import type { NotifyHub } from './hub.ts'
import { createNotifyStore } from './store.ts'
import type { DomainFacilityLike, InstanceLockLike } from './store.ts'
import { createWatcher } from './watcher.ts'
import type { AttentionSource, WatcherLog } from './watcher.ts'

export * from './config.ts'
export * from './schema.ts'
export * from './store.ts'
export * from './types.ts'
export * from './kind-map.ts'
export * from './desktop-copy.ts'
export * from './read-state.ts'
export * from './planner.ts'
export type { NotifyHub } from './hub.ts'

/** Cordis 插件名。 */
export const name = 'orkest-notify'

/** 必需依赖：自有 domain 与 Core 的 Attention 读取接口（IR-001）。实例锁可选，装载时现取（同 artifact）。 */
export const inject = ['storageDomain', 'orkestAttention'] as const

interface HostContext {
  readonly storageDomain: DomainFacilityLike
  readonly orkestAttention: AttentionSource
}

/** 日志同时写 stdout（dsh web 下 ctx.logger 不刷新到控制台，F001 实测）。 */
function logger(ctx: Context): WatcherLog {
  const base = (ctx as unknown as { logger?: (name: string) => { info?(m: string): void; warn?(m: string): void } }).logger?.('orkest-notify')
  return {
    info: message => { base?.info?.(message); process.stdout.write(`[orkest-notify] ${message}\n`) },
    warn: message => { base?.warn?.(message); process.stderr.write(`[orkest-notify] ${message}\n`) },
  }
}

/** 装配服务端全部部件并返回 hub（宿主入口拿它注册 Remote 门面）。 */
export function activate(ctx: Context, config: NotifyConfig | undefined): NotifyHub {
  const host = ctx as unknown as HostContext
  const log = logger(ctx)
  // 每次调用都经本插件 ctx 现取 `orkestAttention`（不把服务代理存进别的对象再调，#37 同类做法；该服务不按调用方判身份）。
  const attention: AttentionSource = {
    current: () => host.orkestAttention.current(),
    requestsByDispatch: () => host.orkestAttention.requestsByDispatch?.() ?? new Map(),
    changes: signal => host.orkestAttention.changes(signal),
  }
  const hub = createHub({ attention, settings: () => settingsOf(config), log })
  const raw = createNotifyStore(host.storageDomain, { lock: () => ctx.get('orkestInstanceLock' as never) as InstanceLockLike | undefined })
  const controller = new AbortController()
  let running: Promise<void> = Promise.resolve()

  const start = async (): Promise<void> => {
    try {
      await raw.open()
    } catch (error) {
      const reason = `存储域打不开：${error instanceof Error ? error.message : String(error)}`
      log.warn(reason)
      hub.fail(reason)
      return
    }
    if (controller.signal.aborted) return
    const store = hub.useStore(raw)
    const watcher = createWatcher({
      store, attention, log, pages: () => hub.pages(), settings: () => settingsOf(config),
      deliver: (record, mergedIds) => { hub.deliver(record, mergedIds) },
    })
    running = watcher.run(controller.signal).catch((error: unknown) => { log.warn(`Watcher 异常结束：${String(error)}`) })
  }
  const starting = start()

  ctx.effect(() => async () => {
    controller.abort()
    hub.close()
    await starting
    await running
    await raw.close()
  }, 'orkest-notify.runtime')
  return hub
}

export function apply(ctx: Context, config?: NotifyConfig): void {
  activate(ctx, config)
}
