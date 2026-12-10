/**
 * F016 T029 — `@qiaozhi/orkest-evidence` 的宿主入口（构建为 `lib/index.js`，dsh 装载的就是它）。与 `index.ts` 同一个插件，
 * 只多一件事：激活时同步注册浏览器 Remote 门面 `orkestEvidence`（带装饰器，只进构建产物；同 F015 `artifact/src/host.ts`）。
 * @module @qiaozhi/orkest-evidence/host
 */
import type { Context } from '@deepseek-ai/cordis'

import { apply as applyEvidence } from './index.ts'
import { OrkestEvidenceRemote } from './remote.ts'

export * from './index.ts'
export { OrkestEvidenceRemote } from './remote.ts'

export async function apply(ctx: Context): Promise<void> {
  // 先注册门面：插件服务就绪之前它返回 not_ready，浏览器挂载不必等存储域打开。
  ctx.plugin(OrkestEvidenceRemote as never, {} as never)
  await applyEvidence(ctx)
}
