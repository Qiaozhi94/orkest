/**
 * orkestDispatch 测试台：真实存储 + 假执行器 + 手动定时器 + 一个带任务的 Room。
 */
import { CLI_DEFAULT_MODEL, freezeCombo } from '@qiaozhi/orkest-contracts'
import { executionIdOf } from '@qiaozhi/orkest-core-domain'

import { DispatchService, HandoffIntake, RecommendationLanding, TaskService } from '../../src/logic.ts'
import type { ComboFact, LandingDeps, PolicyRegistry, SendResult } from '../../src/logic.ts'
import type { WorkspaceSnapshotsPort } from '../../src/deps.ts'
import { coreFixture } from './core.ts'
import type { CoreFixture } from './core.ts'
import { DSH_NATIVE_STRICT_REASON, FakeExecutors, ManualTimers } from './fake-executors.ts'
import { fakeScratch } from './fake-scratch.ts'
import type { ScratchPort } from '../../src/scratch-port.ts'

export const CODEX = freezeCombo({ executorId: 'codex', configId: 'cli-login', model: 'gpt-5-codex', effort: 'medium' }, { adapter: 'Codex' })
export const CLAUDE = freezeCombo({ executorId: 'claude-code', configId: 'cli-login', model: 'claude-sonnet-4-5', effort: 'high' }, { adapter: 'Claude Code' })
export const ZCODE = freezeCombo({ executorId: 'zcode', configId: 'cli-login', model: 'glm-4.6' }, { adapter: 'zcode' })
/** F007：OpenCode 组合（不可封闭，不当协调载体）。 */
export const OPENCODE = freezeCombo({ executorId: 'opencode', model: 'opencode-go/deepseek-v4.1-flash', effort: 'high' }, { adapter: 'OpenCode' })
/** F008 D1：模型由 zcode 当前默认决定的组合（模型段是占位 `default`）。 */
export const ZCODE_DEFAULT_MAX = freezeCombo({ executorId: 'zcode', model: CLI_DEFAULT_MODEL, effort: 'max' }, { adapter: 'zcode', cliDefaultModel: 'GLM-5.2' })
/** F041：dsh 原生成员组合（`dsh-native//<provider>%2F<model>/<effort>`；执行器已注册时可解析，是否在派工目标清单里由事实决定）。 */
export const NATIVE_MEMBER = freezeCombo({ executorId: 'dsh-native', model: 'deepseek/deepseek-v4' }, { adapter: 'dsh' })
export const NATIVE_MEMBER_HIGH = freezeCombo({ executorId: 'dsh-native', model: 'deepseek/deepseek-v4', effort: 'high' }, { adapter: 'dsh' })
/** F041：原生成员执行器可用时它的组合事实（不可封闭：协调载体另走 ctx.llm，F041 design §9）。 */
/** F052：组合事实带执行器描述的不支持档（与 `ComboFactsSource` 取自描述一致）。 */
const NATIVE_TIERS = { unsupportedTiers: ['strict'], unsupportedTierReasons: { strict: DSH_NATIVE_STRICT_REASON } } as const
export const NATIVE_FACTS: readonly ComboFact[] = [
  { comboRef: NATIVE_MEMBER.comboRef, label: NATIVE_MEMBER.comboLabel, available: true, rateLimits: false, sealed: false, executorId: 'dsh-native', model: 'deepseek/deepseek-v4', ...NATIVE_TIERS },
  { comboRef: NATIVE_MEMBER_HIGH.comboRef, label: NATIVE_MEMBER_HIGH.comboLabel, available: true, rateLimits: false, sealed: false, executorId: 'dsh-native', model: 'deepseek/deepseek-v4', effort: 'high', ...NATIVE_TIERS },
]
const COMBOS = new Map([[CODEX.comboRef, CODEX], [CLAUDE.comboRef, CLAUDE], [ZCODE.comboRef, ZCODE], [OPENCODE.comboRef, OPENCODE], [ZCODE_DEFAULT_MAX.comboRef, ZCODE_DEFAULT_MAX], [NATIVE_MEMBER.comboRef, NATIVE_MEMBER], [NATIVE_MEMBER_HIGH.comboRef, NATIVE_MEMBER_HIGH]])

export const at = (ms = 0) => ({ at: 1_790_000_000_000 + ms, elapsedMs: ms })

