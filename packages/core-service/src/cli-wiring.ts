/**
 * F055（§5「重启与逐账号恢复」）：CLI 生命周期管理与统一准入的启动前装配。
 * 在 `startDispatch` / 启动对账与开 `CoreGate` 之前执行 `bootstrap()` 并向 `orkestExecutors` 挂载准入服务。
 */

import { join } from 'node:path'

import { agyGeminiDirOf, cliAccountRecordIdOf, cliFamilyOfExecutor, codexPrivateHomeOf, isPrivateCodexExecutor } from '@qiaozhi/orkest-contracts'
import type { ExecutorService, OrkestAdmissionService, RuntimeService } from '@qiaozhi/orkest-contracts'
import type { CoreStore } from '@qiaozhi/orkest-core-storage'

import { createAccountExitTracker, createAccountHostBridge, reconcileExternalAccounts } from './cli-account-host.ts'
import { accountIdOfExecutor } from './cli-admission.ts'
import { createCliCredentialCleaner } from './cli-credential-cleaner.ts'
import type { AuthStateProbeResult } from './cli-credential-cleaner.ts'
import { createExecutorRegistrationVerifier, createHostSettingsBridge, createSubprocessRunner, readFieldPath, RUNNER_LOCAL_NS } from './cli-host-bridge.ts'
import type { CliHostServices } from './cli-host-bridge.ts'
import { createCliLifecycleService } from './cli-lifecycle-service.ts'
import type { CliLifecycleService } from './cli-lifecycle-service.ts'
import type { InitialAccountSeed } from './cli-manifest.ts'
import { createHostObservationsPort } from './cli-observations.ts'
import { createLocalPathVerifier } from './cli-path-verifier.ts'
import { createModelRecommendService } from './model-recommend-service.ts'
import type { ModelRecommendService } from './model-recommend-service.ts'

function extractBindingDirFromEffectiveConfig(items?: readonly { readonly label: string; readonly value: string }[]): string | undefined {
  if (items === undefined) return undefined
  const hit = items.find(i => i.label === '私有目录' || i.label === '私有配置目录' || i.label === '私有会话库目录')
  return hit !== undefined && hit.value.startsWith('/') ? hit.value : undefined
}

function fallbackBindingDirOf(profileDir: string | undefined, familyId: string, accountId: string, executorId: string): string | undefined {
  if (profileDir === undefined) return undefined
  if (familyId === 'agy') return agyGeminiDirOf(profileDir, accountId === 'default' ? undefined : accountId)
  if (familyId === 'codex' && isPrivateCodexExecutor(executorId)) return codexPrivateHomeOf(profileDir, accountId)
  return undefined
}

interface AdmissionHost {
  setAdmission?(service: OrkestAdmissionService | undefined, options?: { readonly required?: boolean }): void
}

