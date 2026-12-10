/**
 * F015 — `orkestWorkspace` 的 Typert Remote 门面（浏览器：资源视图「变更」区）。只读、只委派，经同一门控层（gate.ts）。
 *
 * 补丁给浏览器时以文本返回，上限 {@link BROWSER_PATCH_MAX_BYTES}（与上游 `outputMaxBytes` 同值）；更大的返回 `patch_too_large`
 * 并列出最大的几个文件，让用户按文件导出。服务端（插件）调用 `patch` 写文件的上限仍是 64 MiB。
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { RestorePreviewFileView, WorkspaceChangeSet, WorkspaceFileDiff, WorkspaceReadRejection } from '@qiaozhi/orkest-contracts'

import type { CoreGate } from './gate.ts'
import type { Rejection } from './types.ts'

export const BROWSER_PATCH_MAX_BYTES = 8 * 1024 * 1024

export class OrkestWorkspaceRemote extends TypertRemoteService {
  private readonly gate: CoreGate
  constructor(ctx: Context, config: { gate: CoreGate }) {
    super(ctx, 'orkestWorkspaceRemote', { namespace: 'orkestWorkspace' })
    this.gate = config.gate
  }

  @Remote('listChangeSets')
  async listChangeSets(input: { taskId: string }): Promise<readonly WorkspaceChangeSet[] | WorkspaceReadRejection | Rejection> {
    return this.gate.call(core => core.workspace.listChangeSets(input.taskId))
  }

  @Remote('diff')
  async diff(input: { executionId: string; path: string }): Promise<WorkspaceFileDiff | WorkspaceReadRejection | Rejection> {
    return this.gate.call(core => core.workspace.diff(input.executionId, input.path))
  }

  @Remote('restorePreview')
  async restorePreview(input: { executionId: string; paths: readonly string[] }): Promise<readonly RestorePreviewFileView[] | WorkspaceReadRejection | Rejection> {
    return this.gate.call(core => core.workspace.restorePreview(input.executionId, input.paths))
  }

  /** 导出补丁（文本）：正向 = 前 → 后，反向 = 后 → 前（可被 `git apply` 接受）。Orkest 自身不应用它。 */
  @Remote('patch')
  async patch(input: { executionId: string; direction: 'forward' | 'reverse'; paths?: readonly string[] }): Promise<{ ok: true; text: string } | WorkspaceReadRejection | Rejection> {
    return this.gate.call(async core => {
      const dir = await mkdtemp(join(tmpdir(), 'orkest-patch-'))
      try {
        const out = join(dir, 'changes.patch')
        const r = await core.workspace.patch(input.executionId, input.direction, input.paths, out)
        if (!r.ok) return r
        if (r.bytes > BROWSER_PATCH_MAX_BYTES) return { ok: false as const, code: 'patch_too_large' as const, message: `补丁 ${r.bytes} 字节，超过 ${BROWSER_PATCH_MAX_BYTES}：请按文件导出` }
        return { ok: true as const, text: await readFile(out, 'utf8') }
      } finally { await rm(dir, { recursive: true, force: true }) }
    })
  }
}
