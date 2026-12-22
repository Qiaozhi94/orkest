/**
 * T042 — `@qiaozhi/orkest-core-service` 的 dsh 插件入口（构建为 lib/index.js：Remote 门面含 TC39 装饰器）。
 *
 * 装配：core-storage 服务 + F002 执行器 / 运行时服务 + session 日志只读器 → 四个业务对象（宿主就绪后才启动，
 * 启动完成前一律 not_ready，F033 FR-010）→ 六个 Typert Remote 门面（orkestTasks / orkestRooms / orkestDispatch /
 * orkestProjection / orkestCoordinator / orkestPolicy（F018），激活时即注册、经同一门控层）；服务端只读服务 orkestAttention（F020）走同一门控。跨插件只经 Cordis 服务协作，不 value-import 别的插件（静默失效清单第 5 条）。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { ExecutorService, RuntimeService } from '@qiaozhi/orkest-contracts'
import type { CoreStore, OperationLog } from '@qiaozhi/orkest-core-storage'

import { OrkestCapabilities } from './capabilities.ts'
import { OrkestPolicies, PolicyRegistry } from './policies.ts'
import { OrkestCapabilityApi } from './capability-api.ts'
import { ActionRegistry, OrkestActions } from './task-actions.ts'
import { OrkestFacets, OrkestOutputs } from './outputs-service.ts'
import { OrkestProjectsRemote } from './remote-projects.ts'
import { OrkestRuntimeRemote } from './remote-runtime.ts'
import { OrkestWorkspaceRemote } from './remote-workspace.ts'
import { OrkestWorkspace } from './workspace-service.ts'
import { OrkestAttention } from './attention-service.ts'
import { EVIDENCE_DECLARED_EVENT, OUTPUTS_DECLARED_EVENT } from '@qiaozhi/orkest-contracts'
import type { AttachmentsLike } from './workspace-capture.ts'
import { createGitSnapshotBackend, defaultSnapshotRoot } from './workspace-git-backend.ts'
import { subprocessGitRunner } from '@qiaozhi/orkest-workspace-snapshot'
import type { GitRunner } from '@qiaozhi/orkest-workspace-snapshot'
import type { SnapshotBackend } from './workspace-backend.ts'
import { createStoreUsageLog } from './workspace-usage.ts'
import { createScratchPort, scratchRootOf } from './scratch-port.ts'
import { defaultCarrierOf, defaultTierOf, keyPrefixOf } from './config.ts'
import { coreFactsOf, readBuildInfo, storageRootOf } from './core-facts.ts'
import type { Config as CoreConfig } from './config.ts'
import { nativeCarrierOf } from './llm-carrier.ts'
import type { DefaultModelLike, LlmLike } from './llm-carrier.ts'
import { OrkestCapabilitiesRemote, OrkestCoordinatorRemote, OrkestDispatchRemote, OrkestPolicyRemote, OrkestProjectionRemote, OrkestRoomsRemote, OrkestTasksRemote } from './remote.ts'
import { CoreGate } from './gate.ts'
import { migrateThenOpen } from './open-gate.ts'
import { reject } from './rejection.ts'
import { createCoreFacade } from './wiring.ts'
import { START_WAIT_ON_CLOSE_MS } from './close-budget.ts'
import type { CoreFacade } from './wiring.ts'

export * from './logic.ts'
export { OrkestCapabilitiesRemote, OrkestCoordinatorRemote, OrkestDispatchRemote, OrkestPolicyRemote, OrkestProjectionRemote, OrkestRoomsRemote, OrkestTasksRemote } from './remote.ts'
export { Config, DEFAULT_CARRIER_PATTERN } from './config.ts'
export { OrkestCapabilities } from './capabilities.ts'
export { OrkestPolicies, PolicyRegistry } from './policies.ts'
export { OrkestCapabilityApi } from './capability-api.ts'
export { ActionRegistry, OrkestActions } from './task-actions.ts'
export { OrkestFacets, OrkestOutputs } from './outputs-service.ts'
export { OrkestWorkspace } from './workspace-service.ts'
export { OrkestWorkspaceRemote } from './remote-workspace.ts'
export { OrkestProjectsRemote } from './remote-projects.ts'
export { OrkestRuntimeRemote } from './remote-runtime.ts'
export { OrkestAttention } from './attention-service.ts'
export type { OrkestAttentionApi, AttentionView } from './attention-service.ts'
export type { OutputsServiceConfig } from './outputs-service.ts'
export type { OrkestCapabilitiesConfig } from './capabilities.ts'
export { nativeCarrierOf } from './llm-carrier.ts'
export { createCoreFacade } from './wiring.ts'
export { CORE_CLOSE_BUDGET_MS } from './close-budget.ts'
export { parseComboRef } from './combo-ref.ts'
export type { CoreFacade, CoreHost } from './wiring.ts'

export const name = '@qiaozhi/orkest-core-service'

/**
 * Core 存储、F002 执行器与运行时服务、会话持久化（只读打开日志）齐了才装载。
 * `llm`（dsh 原生协调载体）与 `settings` 是**可选**的，不进这里——进了就成了必需，未配模型时整个 core-service 不装载（DOC-081）。
 */