/** F005 缺省事实：Codex 与 Claude 都可用、额度可读且充足、可封闭（真实适配器都实现了 openSealed，F007 FR-011）；zcode 不在派工目标清单里。 */
export const DEFAULT_FACTS: readonly ComboFact[] = [
  { comboRef: CODEX.comboRef, label: 'Codex', available: true, rateLimits: true, windows: [{ label: '5h', usedPercent: 10, resetsAt: 1_790_003_600_000 }], sealed: true },
  { comboRef: CLAUDE.comboRef, label: 'Claude Code', available: true, rateLimits: true, windows: [{ label: '5h', usedPercent: 20, resetsAt: 1_790_003_600_000 }], sealed: true },
]

/** F005 装配：派工服务带协作元信息来源，并按生产顺序（start 之前）登记 handoff。事实可在用例里改。 */
export interface F005Options {
  facts: () => readonly ComboFact[] | Promise<readonly ComboFact[]>
  /** 情形 ④ 的出口（协调者的替身）。 */
  onQuotaReplan?: LandingDeps['onQuotaReplan']
  /** F033 T052：受理与落推荐的三态读取（缺省退回 `facts`，已验证口径）。 */
  read?: LandingDeps['readComboFacts']
  /** F040 T031：交付收到 incompatible_version 时的组合事实重探（生产：`facts.probeOnce()`）。 */
  reprobe?: () => Promise<void>
}

/** F015：工作区快照服务的工厂（每次「重启」用重开的存储新建一个；后端替身跨重启保留）。 */
export type SnapshotsFactory = (deps: { readonly store: CoreFixture['store']; readonly now: () => string; readonly fallbackWorkspace: string }) => WorkspaceSnapshotsPort