export async function initCliManagement(deps: {
  readonly store: CoreStore
  readonly executors: ExecutorService
  readonly runtimes?: Pick<RuntimeService, 'local' | 'live' | 'subscribe'>
  readonly cliHost?: CliHostServices
  readonly now: () => string
  readonly runtimeId?: string
  readonly displayNames: ReadonlyMap<string, string>
  readonly isClosed?: () => boolean
  readonly resolveAccessMode?: () => import('./cli-permissions.ts').RuntimeAccessMode
}): Promise<{
  readonly cliLifecycle: CliLifecycleService
  readonly modelRecommend: ModelRecommendService
  readonly detach: () => void
  readonly waitPendingSync: () => Promise<void>
}> {
  const modelRecommend = createModelRecommendService({ store: deps.store, now: deps.now })
  if (deps.isClosed?.() === true) {
    const cliLifecycle = createCliLifecycleService({ store: deps.store, now: deps.now, runtimeId: deps.runtimeId ?? 'local', modelRecommend })
    return { cliLifecycle, modelRecommend, detach: () => {}, waitPendingSync: async () => {} }
  }
  const listings = await deps.executors.list().catch(() => [])
  if (deps.isClosed?.() === true) {
    const cliLifecycle = createCliLifecycleService({ store: deps.store, now: deps.now, runtimeId: deps.runtimeId ?? 'local', modelRecommend })
    return { cliLifecycle, modelRecommend, detach: () => {}, waitPendingSync: async () => {} }
  }
  const profileDir = deps.cliHost?.getProfileDir?.()
  const probed = deps.runtimes === undefined ? undefined : await deps.runtimes.local().catch(() => undefined)
  interface ProbedAdapterLike {
    readonly executorId: string
    readonly cliPath?: string
    readonly codexAuthRevision?: number
    readonly auth?: { readonly state?: string; readonly email?: string; readonly account?: string; readonly authenticatedAt?: number | string }
    readonly reason?: string
    readonly effectiveConfig?: readonly { readonly label: string; readonly value: string }[]
    readonly loadedSkills?: readonly string[]
  }
  const latestAdapters = new Map<string, ProbedAdapterLike>()
  const extractAdapters = (info: unknown): readonly ProbedAdapterLike[] => {
    const obj = info as { readonly adapters?: readonly ProbedAdapterLike[]; readonly executors?: readonly ProbedAdapterLike[] } | undefined
    return obj?.adapters ?? obj?.executors ?? []
  }
  const recordProbedAdapters = (info: unknown): readonly ProbedAdapterLike[] => {
    const list = extractAdapters(info)
    for (const item of list) latestAdapters.set(item.executorId, item)
    return list
  }
  recordProbedAdapters(probed)

  const resolveAccountBindingDir = (familyId: string, accountId: string, executorId: string): string | undefined =>
    extractBindingDirFromEffectiveConfig(latestAdapters.get(executorId)?.effectiveConfig)
    ?? fallbackBindingDirOf(profileDir, familyId, accountId, executorId)

  const initialFamilies = [...new Set(['dsh-native', ...listings.map(l => cliFamilyOfExecutor(l.descriptor.id))])].sort()
  const initialAccounts: InitialAccountSeed[] = listings.map(l => {
    const familyId = cliFamilyOfExecutor(l.descriptor.id)
    const accountId = accountIdOfExecutor(familyId, l.descriptor.id)
    const bindingDir = resolveAccountBindingDir(familyId, accountId, l.descriptor.id)
    return {
      familyId,
      accountId,
      executorId: l.descriptor.id,
      profileName: deps.displayNames.get(l.descriptor.id) ?? l.descriptor.displayName ?? l.descriptor.id,
      deployment: familyId === 'dsh-native' ? 'local' : 'cloud',
      ...(bindingDir === undefined ? {} : { bindingDir }),
    }
  })

  const settingsBridge = deps.cliHost?.getSettings === undefined ? undefined : createHostSettingsBridge(deps.cliHost.getSettings)
  const subRunner = deps.cliHost?.getSubprocess === undefined ? undefined : createSubprocessRunner(deps.cliHost.getSubprocess)
  const verifyAuthState = deps.runtimes === undefined
    ? undefined
    : async (executorId: string): Promise<AuthStateProbeResult> => {
      const info = await deps.runtimes!.local({ force: true, executorIds: [executorId] }).catch(() => undefined)
      const list = recordProbedAdapters(info)
      const hit = list.find(e => e.executorId === executorId)
      const st = hit?.auth?.state
      if (st === 'signed_in' || st === 'signed_out') return { state: st, ...(hit?.reason === undefined ? {} : { reason: hit.reason }) }
      return { state: 'unknown', ...(hit?.reason === undefined ? {} : { reason: hit.reason }) }
    }
  const allowedManagedRoot = profileDir === undefined ? undefined : join(profileDir, 'orkest')
  const exitTracker = createAccountExitTracker({
    executors: deps.executors,
    store: deps.store,
    ...(deps.runtimes === undefined ? {} : { runtimes: deps.runtimes }),
  })
  exitTracker.observeLiveSessions()
  const accountHost = settingsBridge === undefined
    ? undefined
    : createAccountHostBridge({
      settings: settingsBridge,
      executors: deps.executors,
      store: deps.store,
      exitTracker,
      ...(deps.runtimes === undefined ? {} : { runtimes: deps.runtimes }),
    })

  const resolveBinaryPath = async (account: import('@qiaozhi/orkest-core-storage').CliAccountRecord): Promise<string | undefined> => {
    if (settingsBridge !== undefined) {
      const runner = await settingsBridge.readRevision(RUNNER_LOCAL_NS).catch(() => undefined)
      const configured = runner === undefined ? undefined : readFieldPath(runner.values, `cliPaths.${account.family_id}`)
      if (typeof configured === 'string' && configured.trim().length > 0) return configured.trim()
    }
    const probedItem = latestAdapters.get(account.executor_id)
    if (typeof probedItem?.cliPath === 'string' && probedItem.cliPath.trim().length > 0) return probedItem.cliPath.trim()
    return undefined
  }

  const cleaner = createCliCredentialCleaner({
    now: deps.now,
    ...(subRunner === undefined ? {} : { runCommand: spec => subRunner(spec.argv, spec.timeoutMs, spec.env) }),
    resolveBinaryPath,
    ...(verifyAuthState === undefined ? {} : { verifyAuthState }),
    ...(allowedManagedRoot === undefined ? {} : { allowedManagedRoot }),
  })
  let cliLifecycleRef: CliLifecycleService | undefined
  const verifyAccountAuth = deps.runtimes === undefined
    ? undefined
    : async (account: import('@qiaozhi/orkest-core-storage').CliAccountRecord) => {
      const info = await deps.runtimes!.local({ force: true, executorIds: [account.executor_id] }).catch(() => undefined)
      const list = recordProbedAdapters(info)
      const hit = list.find(e => e.executorId === account.executor_id)
      const rawObserved = (info as { readonly observedAt?: number | string } | undefined)?.observedAt
      const observedAt: number | string = typeof rawObserved === 'number' && Number.isFinite(rawObserved)
        ? rawObserved
        : (typeof rawObserved === 'string' && rawObserved.length > 0 ? rawObserved : Date.parse(deps.now()))
      const rawIssued = hit?.auth?.authenticatedAt
      const authIssuedAt: number | string | undefined = typeof rawIssued === 'number' && Number.isFinite(rawIssued)
        ? rawIssued
        : (typeof rawIssued === 'string' && rawIssued.length > 0 ? rawIssued : undefined)
      const authRevision = typeof hit?.codexAuthRevision === 'number' ? hit.codexAuthRevision : undefined
      const rawState = hit?.auth?.state
      const authState: 'signed_in' | 'signed_out' | 'unknown' = rawState === 'signed_in'
        ? 'signed_in'
        : (rawState === 'signed_out' ? 'signed_out' : 'unknown')
      const stamp = cleaner.readBindingStamp === undefined ? account.binding_stamp : await cleaner.readBindingStamp(account).catch(() => account.binding_stamp)
      const pendingCodex = authState === 'signed_in' && account.family_id === 'codex' && cliLifecycleRef !== undefined
        ? findPendingCodexProof(cliLifecycleRef, {
          accountId: account.account_id,
          generation: account.reauth_generation ?? 1,
          ...(stamp === undefined ? {} : { bindingStamp: stamp }),
        })
        : undefined
      return {
        signedIn: authState === 'signed_in',
        authState,
        observedAt,
        ...(authIssuedAt === undefined ? {} : { authIssuedAt }),
        ...(authRevision === undefined ? {} : { authRevision }),
        ...(pendingCodex === undefined ? {} : { freshAuthProof: pendingCodex.proof, onProofConsumed: pendingCodex.markConsumed }),
        ...(stamp === undefined ? {} : { bindingStamp: stamp }),
        evidenceRef: `probe:${account.executor_id}:${String(observedAt)}`,
        ...(hit?.reason === undefined ? {} : { reason: hit.reason }),
      }
    }

  const cliLifecycle = createCliLifecycleService({
    store: deps.store,
    now: deps.now,
    runtimeId: deps.runtimeId ?? 'local',
    initialFamilies,
    initialAccounts,
    ...(settingsBridge === undefined ? {} : { settings: settingsBridge }),
    ...(accountHost === undefined ? {} : { accountHost }),
    ...(verifyAccountAuth === undefined ? {} : { verifyAccountAuth }),
    supportsManagedAuthReceipt: acc => isPrivateCodexExecutor(acc.executor_id) || deps.executors.supportsManagedAuthReceipt?.(acc.executor_id) === true,
    readAuthBaselineRev: acc => latestAdapters.get(acc.executor_id)?.codexAuthRevision,
    observations: createHostObservationsPort({ store: deps.store, getAdapters: () => [...latestAdapters.values()], ...(deps.cliHost?.getProfileDir === undefined ? {} : { getProfileDir: deps.cliHost.getProfileDir }) }),
    pathVerifier: subRunner === undefined ? createLocalPathVerifier() : createLocalPathVerifier({ runProbe: subRunner }),
    verifyRegistered: createExecutorRegistrationVerifier(deps.executors, deps.runtimes as RuntimeService | undefined),
    cleaner,
    ...(deps.resolveAccessMode === undefined ? {} : { resolveAccessMode: deps.resolveAccessMode }),
    modelRecommend,
  })
  cliLifecycleRef = cliLifecycle
  await cliLifecycle.bootstrap()
  // 对既有账号补齐真实受管私有目录（只补缺，不覆写显式绑定；清单损坏期间严禁写入）
  if (cliLifecycle.snapshot().manifestStatus !== 'corrupted') {
    for (const seed of initialAccounts) {
      if (seed.bindingDir === undefined) continue
      const rec = deps.store.get('cli_accounts', cliAccountRecordIdOf(seed.familyId, seed.accountId))
      if (rec !== undefined && rec.binding_dir === undefined) {
        await deps.store.put('cli_accounts', { ...rec, binding_dir: seed.bindingDir, updated_at: deps.now() })
      }
    }
  }
  const host = deps.executors as unknown as AdmissionHost
  host.setAdmission?.(cliLifecycle.admission, { required: true })
  // F055-CODE-005 / 008 / 013 / 016：串行排队处理运行时通知，detach/关闭后立即中止绝不访问已关闭存储
  let detached = false
  const isStopped = (): boolean => detached || deps.isClosed?.() === true
  let pendingSync: Promise<void> = Promise.resolve()

  const runLiveSync = async (): Promise<void> => {
    if (isStopped()) return
    exitTracker.observeLiveSessions()
    // 成员活动也会触发对账。原生成员没有外部账号，全量探测却会启动共享 DSH_HOME 的 ACP 进程，
    // 可能在用户重新检查前导入旧设置。这里只取外部账号读数，后续对账仍按异步读取后的最新登记清单执行。
    const registered = await deps.executors.list({ refreshIds: [] }).catch(() => undefined)
    if (isStopped()) return
    const executorIds = registered?.map(l => l.descriptor.id).filter(id => id !== 'dsh-native') ?? []
    const refreshed = executorIds.length === 0 ? undefined : await deps.runtimes?.local({ executorIds }).catch(() => undefined)
    if (isStopped()) return
    if (refreshed !== undefined) recordProbedAdapters(refreshed)
    if (cliLifecycle.snapshot().manifestStatus === 'corrupted') return
    await reconcileExternalAccounts({
      store: deps.store,
      executors: deps.executors,
      ...(deps.runtimes === undefined ? {} : { runtimes: deps.runtimes }),
      isAccountExited: exitTracker.isAccountExited,
      resolveBindingDir: resolveAccountBindingDir,
      onAccountExited: async (familyId, accountId) => {
        if (isStopped()) return
        await cliLifecycle.markAccountExited({ familyId, accountId }).catch(() => undefined)
      },
      isCorrupted: () => isStopped() || cliLifecycle.snapshot().manifestStatus === 'corrupted',
      isStopped,
      now: deps.now,
    })
    if (isStopped()) return
    for (const acc of deps.store.list('cli_accounts')) {
      if (isStopped()) return
      if (acc.exiting !== true) continue
      const exited = await exitTracker.isAccountExited(acc).catch(() => false)
      if (isStopped()) return
      if (exited) await cliLifecycle.markAccountExited({ familyId: acc.family_id, accountId: acc.account_id }).catch(() => undefined)
    }
  }

  const offLive = deps.runtimes?.subscribe?.(() => {
    if (isStopped()) return
    // F055-CODE-005：在事件通知到达瞬间同步记录 live 会话 ID，防止后续微任务执行前宿主已完成注销
    exitTracker.observeLiveSessions()
    pendingSync = pendingSync.then(() => runLiveSync()).catch(() => undefined)
  })
  return {
    cliLifecycle,
    modelRecommend,
    waitPendingSync: () => pendingSync,
    detach: () => {
      detached = true
      offLive?.()
      host.setAdmission?.(undefined, { required: false })
    },
  }
}

import { findPendingCodexProof } from './cli-reauth-codex.ts'
export { runCodexLoginWithReauth } from './cli-reauth-codex.ts'

/** F055-CODE-004：订阅派工终态事件，在途归零时自动推进 draining 家族退役。 */
export function attachCliLifecycleHooks(
  cliLifecycle: CliLifecycleService,
  store: CoreStore,
  onTransition: (listener: (ev: { readonly dispatch_id: string; readonly to: string }) => void) => () => void,
): () => void {
  return onTransition(ev => {
    if (ev.to === 'submitted' || ev.to === 'pending_start' || ev.to === 'proposed') return
    const execs = store.list('executions').filter(e => e.dispatch_id === ev.dispatch_id)
    for (const e of execs) void cliLifecycle.onExecutionSettled(e.executor_id).catch(() => undefined)
    if (execs.length === 0) {
      const dsp = store.get('dispatches', ev.dispatch_id)
      if (dsp?.combo_snapshot.executor_id !== undefined) {
        void cliLifecycle.onExecutionSettled(dsp.combo_snapshot.executor_id).catch(() => undefined)
      }
    }
  })
}