export const inject = ['orkestCoreStorage', 'orkestExecutors', 'orkestRuntimes', 'sessionPersistence'] as const


interface HostContext {
  /** `lease()`：F033 FR-010 的存储租约（启动时取、收尾后还；存储关闭先等租约，有上限）。 */
  orkestCoreStorage: { store: CoreStore; operations: OperationLog; lease?(): () => void }
  orkestExecutors: ExecutorService
  orkestRuntimes: RuntimeService
  sessionPersistence: { open(id: string, access: 'read'): Promise<{ readonly header?: { readonly createdAt?: number }; read(): Promise<{ events: readonly unknown[] }>; close(): Promise<void> }> }
  on(event: 'domain/changed', listener: (change: { domain: string }) => void): () => void
  /** 可选服务现取：不在时返回 undefined（上游约定：optional services use ctx.get）。 */
  get(name: 'llm'): LlmLike | undefined
  get(name: 'agentDefaultModel'): DefaultModelLike | undefined
}


/** dsh 的宿主就绪信号（`appReady`：启动与宿主装配都成功后 commit；已 commit 后再订阅会同步回调）。 */
interface AppReadyLike {
  onReady(listener: () => void): () => void
}

/** core-storage 的实例锁服务（`orkestInstanceLock`，可选：不在时不设锁）。 */
interface InstanceLockLike {
  acquire(): Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }>
  /** 有上限地等锁（重叠重启）；旧版锁服务没有它时退回一次 acquire。 */
  acquireWithin?(options: { readonly signal?: AbortSignal }): Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }>
  /** 锁文件路径（F013 coreFacts 显示；没设锁为 undefined）。 */
  readonly path?: string
}

/** F013：构建时写在产物旁（`scripts/write-build-info.mjs`）；从源码运行时没有它，按 unknown。 */
const BUILD_INFO_URL = new URL('./build-info.json', import.meta.url)

/**
 * F033 T032（FR-010）：激活时**同步**注册全部 Remote（背后是同一个门控层），宿主就绪（`appReady`）后才启动 Core：
 * 取实例锁 → 执行器探测 → 启动对账 / replayHooks / 排期扫描（`startDispatch`，顺序不变）→ 就绪。宿主不提供 `appReady`
 * 时（单测、旅程）立即启动；宿主启动失败（端口冲突等）时 `appReady` 不 commit，Core 不探测、不对账、不写存储。
 * 不得在这里 await 启动（会与宿主 boot 互等）。
 */
