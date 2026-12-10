/**
 * F015 T023 —— Cordis 服务 `orkestArtifacts`（服务端；消费方 F016 / F021 / Core 经 inject 取用，类型见本文件导出）。
 *
 * 消费方先查 `orkestCapabilities.availability('artifact')`：`absent` → 能力未安装、`incompatible` → 版本不兼容；本服务只在插件
 * 激活且存储域打开后才存在。字段不用 JS `#` 私有：Cordis 经代理调用方法（`this` 是代理）。
 */
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'

import type { ArtifactRuntime } from './ports.ts'
import { registerFromChange } from './register-change.ts'
import type { RegisterFromChangeResult } from './register-change.ts'
import { diffOf, listArtifacts, lookupArtifact, resolveArtifact } from './resolve.ts'
import type { ArtifactListing, DiffOfResult, LookupResult, ResolvePurpose, ResolveResult } from './resolve.ts'

export const ARTIFACTS_SERVICE = 'orkestArtifacts'

export class OrkestArtifacts extends Service {
  private readonly rt: ArtifactRuntime

  constructor(ctx: Context, rt: ArtifactRuntime) {
    super(ctx, ARTIFACTS_SERVICE)
    this.rt = rt
  }

  /** 解析引用并交出**已校验**的内容；`dispatch` 只收带 revision 的引用。 */
  resolve(ref: string, opts: { readonly purpose: ResolvePurpose; readonly taskId: string; readonly signal?: AbortSignal }): Promise<ResolveResult> {
    return resolveArtifact(this.rt, ref, opts)
  }

  /** 只查引用对应的 Artifact / revision 记录，不读内容（判定与 `resolve` 相同）。 */
  lookup(ref: string, opts: { readonly purpose: ResolvePurpose; readonly taskId: string }): LookupResult {
    return lookupArtifact(this.rt, ref, opts)
  }

  /** revision 相对其基线（同一执行前快照中同路径的内容）的带行号差异；无基线时 `{ kind: 'no_baseline' }`。 */
  diffOf(ref: string, opts: { readonly taskId: string; readonly signal?: AbortSignal }): Promise<DiffOfResult> {
    return diffOf(this.rt, ref, opts)
  }

  /** 任务下的 Artifact、revision 与未登记项（资源视图用）。 */
  list(taskId: string): ArtifactListing {
    return listArtifacts(this.rt, taskId)
  }

  /** 用户「登记为产出」：内容取自该执行的后快照树。 */
  registerFromChange(executionId: string, path: string, opts: { readonly taskId: string; readonly title?: string }): Promise<RegisterFromChangeResult> {
    return registerFromChange(this.rt, executionId, path, opts)
  }
}
