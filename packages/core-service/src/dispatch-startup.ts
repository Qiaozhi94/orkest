/**
 * F005 — orkestDispatch 与 orkestCoordinator 一侧的启动顺序（design §5、DQ-023，DOC-083）。生产装配（wiring.ts）与旅程测试台共用这一个函数，
 * 顺序只在这里写一次：
 *
 * 1. 在执行器服务上登记宿主工具——必须在启动对账之前：对账经 takeover 拉起的进程也要带上 handoff；
 * 2. `dispatch.start()`（启动对账，之后就绪）；
 * 3. 建 orkestCoordinator，先把重启残留的 pending 协调调用落为 failed(interrupted)——必须在补发扫描之前，否则补发新建的 pending 调用
 *    会被误判为残留；再注册提交监听器（即时过期）与终态监听器（单独派工落推荐、并行组汇合后仲裁）；
 * 4. `replayHooks()`：对账期间与「写完终态即崩溃」丢掉的通知在这里补上——必须在监听器之后，否则补发没人接；
 * 5. not_before 启动扫描：已过点的立即检查，未过点的重新布置（T020）。
 *
 * F033 FR-010：各步之间检查 `isClosed`——启动途中宿主开始关停，就跳过其后会写存储的步骤（对账、清理残留、补发、扫描），
 * 只建对象不做 I/O，返回的 `stop()` 照常可调用。顺序本身不变（`startup-order.test.ts` 守）。
 *
 */
import type { ExecutorService } from '@qiaozhi/orkest-contracts'
import { isSubjectCandidate } from '@qiaozhi/orkest-core-domain'
import type { Dispatch } from '@qiaozhi/orkest-core-domain'

import { CoordinatorService } from './coordinator.ts'
import type { NativeCarrier } from './coordinator-call.ts'
import type { CoreDeps } from './deps.ts'
import type { DispatchService } from './dispatch.ts'
import type { ReadComboFacts } from './availability-check.ts'
import type { ComboFact, Timers } from './dispatch-types.ts'
import { GroupArbitration } from './group-arbitration.ts'
import { HandoffIntake } from './handoff-intake.ts'
import { RecommendationLanding } from './recommendation-landing.ts'
import { ScheduleTimer } from './schedule-timer.ts'

const REAL_TIMERS: Timers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: handle => { clearTimeout(handle as ReturnType<typeof setTimeout>) },
}

export interface DispatchStartup {
  /** handoff 校验与落推荐时的事实（派工目标清单与额度）。 */
  readonly comboFacts: () => Promise<readonly ComboFact[]>
  /** F033 FR-016：校验路径的三态读取（确认、handoff、落推荐、仲裁、排期）；缺省退回已验证口径的 `comboFacts`。 */
  readonly readComboFacts?: ReadComboFacts
  /** CLI 载体的封闭执行（`ctx.orkestExecutors`）；`list` 用来区分执行器离线与载体过期（F005-CODE-025）。 */
  readonly executors?: Pick<ExecutorService, 'runSealed'> & Partial<Pick<ExecutorService, 'list'>>
  /** dsh 原生载体；缺失时解析到原生的协调调用落 failed(llm_unavailable)。 */
  readonly llm?: NativeCarrier
  /** `Config.coordinator.defaultCarrier`。 */
  readonly defaultCarrier?: () => string | undefined
  readonly callTimeoutMs?: number
  /** 排期定时器用的定时器（缺省真实定时器；测试注入手动定时器）。 */
  readonly timers?: Timers
  /** F033：宿主是否已开始关停（启动途中关停则跳过其后的写存储步骤）。 */
  readonly isClosed?: () => boolean
  /** F015：工作区目录（handoff.outputs 的存在性与越界判定）。 */
  readonly fallbackWorkspace?: string
}

export interface StartedDispatch {
  readonly coordinator: CoordinatorService
  readonly schedule: ScheduleTimer
  /** F015：交付件结算前等受理（`HandoffIntake.idle`）。 */
  readonly intake: HandoffIntake
  /** 收尾：退订监听器、清除宿主工具登记。 */
  stop(): void
}

/** 按固定顺序启动。 */
export async function startDispatch(dispatch: DispatchService, deps: CoreDeps, startup: DispatchStartup): Promise<StartedDispatch> {
  const aborted = (): boolean => startup.isClosed?.() === true
  const read = startup.readComboFacts === undefined ? {} : { readComboFacts: startup.readComboFacts }
  const intake = new HandoffIntake({
    ...deps, comboFacts: startup.comboFacts, ...read, isReady: () => dispatch.isReady,
    ...(startup.fallbackWorkspace === undefined ? {} : { fallbackWorkspace: startup.fallbackWorkspace }),
  })
  dispatch.registerHostTools(intake.registration())
  // F016-CODE-039：终态的派工迁移通知先等受理（与落推荐、evidence-declared 同一口径）。
  dispatch.capability.setWaitIntake(executionId => intake.idle(executionId))
  if (!aborted()) await dispatch.start()
  const schedule = new ScheduleTimer({ ...deps, comboFacts: startup.comboFacts, ...read, timers: startup.timers ?? REAL_TIMERS }, dispatch)
  const arm = (d: Dispatch): void => { if (d.not_before !== undefined) schedule.arm(d) }
  const coordinator = new CoordinatorService({
    ...deps, comboFacts: startup.comboFacts, ...read, onProposed: arm,
    ...(startup.executors === undefined ? {} : { executors: startup.executors }), ...(startup.llm === undefined ? {} : { llm: startup.llm }),
    ...(startup.defaultCarrier === undefined ? {} : { defaultCarrier: startup.defaultCarrier }),
    ...(startup.callTimeoutMs === undefined ? {} : { callTimeoutMs: startup.callTimeoutMs }),
  }, dispatch)
  if (!aborted()) await coordinator.failInterrupted()
  // F033 T042：带推荐关联的发送交给协调服务（草稿即确认）。
  dispatch.setRecommendationConfirmer(input => coordinator.confirmBySend(input))
  const landing = new RecommendationLanding({
    ...deps, comboFacts: startup.comboFacts, ...read, onProposed: arm, onQuotaReplan: async d => { await coordinator.quotaReplan(d) },
    waitIntake: executionId => intake.idle(executionId),
  }, dispatch)
  const groups = new GroupArbitration({
    ...deps, comboFacts: startup.comboFacts, ...read, propose: input => dispatch.propose(input), runSystemCall: request => coordinator.runSystemCall(request), onProposed: arm,
    waitIntake: executionId => intake.idle(executionId),
  })
  const detach = aborted() ? [] : [coordinator.attach(), landing.attach(), dispatch.onTerminal(async d => { if (isSubjectCandidate(d)) await groups.onMemberTerminal(d) })]
  if (!aborted()) await dispatch.replayHooks()
  // F016：执行结果已写、推荐没落（崩在两步之间）→ 补落（确定性 id，重跑安全）。
  if (!aborted()) await dispatch.capability.replayOutcomeRecommendations()
  if (!aborted()) await schedule.scan()
  return {
    coordinator,
    schedule,
    intake,
    stop() {
      schedule.close()
      for (const d of detach) d()
      dispatch.registerHostTools(null)
      dispatch.capability.setWaitIntake(undefined)
      dispatch.setRecommendationConfirmer(undefined)
    },
  }
}