export function apply(ctx: Context, config: CoreConfig = {}): void {
  const host = ctx as unknown as HostContext
  const gate = new CoreGate()
  for (const Remote of [OrkestTasksRemote, OrkestRoomsRemote, OrkestDispatchRemote, OrkestProjectionRemote, OrkestCoordinatorRemote, OrkestPolicyRemote, OrkestProjectsRemote, OrkestWorkspaceRemote, OrkestRuntimeRemote]) ctx.plugin(Remote, { gate })

  let facade: CoreFacade | undefined
  let releaseLease: (() => void) | undefined
  const lockWait = new AbortController()
  // F016：执行需要 Evidence 可用——可用性按能力服务现取；能力服务还没起来时按 absent（「执行」不可用）。
  const policies = new PolicyRegistry({
    capabilityState: id => (ctx.get('orkestCapabilities' as never) as OrkestCapabilities | undefined)?.availability(id).state ?? 'absent',
    // F016-CODE-041：policy 只在登记方此刻是已登记且可用能力的 owner 时生效（能力服务没起来 → 一律不生效）。
    ownerCapabilityOf: fiber => (ctx.get('orkestCapabilities' as never) as OrkestCapabilities | undefined)?.ownerCapabilityOf(fiber),
  })
  const start = async (): Promise<void> => {
    const lock = ctx.get('orkestInstanceLock' as never) as InstanceLockLike | undefined
    if (lock !== undefined) {
      let acquired = await lock.acquire()
      if (!acquired.ok && lock.acquireWithin !== undefined) {
        // 重叠重启：旧实例退出慢于新实例启动——有上限地等它放锁，期间接口返回 instance_locked（带 pid 与锁文件路径）。
        gate.hold(reject('instance_locked', acquired.message))
        process.stdout.write(`[orkest] core-service 等待实例锁：${acquired.message}\n`)
        acquired = await lock.acquireWithin({ signal: lockWait.signal })
      }
      if (!acquired.ok) {
        gate.fail(reject('instance_locked', acquired.message))
        process.stdout.write(`[orkest] core-service not started: ${acquired.message}\n`)
        return
      }
    }
    if (gate.closed) return
    releaseLease = host.orkestCoreStorage.lease?.()
    // F015：快照后端经 ctx.subprocess（可选：宿主没有时快照按 git_unavailable 跳过，派工照常）；对象库占用记日志（spec Q-001）。
    const fallbackWorkspace = config.workspace ?? process.cwd()
    // F043：草稿根（配置优先，其次 profile 数据根）；都没有时无项目新工作以 scratch_unavailable 失败，不退回任何目录。
    const profileDir = (ctx.get('profileContext' as never) as { dir?: unknown } | undefined)?.dir
    const scratch = createScratchPort(() => scratchRootOf(config.scratchRoot, typeof profileDir === 'string' ? profileDir : undefined))
    const usage = createStoreUsageLog({ root: defaultSnapshotRoot(), log: line => { process.stdout.write(`${line}\n`) } })
    let git: { readonly sub: unknown; readonly backend: SnapshotBackend } | undefined
    const snapshotBackend = (): SnapshotBackend | undefined => {
      const sub = ctx.get('subprocess' as never) as unknown
      if (sub === undefined || sub === null) return undefined
      if (git?.sub !== sub) git = { sub, backend: createGitSnapshotBackend({ subprocess: sub as never, onSnapshot: () => { usage.tick() } }) }
      return git.backend
    }
    // F042：项目面只读 git 读取的 runner，同样经 ctx.subprocess（#1）；宿主没有时项目面不显示 git 信息
    let projectGit: { readonly sub: unknown; readonly runner: GitRunner } | undefined
    const gitRunner = (): GitRunner | undefined => {
      const sub = ctx.get('subprocess' as never) as unknown
      if (sub === undefined || sub === null) return undefined
      if (projectGit?.sub !== sub) projectGit = { sub, runner: subprocessGitRunner(sub as never) }
      return projectGit.runner
    }
    void usage.start()
    const created = await createCoreFacade({
      store: host.orkestCoreStorage.store,
      operations: host.orkestCoreStorage.operations,
      executors: host.orkestExecutors,
      runtimes: host.orkestRuntimes,
      readSessionEvents: async (sessionId, signal) => {
        signal?.throwIfAborted()
        const handle = await host.sessionPersistence.open(sessionId, 'read')
        try {
          const { events } = await handle.read()
          signal?.throwIfAborted()
          return events
        } finally { await handle.close() }
      },
      // F038（IR-004）：只读打开取日志头创建时间（T001 探针：读句柄不占写所有权、header 直接带 createdAt）。
      readNativeCreatedAt: async sessionId => {
        try {
          const handle = await host.sessionPersistence.open(sessionId, 'read')
          try { return handle.header?.createdAt } finally { await handle.close() }
        } catch { return undefined }
      },
      subscribeChanges: listener => host.on('domain/changed', change => { if (change.domain === 'orkest_core') listener() }),
      fallbackWorkspace,
      scratch,
      snapshotBackend,
      gitRunner,
      llm: nativeCarrierOf({ llm: () => host.get('llm'), defaultModel: () => host.get('agentDefaultModel') }),
      // volatile 字段（F035 FR-004）：配置编辑器改了经 loader/volatile-update 热生效，每次推荐开始时现取。
      defaultCarrier: () => defaultCarrierOf(config),
      keyPrefix: () => keyPrefixOf(config, m => { ctx.logger?.('orkest').warn?.(m) }),
      // F013 #49：只有新建任务 / 新建独立会话、请求不带档时才调。
      defaultTier: () => defaultTierOf(config),
      // F013 IR-002：只供显示（#49 的第三处 defaultTierOf 调用）；数据位置取实际生效的配置（DOC-026）。
      coreFacts: () => coreFactsOf({
        defaultApprovalTier: () => defaultTierOf(config), keyPrefix: () => keyPrefixOf(config), workspace: fallbackWorkspace,
        dataRoot: () => storageRootOf(ctx.get('loader' as never)),
        lockPath: () => (ctx.get('orkestInstanceLock' as never) as InstanceLockLike | undefined)?.path,
        // F046 IR-001：与 F043 scratchRootOf 同源，每次现取。
        profileDir: () => { const dir = (ctx.get('profileContext' as never) as { dir?: unknown } | undefined)?.dir; return typeof dir === 'string' ? dir : undefined },
        build: () => readBuildInfo(BUILD_INFO_URL),
      }),
      isClosed: () => gate.closed,
      policies,
      verifyFindingBrief: (taskId, brief, versions) => {
        const evidence = ctx.get('orkestEvidence' as never) as { verifyFindingBrief?: import('./dispatch-types.ts').DispatchDeps['verifyFindingBrief'] } | undefined
        return evidence?.verifyFindingBrief?.(taskId, brief, versions) === true
      },
      // F015：attachments 是可选服务（不在时覆盖范围外的交付件记 store_unavailable）；结算落盘后发进程内事件。
      attachments: () => ctx.get('attachments' as never) as AttachmentsLike | undefined,
      emitOutputsDeclared: event => { (ctx as unknown as { emit(name: string, payload: unknown): void }).emit(OUTPUTS_DECLARED_EVENT, event) },
      // F016 T007：执行终态、受理处理完后通知能力（Evidence）处理 evidence。
      emitEvidenceDeclared: event => { (ctx as unknown as { emit(name: string, payload: unknown): void }).emit(EVIDENCE_DECLARED_EVENT, event) },
      // F055-CODE-001：服务端从宿主能力与设置状态派生权限上限
      resolveRuntimeAccessMode: () => {
        const policy = ctx.get('orkestRuntimeAccess' as never) as { readonly mode?: unknown } | undefined
        if (policy?.mode === 'readonly' || policy?.mode === 'config_locked' || policy?.mode === 'full') return policy.mode
        const settings = ctx.get('settings' as never) as { readonly writable?: unknown; readonly readOnly?: unknown } | undefined
        if (settings !== undefined && (settings.readOnly === true || settings.writable === false)) return 'config_locked'
        return 'full'
      },
      cliHost: {
        getSettings: () => ctx.get('settings' as never) as import('./cli-host-bridge.ts').HostSettingsLike | undefined,
        getSubprocess: () => ctx.get('subprocess' as never) as import('./cli-host-bridge.ts').HostSubprocessLike | undefined,
        getLoader: () => ctx.get('loader' as never),
        getProfileDir: () => { const dir = (ctx.get('profileContext' as never) as { dir?: unknown } | undefined)?.dir; return typeof dir === 'string' ? dir : undefined },
      },
    })
    facade = created
    // F016 T040（TR-004）：派工进入 submitted / 终态 → 进程内事件，供能力（Evidence）写 Finding 的 sent、排命令核对。
    unsubscribeTransitions = created.dispatch.capability.onTransition(event => { (ctx as unknown as { emit(name: string, payload: unknown): void }).emit('orkest/dispatch-transition', event) })
    // F038（DR-001 / Q-003）：启动对账之后、门开之前逐任务迁移 starred → pinned（顺序见 open-gate.ts）。
    if (!await migrateThenOpen(gate, created)) return
    process.stdout.write('[orkest] core-service ready\n')
    // F011（design §5「启动续做」，DOC-017）：门开之后队列外异步续做 pending 的生命周期操作，续做完成前该作用域持续关闸。
    void created.resumeLifecycle()
  }
  let unsubscribeTransitions: (() => void) | undefined
  let starting: Promise<void> | undefined
  const run = (): void => {
    // 必须 catch：未处理的 rejection 会被宿主 installFailLoud 判为 fatal 带崩整个进程（design §2）。
    starting ??= start().catch((error: unknown) => {
      const reason = error instanceof Error ? error.message : String(error)
      gate.fail(reject('start_failed', `核心服务启动失败：${reason}`))
      process.stdout.write(`[orkest] core-service start failed: ${reason}\n`)
    })
  }
  const appReady = ctx.get('appReady' as never) as AppReadyLike | undefined
  const unsubscribe = appReady === undefined ? undefined : appReady.onReady(run)
  if (appReady === undefined) run()
  // 关停（F033 FR-010）：门控先拒新 → 启动途中的有上限地等一下（之后的写存储步骤由 isClosed 跳过）→ facade.close()
  // （关钩子、停定时器、在途工作最多等 1.5 秒）→ 归还存储租约。Core 合计不超过 2 秒，存储再等租约至多 2.5 秒，整体守住 FR-012 的 3 秒（close-budget.ts）。
  ctx.effect(() => async () => {
    unsubscribeTransitions?.()
    unsubscribe?.()
    lockWait.abort()
    gate.close()
    if (starting !== undefined) await Promise.race([starting, new Promise(resolve => { setTimeout(resolve, START_WAIT_ON_CLOSE_MS).unref() })])
    await facade?.close()
    releaseLease?.()
  }, 'orkest-core-service.close')
  // F015：插件读工作区快照（服务端，委派给 Core facade；就绪前 unavailable）。
  ctx.plugin(OrkestWorkspace, { reader: () => facade?.workspace })
  // F020（IR-001）：插件只读 Core 的提醒（通知插件 inject；背后是同一门控，就绪前 current() 拒绝、changes() 挂起）。
  ctx.plugin(OrkestAttention, { gate })
  // F009：插件能力登记与 availability（自带 inject: ['loader']；loader 不在时它保持 pending，不拖住 Core 其余服务）。
  ctx.plugin(OrkestCapabilities)
  // F016：dispatch.policy 登记服务（同一个登记表交给 Core 的派工路径；行为可用性按 orkestCapabilities 现取）。
  ctx.plugin(OrkestPolicies, { registry: policies })
  ;(ctx as unknown as { inject(deps: readonly string[], fn: (inner: Context & { orkestCapabilities: OrkestCapabilities }) => void): void })
    .inject(['orkestCapabilities'], inner => {
      // F016 T009：能力的任务头动作（登记在调用方 effect 里；列出时按登记者现算归属，能力停用即不再列出）。
      const actions = new ActionRegistry()
      inner.plugin(OrkestActions, { registry: actions })
      inner.plugin(OrkestCapabilitiesRemote, { caps: inner.orkestCapabilities, actions: () => actions.list(fiber => inner.orkestCapabilities.ownerCapabilityOf(fiber)) })
      // F016 T040：插件专用的能力入口（不挂浏览器 Remote 门面；身份按能力登记判定）。
      inner.plugin(OrkestCapabilityApi, { gate })
      // F015：插件写 OutputRef / FacetEnvelope 的入口（写入者经 orkestCapabilities 判定；Core 启动完成前一律 not_ready）。
      const store = () => (facade === undefined ? undefined : host.orkestCoreStorage.store)
      inner.plugin(OrkestOutputs, { store })
      inner.plugin(OrkestFacets, { store })
    })
  process.stdout.write('[orkest] core-service activated\n')
}
