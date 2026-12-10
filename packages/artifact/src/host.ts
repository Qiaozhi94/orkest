/**
 * F015 T024 —— `@qiaozhi/orkest-artifact` 的宿主入口（构建为 `lib/index.js`，dsh 装载的就是它）。
 *
 * 与 `index.ts` 同一个插件（名字、依赖、配置、服务端逻辑全部原样再导出），只多一件事：激活时同步注册浏览器 Remote 门面
 * `orkestArtifacts`。门面带 TC39 装饰器，Node 的类型擦除跑不了，所以不进 `index.ts`（单测按源码装载 `index.ts`），
 * 只进 tsdown 构建产物（F003 T041 配方第 8 条，core-service 同做法）。
 * @module @qiaozhi/orkest-artifact/host
 */
import type { Context } from '@deepseek-ai/cordis'

import { apply as applyArtifact } from './index.ts'
import { OrkestArtifactsRemote } from './remote.ts'

export * from './index.ts'
export { OrkestArtifactsRemote } from './remote.ts'

export async function apply(ctx: Context): Promise<void> {
  // 先注册门面：插件服务就绪之前它返回 not_ready，浏览器挂载不必等存储域打开。
  ctx.plugin(OrkestArtifactsRemote as never, {} as never)
  await applyArtifact(ctx)
}
