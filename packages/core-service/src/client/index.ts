/**
 * core-service 的浏览器半边：只做一件事——把本包生成的 Typert Remote 挂载物装进 dsh client。
 *
 * 挂载后四个命名空间成为 `remote.orkestTasks` / `remote.orkestRooms` / `remote.orkestDispatch` /
 * `remote.orkestProjection` 子服务（异步就绪），消费方（core-ui）按服务名 `inject` 即可，
 * **不 value-import 本包**（静默失效清单 #5）。挂载绑定在本插件上下文上，卸载时自动撤销。
 * @module @qiaozhi/orkest-core-service/client
 */
import type { Context } from '@deepseek-ai/cordis'
import coreRemote from '@qiaozhi/orkest-core-service/remote'

export const name = '@qiaozhi/orkest-core-service'
export const inject = ['remote'] as const

interface RemoteHost {
  readonly remote: { $mount(contribution: unknown): Promise<unknown> }
}

export function apply(ctx: Context): void {
  void (ctx as unknown as RemoteHost).remote.$mount(coreRemote).catch((error: unknown) => {
    console.error('[orkest] core-service remote mount failed', error)
  })
}
