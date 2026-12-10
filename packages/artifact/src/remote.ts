/**
 * F015 T024 —— `orkestArtifacts` 的 Typert Remote 门面（浏览器：资源视图「产出」区与「登记为产出」）。
 *
 * 只做委派（逻辑在 `remote-view.ts`，node 测试直接覆盖）；这里带 TC39 装饰器，只进构建产物（F003 T041 配方第 8 条）。
 * 激活时同步注册，插件服务 `orkestArtifacts`（存储域打开后才提供）不在时一律返回 `not_ready`，不抛错。
 * @module @qiaozhi/orkest-artifact/remote-facade
 */
import type { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'

import { listViewOf, registerFromChangeViewOf, revisionContentOf, revisionDownloadOf } from './remote-view.ts'
import type { ArtifactsServiceLike } from './remote-view.ts'
import { ARTIFACTS_SERVICE } from './service.ts'
import type { ArtifactListView, ArtifactsNotReady, RegisterFromChangeView, RevisionContentView, RevisionDownloadView } from './types.ts'

const NOT_READY: ArtifactsNotReady = { ok: false, code: 'not_ready', message: 'Artifact 插件尚未就绪（存储域未打开或插件正在启动）' }

export class OrkestArtifactsRemote extends TypertRemoteService {
  constructor(ctx: Context) {
    super(ctx, 'orkestArtifactsRemote', { namespace: 'orkestArtifacts' })
  }

  private service(): ArtifactsServiceLike | undefined {
    return (this.ctx as unknown as { get(name: string): unknown }).get(ARTIFACTS_SERVICE) as ArtifactsServiceLike | undefined
  }

  /** 任务下的产出（Artifact、revision 回执投影与未登记项）。 */
  @Remote('list')
  async list(input: { taskId: string }): Promise<ArtifactListView | ArtifactsNotReady> {
    const svc = this.service()
    return svc === undefined ? NOT_READY : listViewOf(svc.list(input.taskId))
  }

  /** revision 正文（读完并校验后才交出；文本截断 2 MiB）。 */
  @Remote('revision')
  async revision(input: { taskId: string; ref: string }): Promise<RevisionContentView | ArtifactsNotReady> {
    const svc = this.service()
    return svc === undefined ? NOT_READY : revisionContentOf(svc, input)
  }

  /** 下载（校验后的字节，base64；上限 8 MiB）。 */
  @Remote('download')
  async download(input: { taskId: string; ref: string }): Promise<RevisionDownloadView | ArtifactsNotReady> {
    const svc = this.service()
    return svc === undefined ? NOT_READY : revisionDownloadOf(svc, input)
  }

  /** 登记为产出：内容取自该执行的后快照树（不读工作区）。 */
  @Remote('registerFromChange')
  async registerFromChange(input: { taskId: string; executionId: string; path: string; title?: string }): Promise<RegisterFromChangeView | ArtifactsNotReady> {
    const svc = this.service()
    return svc === undefined ? NOT_READY : registerFromChangeViewOf(svc, input)
  }
}