export async function dispatchHarness(options: { verifyFindingBrief?: NonNullable<import('../../src/dispatch-types.ts').DispatchDeps['verifyFindingBrief']>; rebuild?: (executionId: string) => Promise<void>; availabilityTtlMs?: number; f005?: F005Options; wrapStore?: (store: CoreFixture['store']) => CoreFixture['store']; snapshots?: SnapshotsFactory; policies?: PolicyRegistry; scratch?: ScratchPort } = {}) {
  const fixture = await coreFixture()
  // F043：草稿端口代表文件系统，「重启」前后共用同一个；缺省内存假端口（根 /scratch），需要真实落盘的用例注入 createScratchPort。
  const scratch = options.scratch ?? fakeScratch()
  // F016：dispatch.policy 登记表并入 Core 依赖（派工、受理、落推荐共用）。
  const base = options.policies === undefined ? fixture : { ...fixture, policies: options.policies }
  const executors = new FakeExecutors()
  const timers = new ManualTimers()
  const f005 = options.f005
  const wrap = options.wrapStore ?? (s => s)
  const comboFacts = f005 === undefined ? undefined : async () => f005.facts()
  const snapshotsOf = (fixture: CoreFixture) => options.snapshots === undefined ? {} : { workspaceSnapshots: options.snapshots({ store: wrap(fixture.store), fallbackWorkspace: '/repo', now: fixture.now }) }
  const snapshots = snapshotsOf(base)
  const read = f005?.read === undefined ? {} : { readComboFacts: f005.read }
  const dispatch = new DispatchService({
    ...(options.verifyFindingBrief && { verifyFindingBrief: options.verifyFindingBrief }),
    ...base, store: wrap(base.store), executors, timers, fallbackWorkspace: '/repo', scratch, resolveCombo: ref => COMBOS.get(ref), resubscribeDelayMs: 1,
    readSessionEvents: executors.readSessionEvents, readWorkspaceFile: executors.readWorkspaceFile, runtimes: executors,
    ...(options.rebuild === undefined ? {} : { rebuild: options.rebuild }),
    ...(options.availabilityTtlMs === undefined ? {} : { availabilityTtlMs: options.availabilityTtlMs }),
    ...(comboFacts === undefined ? {} : { comboFacts }), ...snapshots,
    ...(f005?.reprobe === undefined ? {} : { reprobeComboFacts: f005.reprobe }),
  })
  const intake = comboFacts === undefined ? undefined : new HandoffIntake({ ...base, comboFacts, ...read, isReady: () => dispatch.isReady })
  if (intake !== undefined) dispatch.registerHostTools(intake.registration())
  const landingOf = (deps: typeof base, target: DispatchService, via: HandoffIntake | undefined) => comboFacts === undefined ? undefined
    : new RecommendationLanding({
      ...deps, comboFacts, ...read, ...(f005?.onQuotaReplan === undefined ? {} : { onQuotaReplan: f005.onQuotaReplan }),
      ...(via === undefined ? {} : { waitIntake: (id: string) => via.idle(id) }),
    }, target)
  const landing = landingOf(base, dispatch, intake)
  landing?.attach()
  dispatch.markReady()
  // 收尾先停事件流订阅，再关存储：否则订阅循环会在已关闭的存储上反复重试。
  const f = { ...base, close: async () => { dispatch.close(); await base.close() } }
  const { task, room } = await new TaskService(f).createTask({ goal: '把 README 的安装段补全', idempotencyKey: 'k-1' })
  // F033：缺省行为改由行为组合实例推出（实现结算后默认检视、冷启动新成员）。这里的用例测的是会话 / 交付机制，显式钉住「实现」。
  const send = (clientMessageId: string, body: string, refs: readonly string[] = [CODEX.comboRef]) =>
    dispatch.send({ roomId: room.room_id, clientMessageId, body, mentions: refs.map(comboRef => ({ comboRef })), mode: 'implement' })
  const elapse = async () => { timers.fireAll(); await dispatch.idle() }
  /** 发一条 @ 并让它交付，返回 Dispatch 与会话 id。 */
  const dispatched = async (clientMessageId = 'm-1', body = '@codex 干活', refs?: readonly string[]) => {
    const r: SendResult = await send(clientMessageId, body, refs)
    if (!r.ok) throw new Error(`${r.code}: ${r.message}`)
    await elapse()
    const d = r.dispatches[0]!
    const exec = f.store.get('executions', executionIdOf(d.dispatch_id))
    if (exec === undefined) throw new Error('execution not written')
    return { dispatchId: d.dispatch_id, executionId: exec.execution_id, sessionId: exec.executor_session_id }
  }
  /** 注入事件并等绑定处理完。 */
  const emit = async (sessionId: string, event: Parameters<FakeExecutors['emit']>[1]) => { executors.emit(sessionId, event); await settleSoon(dispatch) }
  /**
   * 模拟进程崩溃后重启：丢掉当前服务（不做任何收尾写入），在同一存储目录上新开一个服务并跑启动对账。
   * 执行器替身跨「重启」保留（它代表本机的 CLI 会话与 dsh session 日志）。可连续重启：每次都接着上一次重启后的实例。
   */
  let current: { readonly fixture: CoreFixture; readonly service: DispatchService } = { fixture: base, service: dispatch }
  /** F037：`logReader: false` 模拟没有日志读取器的装配（生产必有，见 F037 design §0）。 */
  const restart = async (beforeStart?: () => void, opts: { readonly logReader?: boolean } = {}) => {
    current.service.close()
    const reopened = await current.fixture.reopen()
    const restartTimers = new ManualTimers()
    const reopenedSnapshots = snapshotsOf(reopened)
    const again = new DispatchService({
      ...reopened, store: wrap(reopened.store), executors, timers: restartTimers, fallbackWorkspace: '/repo', scratch, resolveCombo: ref => COMBOS.get(ref), resubscribeDelayMs: 1,
      ...(opts.logReader === false ? {} : { readSessionEvents: executors.readSessionEvents }),
      readWorkspaceFile: executors.readWorkspaceFile, runtimes: executors, adapterWaitMs: 2_000, ...(comboFacts === undefined ? {} : { comboFacts }),
      ...reopenedSnapshots,
    })
    const againIntake = comboFacts === undefined ? undefined : new HandoffIntake({ ...reopened, comboFacts, ...read, isReady: () => again.isReady })
    if (againIntake !== undefined) again.registerHostTools(againIntake.registration())
    beforeStart?.()
    const summary = await again.start()
    landingOf(reopened, again, againIntake)?.attach()
    current = { fixture: reopened, service: again }
    return { snapshots: reopenedSnapshots.workspaceSnapshots, f: { ...reopened, close: async () => { again.close(); await reopened.close() } }, dispatch: again, summary, timers: restartTimers }
  }
  return { f, executors, timers, dispatch, task, room, send, elapse, dispatched, emit, restart, intake, landing, snapshots: snapshots.workspaceSnapshots, scratch }
}

async function settleSoon(dispatch: DispatchService): Promise<void> {
  for (let i = 0; i < 5; i++) { await new Promise(r => setTimeout(r, 2)); await dispatch.idle() }
}
