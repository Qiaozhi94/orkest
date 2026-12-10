/** F050 验收轨接口声明；只声明类型，不加载尚未实现的产品导出。各用例的补充假设见文件头。 */
import type { AdapterRuntimeInfo, ExecutorListing, RuntimeInfo } from '@qiaozhi/orkest-contracts'
import type { RuntimeView, RuntimeExecutorView } from '@qiaozhi/orkest-core-service/types'
import type { AgyProfileOptions, AgyProfile, AgyAdapterHandle, PrivateDirVerdict } from '../../packages/executor-agy/tests/support/agy-api.ts'
import type { SpawnSpec } from '@qiaozhi/orkest-runner-local'
import type { AcpProcessLike } from '@qiaozhi/orkest-executor-acp'

export interface Account { id: string; label: string }
export interface AccountsConfig { label?: string; accounts?: Account[] }
export interface PathsApi {
  AGY_ACCOUNT_ID_PATTERN: RegExp
  agyExecutorIdOf(accountId?: string): string
  agyAccountOfExecutor(id: string): string | undefined
  agyPrivateHomeOf(profileDir: string, accountId?: string): string
  agyGeminiDirOf(profileDir: string, accountId?: string): string
}
export interface AgyApi {
  Config: ((input: unknown) => unknown) & { dict: Record<string, { meta?: { volatile?: boolean } }> }
  apply(ctx: unknown, config?: unknown): void | Promise<void>
  createAgyAdapter(options: AgyProfileOptions & { accountId?: string; label?: string }): AgyAdapterHandle
}
export interface ProfileApi {
  agyProfile(options: AgyProfileOptions & { accountId?: string; label?: string }): AgyProfile
}
export interface PrivateApi {
  preparePrivateDir(input: { profileDir: string | undefined; userHome: string; accountId?: string }): Promise<PrivateDirVerdict>
}
export type Edit = { kind: 'add'; account: Account } | { kind: 'rename'; id?: string; label: string } | { kind: 'remove'; id: string }
export interface WriteInput { config: AccountsConfig; edit: Edit; servicesAvailable: boolean; write: (input: { path: string[]; value: unknown }) => Promise<unknown>; reread?: () => Promise<AccountsConfig> }
export interface ModelApi {
  writeAgyAccount(input: WriteInput): Promise<{ ok: boolean; reason?: string; config?: AccountsConfig }>
  agyAccountRowsOf(view: RuntimeView): { executorId: string; label: string; online: boolean; reason?: string; removable: boolean; idEditable: boolean; geminiDir: string; loginCommand?: string; subscriptionTier?: unknown; comboCount: number }[]
  agyDeleteConfirmation(input: { label: string; executorId: string; view: RuntimeView }): string
}
export interface TrackedApi {
  trackedSpawn(spawn: (spec: SpawnSpec) => AcpProcessLike, options?: { removedMessage?: string }): {
    spawn(spec: SpawnSpec): AcpProcessLike
    close(): void
    disposeProcesses(): Promise<void>
  }
}
export interface Facts {
  probeFresh(executorId?: string): Promise<unknown>
  probeOnce(): Promise<unknown>
  read(options?: { force?: boolean; allowStale?: number; executors?: string[] }): Promise<{ combos: { executorId: string; comboRef: string; label: string; model: string; availability: string }[]; waited?: boolean }>
  recent(): { runtime: RuntimeInfo; listings: readonly ExecutorListing[] } | undefined
}
export interface ViewSource {
  view(): Promise<RuntimeView>
  snapshot(): RuntimeView
  recheck(executorId?: string): Promise<unknown>
  onChange(listener: () => void): () => void
}
export type { AdapterRuntimeInfo, ExecutorListing, RuntimeInfo, RuntimeView, RuntimeExecutorView }
