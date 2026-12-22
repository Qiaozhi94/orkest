/**
 * F055（IR-001 / FR-003..FR-007）：运行时 CLI 生命周期与模型级推荐参与的独立 Typert Remote 门面。
 * 服务名：`orkestRuntime`。全部入参/返回可序列化，未就绪由同一 `CoreGate` 拒绝。
 */

import type { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {
  ModelRecommendRuleView,
  PathVerificationInput,
  PathVerificationResult,
  RuntimeManagementView,
} from '@qiaozhi/orkest-contracts'

import type { CoreGate } from './gate.ts'
import type { AttachFlowResult } from './cli-attach-flow.ts'
import type { RemoveActionResult, RemovePreviewResult } from './cli-remove-flow.ts'
import { reject } from './rejection.ts'
import type { SetModelRecommendInput } from './model-recommend-service.ts'
import type { Rejection } from './types.ts'

export interface AttachCliRemoteInput {
  readonly opId: string
  readonly runtimeId: string
  readonly familyId: string
  readonly mode: 'auto' | 'manual'
  readonly path?: string
  readonly fileIdentity?: string
  readonly profileName?: string
  readonly accountId?: string
  readonly executorId?: string
  readonly deployment?: 'cloud' | 'local'
  readonly configRevisions?: Readonly<Record<string, number>>
  readonly verificationToken: string
  readonly expectedRevision?: number
}

export interface ConfirmRemoveCliRemoteInput {
  readonly opId: string
  readonly familyId: string
  readonly expectedRevision: number
  readonly previewDigest: string
}

export class OrkestRuntimeRemote extends TypertRemoteService {
  private readonly gate: CoreGate
  constructor(ctx: Context, config: { gate: CoreGate }) { super(ctx, 'orkestRuntime'); this.gate = config.gate }

  @Remote('management')
  async management(input: Record<string, never>): Promise<RuntimeManagementView | Rejection> {
    // F055-CODE-001：服务端由宿主能力派生权限上限，不信任客户端传入的 accessMode
    void input
    return this.gate.call(core => core.cliLifecycle.snapshot())
  }

  @Remote('recoverManifest')
  async recoverManifest(_input: Record<string, never>): Promise<{ readonly ok: boolean; readonly error?: string } | Rejection> {
    return this.gate.call(async core => {
      const res = await core.cliLifecycle.recoverManifest()
      return res.status === 'ready' ? { ok: true } : { ok: false, error: res.error }
    })
  }

  @Remote('verifyPath')
  async verifyPath(input: PathVerificationInput): Promise<PathVerificationResult | Rejection> {
    return this.gate.call(core => core.cliLifecycle.verifyPath(input))
  }

  @Remote('attachCli')
  async attachCli(input: AttachCliRemoteInput): Promise<AttachFlowResult | Rejection> {
    return this.gate.call(core => core.cliLifecycle.attachFamily(input))
  }

  @Remote('editCliPath')
  async editCliPath(input: AttachCliRemoteInput): Promise<AttachFlowResult | Rejection> {
    return this.gate.call(core => core.cliLifecycle.editPath(input))
  }

  @Remote('toggleCliFamily')
  async toggleCliFamily(input: { familyId: string; enabled: boolean; expectedRevision?: number }): Promise<{ readonly ok: boolean; readonly code?: string; readonly reason?: string } | Rejection> {
    return this.gate.call(async core => {
      const res = await core.cliLifecycle.toggleFamily({ familyId: input.familyId, enabled: input.enabled, ...(input.expectedRevision === undefined ? {} : { expectedRevision: input.expectedRevision }) })
      return { ok: res.ok, ...(res.code === undefined ? {} : { code: res.code }), ...(res.reason === undefined ? {} : { reason: res.reason }) }
    })
  }

  @Remote('previewRemoveCli')
  async previewRemoveCli(input: { familyId: string }): Promise<RemovePreviewResult | Rejection> {
    return this.gate.call(core => core.cliLifecycle.previewRemoveFamily({ familyId: input.familyId }))
  }

  @Remote('confirmRemoveCli')
  async confirmRemoveCli(input: ConfirmRemoveCliRemoteInput): Promise<RemoveActionResult | Rejection> {
    return this.gate.call(core => core.cliLifecycle.confirmRemoveFamily({
      opId: input.opId, familyId: input.familyId, expectedRevision: input.expectedRevision, previewDigest: input.previewDigest,
    }))
  }

  @Remote('cancelRemoveCli')
  async cancelRemoveCli(input: { familyId: string }): Promise<RemoveActionResult | Rejection> {
    return this.gate.call(core => core.cliLifecycle.cancelRemoveFamily({ familyId: input.familyId }))
  }

  @Remote('retryRemoveCli')
  async retryRemoveCli(input: { familyId: string }): Promise<RemoveActionResult | Rejection> {
    return this.gate.call(core => core.cliLifecycle.retryRemoveFamily({ familyId: input.familyId }))
  }

  @Remote('renameAccount')
  async renameAccount(input: { familyId: string; accountId: string; profileName: string }): Promise<{ readonly ok: boolean; readonly code?: string; readonly reason?: string } | Rejection> {
    return this.gate.call(async core => {
      const res = await core.cliLifecycle.renameAccount({ familyId: input.familyId, accountId: input.accountId, profileName: input.profileName })
      return { ok: res.ok, ...(res.code === undefined ? {} : { code: res.code }), ...(res.reason === undefined ? {} : { reason: res.reason }) }
    })
  }

  @Remote('removeAccount')
  async removeAccount(input: { familyId: string; accountId: string; waitProcessExit?: boolean }): Promise<{ readonly ok: boolean; readonly code?: string; readonly reason?: string } | Rejection> {
    return this.gate.call(async core => {
      const res = await core.cliLifecycle.removeAccount({ familyId: input.familyId, accountId: input.accountId, ...(input.waitProcessExit === undefined ? {} : { waitProcessExit: input.waitProcessExit }) })
      return { ok: res.ok, ...(res.code === undefined ? {} : { code: res.code }), ...(res.reason === undefined ? {} : { reason: res.reason }) }
    })
  }

  @Remote('restoreAccount')
  async restoreAccount(input: { familyId: string; accountId: string }): Promise<{ readonly ok: boolean; readonly code?: string; readonly reason?: string } | Rejection> {
    return this.gate.call(async core => {
      const res = await core.cliLifecycle.restoreAccount({ familyId: input.familyId, accountId: input.accountId })
      return { ok: res.ok, ...(res.code === undefined ? {} : { code: res.code }), ...(res.reason === undefined ? {} : { reason: res.reason }) }
    })
  }

  @Remote('beginAccountReauth')
  async beginAccountReauth(input: { familyId: string; accountId: string }): Promise<{ readonly ok: boolean; readonly code?: string; readonly reason?: string; readonly sessionId?: string; readonly generation?: number; readonly initialSignedIn?: boolean; readonly initialAuthState?: 'signed_in' | 'signed_out' | 'unknown'; readonly manualConfirmAllowed?: boolean; readonly bindingStamp?: string } | Rejection> {
    return this.gate.call(core => core.cliLifecycle.beginAccountReauth({ familyId: input.familyId, accountId: input.accountId }))
  }

  @Remote('verifyAccountReauth')
  async verifyAccountReauth(input: { familyId: string; accountId: string; generation?: number; reauthSessionId?: string; manualConfirm?: boolean }): Promise<{ readonly ok: boolean; readonly code?: string; readonly reason?: string } | Rejection> {
    return this.gate.call(async core => {
      const res = await core.cliLifecycle.verifyAndUnlockAccountReauth({
        familyId: input.familyId,
        accountId: input.accountId,
        ...(input.generation === undefined ? {} : { generation: input.generation }),
        ...(input.reauthSessionId === undefined ? {} : { reauthSessionId: input.reauthSessionId }),
        ...(input.manualConfirm === undefined ? {} : { manualConfirm: input.manualConfirm }),
      })
      return { ok: res.ok, ...(res.code === undefined ? {} : { code: res.code }), ...(res.reason === undefined ? {} : { reason: res.reason }) }
    })
  }

  @Remote('modelRecommendRules')
  async modelRecommendRules(_input: Record<string, never>): Promise<readonly ModelRecommendRuleView[] | Rejection> {
    return this.gate.call(core => core.modelRecommend.list())
  }

  @Remote('setModelRecommendable')
  async setModelRecommendable(input: SetModelRecommendInput): Promise<ModelRecommendRuleView | Rejection> {
    return this.gate.call(async core => {
      const res = await core.cliLifecycle.setModelRecommendable(input)
      return res.ok ? res.rule : reject(res.code as never, res.reason)
    })
  }
}
