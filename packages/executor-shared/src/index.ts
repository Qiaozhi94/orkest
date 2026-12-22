/**
 * `@qiaozhi/orkest-executor-shared` — 执行器共享层（插件行 + 库）。
 *
 * 双重身份（design §2）：作为**库**被两个适配器 value-import（同属一个能力的实现细节），
 * 作为**插件行**提供 `ctx.orkestExecutors` / `ctx.orkestRuntimes` 两个服务。
 *
 * 本包是唯一把执行事件写进 dsh session 的地方（路径①），也是唯一持有会话所有权的地方。
 */

import { idleRecycleMinutesOf, probeTimeoutOf } from './config.ts'
import type { Config } from './config.ts'
import type { Context } from '@deepseek-ai/cordis'
import type { MemberProcessInfo, RuntimeService } from '@qiaozhi/orkest-contracts'
import { registerTakeoverCommand } from './command.ts'
import { defineDiagnosticCommands } from './diagnostics.ts'
import type { CommandsRegistryLike } from './command.ts'
import { ExecutorServiceFacade, RuntimeServiceFacade, type ExecutorServiceHost } from './facades.ts'
import { ExecutorRegistry } from './registry.ts'
import { RuntimeInfoProvider } from './runtime.ts'
import { createOwnedSessionStore } from './owned-session.ts'
import type { OwnedSessionStore } from './owned-session.ts'
import { claimOnActivation, isSessionTakenOver, recordClaimOutcomes, releaseSession, retryConflictedClaims, startupClaimFailureOf, takeoverSession } from './takeover.ts'
import type { PersistedHandleLike, SessionsServiceLike, AgentsServiceLike, TakeoverDeps } from './takeover.ts'
import { releaseClaimedHandles } from './session-release.ts'
import { lockGatedStore } from './locked-store.ts'
import { RELEASE_ALL_TIMEOUT_MS, withinBudget } from './budget.ts'
import { createTakeoverRunner } from './takeover-runner.ts'
import { hostScope } from './host-scope.ts'
import { claimUnderLock, guardTakeoverWithLock, scheduleStartupClaim } from './startup-claim.ts'
import { settleStartupClaim } from './startup-gate-state.ts'
import { noteArchiveStop } from './stop-request.ts'
import type { AppReadyLike, InstanceLockLike } from './startup-claim.ts'
import type { StoredSessionHandleLike } from './registry.ts'

export * from './types.ts'
export * from './owned-session.ts'
export * from './takeover.ts'
import { IdleRecycler } from './idle-recycler.ts'
import { MEMORY_CACHE_MS, MemberMemory } from './process-memory.ts'
import { WindowsMemoryReader } from './process-memory-windows.ts'
export * from './session-release.ts'
export * from './mapping.ts'
export * from './telemetry.ts'
export * from './delivery.ts'
export * from './events.ts'
export * from './agent.ts'
export * from './command.ts'
export * from './diagnostics.ts'
export * from './registry.ts'
export * from './admission-gate.ts'
export * from './takeover-runner.ts'
export * from './runtime.ts'
export * from './startup-claim.ts'

/** Cordis 插件名。 */
export const name = 'orkest-executor-shared'

/** 需要的宿主服务：agents / sessions / storageDomain 齐了才装载。 */
export const inject = ['agents', 'sessions', 'storageDomain'] as const

/** 行配置（Schemastery，F013 T008：可在 dsh 设置里改的字段为 volatile，见 `config.ts`）。 */
export { Config, idleRecycleMinutesOf, probeTimeoutOf } from './config.ts'

export type { ExecutorServiceHost } from './facades.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 执行器注册表与执行入口（F003 的 Dispatch 消费）。 */
    orkestExecutors: ExecutorServiceHost
    /** 本机运行时信息。 */
    orkestRuntimes: RuntimeService
  }
}

