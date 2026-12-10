/**
 * F015 — Cordis 服务 `orkestWorkspace`（服务端，Artifact 插件 inject 它）：委派给 Core facade 的 {@link WorkspaceReader}。
 * Core 启动完成前一律 `unavailable`（`listDeclaredOutputs` 返回空，插件就绪后的对账会再取）。
 */
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import type { OrkestWorkspaceService, DeclaredOutputsEntry, WorkspaceReadRejection } from '@qiaozhi/orkest-contracts'

import type { WorkspaceReader } from './workspace-read.ts'

const NOT_READY: WorkspaceReadRejection = Object.freeze({ ok: false, code: 'unavailable', message: 'Orkest Core 尚未就绪' })

export class OrkestWorkspace extends Service implements OrkestWorkspaceService {
  private readonly reader: () => WorkspaceReader | undefined

  constructor(ctx: Context, config: { readonly reader: () => WorkspaceReader | undefined }) {
    super(ctx, 'orkestWorkspace')
    this.reader = config.reader
  }

  async listChangeSets(...args: Parameters<OrkestWorkspaceService['listChangeSets']>) { return this.reader()?.listChangeSets(...args) ?? NOT_READY }
  async diff(...args: Parameters<OrkestWorkspaceService['diff']>) { return this.reader()?.diff(...args) ?? NOT_READY }
  async patch(...args: Parameters<OrkestWorkspaceService['patch']>) { return this.reader()?.patch(...args) ?? NOT_READY }
  async restorePreview(...args: Parameters<OrkestWorkspaceService['restorePreview']>) { return this.reader()?.restorePreview(...args) ?? NOT_READY }
  async readFile(...args: Parameters<OrkestWorkspaceService['readFile']>) { return this.reader()?.readFile(...args) ?? NOT_READY }
  async revisionDiff(...args: Parameters<OrkestWorkspaceService['revisionDiff']>) { return this.reader()?.revisionDiff(...args) ?? NOT_READY }
  listDeclaredOutputs(...args: Parameters<OrkestWorkspaceService['listDeclaredOutputs']>): readonly DeclaredOutputsEntry[] { return this.reader()?.listDeclaredOutputs(...args) ?? [] }
}
