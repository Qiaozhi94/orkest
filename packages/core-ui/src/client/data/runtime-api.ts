/**
 * F055（IR-001 / FR-003..FR-007）：浏览器侧 `remote.orkestRuntime` 类型化门面。
 * 与 `packages/core-service/src/remote-runtime.ts` 同形，只做类型导入（守静默失效 #5）。
 */
import type {
  AttachCliRemoteInput,
  AttachFlowResult,
  ConfirmRemoveCliRemoteInput,
  ModelRecommendRuleView,
  PathVerificationInput,
  PathVerificationResult,
  RemoveActionResult,
  RemovePreviewResult,
  RuntimeManagementView,
  SetModelRecommendInput,
} from '@qiaozhi/orkest-core-service/types'

import { unwrap } from './api.ts'
import type { OrRejection } from './api.ts'

type Unary = (input: never) => Promise<unknown>

export interface RuntimeManagementApi {
  management(): Promise<OrRejection<RuntimeManagementView>>
  recoverManifest(): Promise<OrRejection<{ readonly ok: boolean; readonly error?: string }>>
  verifyPath(input: PathVerificationInput): Promise<OrRejection<PathVerificationResult>>
  attachCli(input: AttachCliRemoteInput): Promise<OrRejection<AttachFlowResult>>
  editCliPath(input: AttachCliRemoteInput): Promise<OrRejection<AttachFlowResult>>
  toggleCliFamily(input: { readonly familyId: string; readonly enabled: boolean; readonly expectedRevision?: number }): Promise<OrRejection<{ readonly ok: boolean; readonly code?: string; readonly reason?: string }>>
  previewRemoveCli(input: { readonly familyId: string }): Promise<OrRejection<RemovePreviewResult>>
  confirmRemoveCli(input: ConfirmRemoveCliRemoteInput): Promise<OrRejection<RemoveActionResult>>
  cancelRemoveCli(input: { readonly familyId: string }): Promise<OrRejection<RemoveActionResult>>
  retryRemoveCli(input: { readonly familyId: string }): Promise<OrRejection<RemoveActionResult>>
  renameAccount(input: { readonly familyId: string; readonly accountId: string; readonly profileName: string }): Promise<OrRejection<{ readonly ok: boolean; readonly code?: string; readonly reason?: string }>>
  removeAccount(input: { readonly familyId: string; readonly accountId: string; readonly waitProcessExit?: boolean }): Promise<OrRejection<{ readonly ok: boolean; readonly code?: string; readonly reason?: string }>>
  restoreAccount(input: { readonly familyId: string; readonly accountId: string }): Promise<OrRejection<{ readonly ok: boolean; readonly code?: string; readonly reason?: string }>>
  beginAccountReauth?(input: { readonly familyId: string; readonly accountId: string }): Promise<OrRejection<{ readonly ok: boolean; readonly code?: string; readonly reason?: string; readonly sessionId?: string; readonly generation?: number; readonly initialSignedIn?: boolean; readonly initialAuthState?: 'signed_in' | 'signed_out' | 'unknown'; readonly manualConfirmAllowed?: boolean; readonly bindingStamp?: string }>>
  verifyAccountReauth(input: { readonly familyId: string; readonly accountId: string; readonly generation?: number; readonly reauthSessionId?: string; readonly manualConfirm?: boolean }): Promise<OrRejection<{ readonly ok: boolean; readonly code?: string; readonly reason?: string }>>
  modelRecommendRules(): Promise<OrRejection<readonly ModelRecommendRuleView[]>>
  setModelRecommendable(input: SetModelRecommendInput): Promise<OrRejection<ModelRecommendRuleView>>
}

export function runtimeManagementApiOf(ns: Record<string, Unary>): RuntimeManagementApi {
  const call = async <T>(name: string, input: unknown): Promise<T> => unwrap<T>(`orkestRuntime.${name}`, await (ns[name] as Unary).call(ns, input as never))
  return {
    management: () => call('management', {}),
    recoverManifest: () => call('recoverManifest', {}),
    verifyPath: input => call('verifyPath', input),
    attachCli: input => call('attachCli', input),
    editCliPath: input => call('editCliPath', input),
    toggleCliFamily: input => call('toggleCliFamily', input),
    previewRemoveCli: input => call('previewRemoveCli', input),
    confirmRemoveCli: input => call('confirmRemoveCli', input),
    cancelRemoveCli: input => call('cancelRemoveCli', input),
    retryRemoveCli: input => call('retryRemoveCli', input),
    renameAccount: input => call('renameAccount', input),
    removeAccount: input => call('removeAccount', input),
    restoreAccount: input => call('restoreAccount', input),
    beginAccountReauth: input => call('beginAccountReauth', input),
    verifyAccountReauth: input => call('verifyAccountReauth', input),
    modelRecommendRules: () => call('modelRecommendRules', {}),
    setModelRecommendable: input => call('setModelRecommendable', input),
  }
}