/** 宿主 dsh 服务的最小结构视图（真实服务更宽，这里只声明用到的成员）。 */
interface HostContext {
  readonly agents: AgentsServiceLike
  readonly sessions: SessionsServiceLike
  readonly storageDomain: { open(spec: unknown): Promise<unknown> }
  readonly sessionPersistence?: {
    open(id: string, access: 'read' | 'write'): Promise<PersistedHandleLike>
    create(header: unknown, options?: { inheritedEventCount?: number }): Promise<StoredSessionHandleLike>
    flush(): Promise<void>
  }
  readonly commands?: CommandsRegistryLike
  readonly logger?: { info(message: string): void; warn(message: string): void; debug?(message: string): void }
}


/**
 * 装配整个共享层。
 * @param ctx - 宿主上下文。
 * @param config - 行配置。
 */
export function apply(ctx: Context, config: Config = {}): void {
  try {
    wire(ctx, config)
  } catch (error: unknown) {
    // F036（design §5 结算时点）：接线完成前抛错，启动 claim 永不会跑——结算，别让启动门控等满上限。
    settleStartupClaim()
    throw error
  }
}

function wire(ctx: Context, config: Config): void {
  const host = ctx as unknown as HostContext
  const runtimeId = config.runtimeId ?? 'local'
  const log = (message: string): void => {
    host.logger?.info(message)
    // F001 已验证：dsh web 下 ctx.logger 不刷新到控制台，故同时写 stdout。
    process.stdout.write(`${message}\n`)
  }
  /** 调试级日志只进宿主 logger（不写 stdout）；logger 没有 debug 时丢弃（F052 FR-006：会话撤下后的迟到写入）。 */
  const debug = (message: string): void => { host.logger?.debug?.(message) }

  // BUG-20260929011：agent 作用域必须用宿主那份 dsh-scope；退回自带副本时说清后果，不静默。
  const scope = hostScope()
  if (scope.source === 'host') log(`[orkest] 成员 agent 作用域取自宿主的 dsh-scope：${scope.detail}`)
  else {
    const warning = `[orkest] 未能解析宿主的 dsh-scope，退回自带副本：dsh 插件按成员登记的提示片段 / 工具 / 监听器会落到全局层，第二个成员起撞名、重启后接管失败（BUG-20260929011）。原因：${scope.detail}`
    host.logger?.warn(warning)
    process.stdout.write(`${warning}\n`)
  }

  // 可选服务必须经 `ctx.get(...)` 读：直接 `ctx.x` 在未 inject 时会抛
  // 「cannot get property … without inject」（本机 boot 实测）。
  const commands = ctx.get('commands') as CommandsRegistryLike | undefined
  const persistence = ctx.get('sessionPersistence') as HostContext['sessionPersistence']

  /** F033 FR-011：core-storage 的实例锁（可选服务，现取：装载顺序不定）；不在时维持现状。 */
  const instanceLock = (): InstanceLockLike | undefined => ctx.get('orkestInstanceLock' as never) as InstanceLockLike | undefined

  // BUG-20261007008：卸载时的会话释放（写 released）完成之前，存储域不得被任何一方关掉（有上限，与释放同一预算再加余量）。
  let releaseDone: () => void = () => {}
  const released = new Promise<void>(resolve => { releaseDone = resolve })
  const opened = createOwnedSessionStore(host.storageDomain, runtimeId, {
    beforeDomainClose: async () => { await withinBudget(released, RELEASE_ALL_TIMEOUT_MS + 500) },
  })
  // F033-CODE-028：执行器存储域持锁后才打开（按需、幂等；细节见 locked-store.ts）。
  const gated = lockGatedStore(opened, instanceLock, log)
  const store: OwnedSessionStore = gated.store

  /**
   * 接管入口：幂等闸与并发合流在 `createTakeoverRunner` 里，**副作用（拉起 CLI）排在闸之后**
   * ——原来的顺序会让重复 / 并发接管在闸前各多起一个进程（检视 F002-CODE-007）。
   */
  const takeoverDeps = (): TakeoverDeps => ({
    persistence: persistence as never,
    sessions: host.sessions,
    agents: host.agents,
    store,
    runtimeId,
    makeAgent: neverAgent,
    log,
  })

  const takeover = guardTakeoverWithLock(createTakeoverRunner({
    record: sessionId => store.get(sessionId),
    alreadyTakenOver: sessionId => persistence !== undefined && isSessionTakenOver(takeoverDeps(), sessionId),
    open: async (record, opts) => {
      if (persistence === undefined) throw new Error('本 profile 没有 sessionPersistence：无法接管（写所有权无法取得）')
      // 宿主工具随接管带上（F005 T030，DOC-083）：由注册表统一拉起，与 start 同一份登记。
      // F018 IR-004：跨实例分支的审批档从这里进 openForTakeover（与同实例复活同一入口）。
      return registry.openForTakeover(record, opts)
    },
    abandoned: sessionId => { registry.abandonHostTools(sessionId) },
    attach: async (sessionId, opened) => {
      await takeoverSession({
        persistence: persistence as never,
        sessions: host.sessions,
        agents: host.agents,
        store,
        runtimeId,
        // register/start 都交给 takeover 的生命周期：它注册完我们再起泵。
        makeAgent: (session, id) => registry.adopt(id, session, opened, undefined, undefined, undefined, {
          register: false,
          start: false,
          // 恢复出的会话已有旧轮：映射器接着编号（BUG-20261005004）。
          restored: session.snapshotEvents?.(0) ?? [],
        }),
        log,
      }, sessionId)
      registry.activate(sessionId)
    },
    log,
  }), instanceLock)

  let runtimeProvider: RuntimeInfoProvider | undefined
  const registry = new ExecutorRegistry({
    runtimeId,
    onMemberActivity: () => { runtimeProvider?.notifyChanged() },
    probeTimeoutMs: () => probeTimeoutOf(config), // F013 T008：每次探测现读
    parentCtx: ctx,
    agents: host.agents as never,
    sessions: host.sessions as never,
    store,
    takeover,
    // 没有它，执行器创建的会话永远不会落盘（dsh 只给 agent-loop 自己的会话建句柄）。
    ...(persistence === undefined ? {} : { persistence }),
    // 释放必须走 takeover.ts 的 releaseSession：它负责关闭写句柄并置 released，
    // 否则下次启动的 claim 会撞上「已被另一个 handle 持有」（实测过的死锁）。
    releaseSession: async (sessionId: string) => {
      if (persistence === undefined) return
      await releaseSession({ persistence, sessions: host.sessions, agents: host.agents, store, runtimeId, makeAgent: neverAgent, log }, sessionId)
    },
    log,
    debug,
  })

  // F035-CODE-007：dsh 归档的停止在发布时点归因（同步监听，与 AgentRegistry 调 cancel 同在一个同步轮，见 stop-request.ts）。
  ;(ctx as unknown as { on(event: 'workspace/session-stop', listener: (request: { sessionId: string }) => void): () => void })
    .on('workspace/session-stop', ({ sessionId }) => { noteArchiveStop(sessionId) })

  const service = new ExecutorServiceFacade(ctx, registry, sessionId => startupClaimFailureOf({ store }, sessionId), id => { runtimeProvider?.notifyChanged(id) })
  // F014 T012：空闲成员进程回收（每分钟扫一次；只结束进程、不释放会话，#19）。
  const recycler = new IdleRecycler({
    sessionIds: () => registry.memberSessionIds(), member: id => registry.idleFacts(id), recycle: id => registry.recycleSession(id),
    now: Date.now, thresholdMinutes: () => idleRecycleMinutesOf(config), log, onChange: () => { runtimeProvider?.notifyChanged() },
  })
  const stopRecycler = recycler.start()
  ctx.effect(() => stopRecycler, 'orkest-executor-shared.idle-recycler')
  // F014 T014：运行时信息按执行器挂上成员进程（状态、空闲起点、内存读数、能否回收）。
  const memory = new MemberMemory(registry.memberMarks, {
    windows: new WindowsMemoryReader({
      cacheMs: MEMORY_CACHE_MS, onRefreshed: () => { runtimeProvider?.notifyChanged() },
      // 经 orkestRunner（ctx.subprocess，#1）；可选服务现取，不在时读不出。
      exec: async (argv, timeoutMs) => {
        const runner = ctx.get('orkestRunner' as never) as { run(spec: { argv: readonly string[]; cwd: string; timeoutMs: number }): Promise<{ code: number | null; lines: readonly string[]; timedOut: boolean }> } | undefined
        if (runner === undefined) return { exitCode: null, stdout: '' }
        const r = await runner.run({ argv, cwd: process.cwd(), timeoutMs })
        return { exitCode: r.timedOut ? null : r.code, stdout: r.lines.join('\n') }
      },
    }),
  })
  const memberProcesses = (executorId: string): readonly MemberProcessInfo[] => registry.memberSessionIds().flatMap(id => {
    const facts = registry.idleFacts(id)
    const state = facts === undefined || facts.executorId !== executorId ? undefined : recycler.stateOf(id, facts)
    if (facts === undefined || state === undefined) return []
    const idleSince = state === 'idle' ? recycler.idleSinceOf(id) : undefined
    const rssBytes = state === 'running' || state === 'idle' ? memory.rssOf(id) : undefined
    return [{ sessionId: id, state, ...(idleSince === undefined ? {} : { idleSince }), ...(rssBytes === undefined ? {} : { rssBytes }), recyclable: facts.resume === true && facts.recyclable }]
  })
  runtimeProvider = new RuntimeInfoProvider({ runtimeId, executors: registry, idleRecycleMinutes: () => idleRecycleMinutesOf(config), memberProcesses, observedTools: id => registry.observedToolsOf(id), probeTimeoutMs: () => probeTimeoutOf(config) })
  new RuntimeServiceFacade(ctx, runtimeProvider)
  // F050 T019：注册、注销、描述符更新（agy 账号增删改名）经同一条通知链推运行时视图（Core 失效组合缓存、重建清单）。
  const offRegistryChange = wireRegistryChange(registry, runtimeProvider)
  ctx.effect(() => offRegistryChange, 'orkest-executor-shared.registry-change')

  // 卸载顺序：先释放会话（关写句柄、置 released），再关存储域——反过来会让
  // markState('released') 撞上已关闭的域。
  // F033-CODE-029：已注册 agent 的会话由 releaseAll 释放；只 claim 未接管的写句柄同时释放（共用 FR-012 的 3 秒上限）。
  ctx.effect(() => async () => {
    try {
      const claimedOnly = persistence === undefined ? Promise.resolve() : releaseClaimedHandles(takeoverDeps())
      await Promise.all([service.releaseAll(), withinBudget(claimedOnly, RELEASE_ALL_TIMEOUT_MS)])
    } finally {
      releaseDone()
    }
    if (gated.everOpened()) await opened.close()
  }, 'orkest-executor-shared.dispose')

  if (commands !== undefined) {
    // F008-CODE-006：命令走注册表的接管入口——resume 能力闸（FR-007）与 #19 同实例复活与续派、重启对账同一道；
    // 直接调接管编排会绕过能力闸，对 resume 为 false 的执行器（zcode）拉起进程去续接一个续不了的会话。
    registerTakeoverCommand(commands, { takeover: sessionId => registry.takeover(sessionId) })
    // F002 期的诊断面（design §6）：没有工作面之前，这是唯一的人工可读入口。
    for (const definition of defineDiagnosticCommands({
      runtimeInfo: () => runtimeProvider.local(),
      start: (executorId, prompt) => registry.start({ executorId, workspace: process.cwd(), prompt }),
      workspace: process.cwd(),
    })) {
      commands.register(definition)
    }
  } else {
    log('[orkest] commands 服务不可用：/orkest-takeover 与诊断命令未注册（服务方法仍可用）')
  }

  // F003 T037 ⑤：激活即 claim 全部 OwnedSession（含 released），不再受 takeoverOnBoot 门控。
  // F033 FR-011：claim 以持有 Orkest 实例锁为前提，拿不到锁就不接管任何会话。
  // F033-CODE-004：claim 在锁服务可用时立即执行、不等 appReady（时点规则见 scheduleStartupClaim）；真正接管仍在就绪之后。
  const claimDeps: TakeoverDeps = {
    persistence: persistence as never,
    sessions: host.sessions,
    agents: host.agents,
    store,
    runtimeId,
    // claim 只取写所有权，不注册 agent；真正接管的四步走 takeover(sessionId)。
    makeAgent: () => { throw new Error('启动 claim 不构造 agent：接管必须显式调用 takeover(sessionId)') },
    log,
  }
  const claimRetry = new AbortController()
  ctx.effect(() => () => { claimRetry.abort() }, 'orkest-executor-shared.claim-retry')
  // F036 FR-002：首轮列出的会话（整轮抛错时它们都以整轮失败计入成员卡）。
  let listed: readonly string[] = []
  const runStartupClaim = (): void => { void claimUnderLock({ lock: instanceLock, claim: () => claimOnActivation(claimDeps, ids => { listed = ids }), log, signal: claimRetry.signal })
    .then(async out => {
      if (out.kind !== 'claimed') return
      log(`[orkest] 启动接管：${out.outcomes.map(o => `${o.sessionId}=${o.state}`).join(', ')}`)
      recordClaimOutcomes(claimDeps, out.outcomes)
      // BUG-20261005001：写所有权被占的退避重试（旧实例退出慢于新实例启动时，它的内核锁要几秒才放）；接在持锁的首轮之后，
      // 读写同样经持锁后才打开的存储（locked-store.ts，F033-CODE-028）。
      if (!out.outcomes.some(o => o.conflict === true)) return
      const retried = await retryConflictedClaims(claimDeps, out.outcomes, { signal: claimRetry.signal })
      log(`[orkest] 启动接管重试：${retried.map(o => `${o.sessionId}=${o.state}`).join(', ')}`)
      recordClaimOutcomes(claimDeps, retried)
    })
    .catch(error => {
      log(`[orkest] 启动接管失败：${String(error)}`)
      // 列出之后才抛：已列出的会话都计入；列出本身失败（store.list() 抛错）没有逐会话事实，只留日志（design §4）。
      const reason = `启动接管整轮失败：${error instanceof Error ? error.message : String(error)}`
      recordClaimOutcomes(claimDeps, listed.map(sessionId => ({ sessionId, state: 'failed' as const, reason })))
    })
    // F036：首轮结论（locked / 抛错 / 无冲突）或冲突重试结束即结算，启动门控随之打开、Web 服务才监听。
    .finally(settleStartupClaim) }
  const offClaim = scheduleStartupClaim({
    onLockService: run => {
      const fork = (ctx as unknown as { inject(deps: readonly string[], fn: () => void): { dispose(): void } }).inject(['orkestInstanceLock'], () => { run() })
      return () => { fork.dispose() }
    },
    hasLockService: () => instanceLock() !== undefined,
    appReady: ctx.get('appReady' as never) as AppReadyLike | undefined,
    run: runStartupClaim,
  })
  // F036：卸载也结算——claim 不会再跑，门控不必等满上限。
  ctx.effect(() => () => { offClaim(); settleStartupClaim() }, 'orkest-executor-shared.startup-claim')
}

/** 释放路径不构造 agent：`releaseSession` 只注销并关句柄，factory 不会被调用。 */
function neverAgent(): never {
  throw new Error('releaseSession 不构造 agent')
}

/**
 * F050 T019：注册集合 / 描述符变化 → 运行时视图推送（与成员活动同一出口）。
 * @param registry - 执行器注册表。
 * @param runtimeProvider - 运行时信息提供者。
 * @returns 退订函数。
 */
function wireRegistryChange(registry: ExecutorRegistry, runtimeProvider: RuntimeInfoProvider): () => void {
  return registry.onChange(() => { runtimeProvider.notifyChanged() })
}
