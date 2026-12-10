/**
 * F020 T009 —— `@qiaozhi/orkest-notify` 的宿主入口（构建为 `lib/index.js`，dsh 装载的就是它）。
 *
 * 与 `index.ts` 同一个插件（名字、依赖、配置、服务端逻辑全部原样再导出），只多一件事：激活时同步注册浏览器 Remote 门面
 * `orkestNotify`。门面带 TC39 装饰器，Node 的类型擦除跑不了，所以不进 `index.ts`（单测按源码装载 `index.ts`），只进
 * tsdown 构建产物（F003 T041 配方第 8 条，artifact / core-service 同做法）。
 * @module @qiaozhi/orkest-notify/host
 */
import type { Context } from '@deepseek-ai/cordis'

import { activate } from './index.ts'
import type { Config } from './config.ts'
import { OrkestNotifyRemote } from './remote.ts'

export * from './index.ts'
export { OrkestNotifyRemote } from './remote.ts'

export function apply(ctx: Context, config?: Config): void {
  // 门面与 hub 同步就位：记录库打开之前，收件箱流等待、调用返回 not_ready，浏览器挂载不必等存储域。
  const hub = activate(ctx, config)
  ctx.plugin(OrkestNotifyRemote as never, { hub } as never)
}
