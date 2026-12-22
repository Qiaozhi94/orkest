/**
 * F005 T019 — `orkestCoordinator` 的推荐动作：确认（原样 / 修改后）、拒绝，以及同 Task / Room 有新提交时的即时过期
 * （design §4「Core 服务」、§5「确认时的重新校验」「并发」；FR-005，DOC-065 / 074 / 086）。
 *
 * 确认 = 前提校验（本模块）+ `orkestDispatch.startProposed`（写入）。校验的是「现在派出去行不行」，与推荐当初的动作无关：
 * 一律按 `next_member` 的规则集校验最终的组合与模式（`validateConfirm`），另加未到点（not_yet_due）、目标成员已离开（member_left）、
 * 目标成员在飞（F003 `member_in_flight`）。组合的两个码分工：推荐里**原有**的组合失效 → `precondition_changed(combo_unknown)`（前提变了）；
 * 修改后**新填**的组合不在清单 → `unknown_target`（输入错了，与 F003 send 同码）。
 *
 * 已在确认中（dispatch_start operation 已存在）或已不是 proposed 的，不再校验，交给 `startProposed` 按幂等键判定（DOC-046）。
 * 确认与过期竞争：两者都在派工服务的串行队列里写，先写的赢，后到的一方收到 `not_proposed`。
 */
import { CLI_DEFAULT_MODEL, normalizeNativeRef } from '@qiaozhi/orkest-contracts'
import type { ExecutorService, ModelRecommendRuleView } from '@qiaozhi/orkest-contracts'
import {
  COMBO_TIERS, PROBE_DERIVED_CODES, comboStandingOf, comboTierIdOf, coordinatorCallIdOf, dispatchStartOperationIdOf, inFlightDispatchOf, mapLegacyMode,
  roomTaskIndexOf, scopeKeyOf, validateConfirm,
  advancesScope,
} from '@qiaozhi/orkest-core-domain'
import type { ComboTier, ComboTierValue, CoordinatorCall, Dispatch, RecommendArgs, Room, SourceKey, WorkMode } from '@qiaozhi/orkest-core-domain'

import { parseComboRef } from './combo-ref.ts'
import { failedSuggestionsOf, resolveAsk } from './coordinator-ask.ts'
import type { AskInput } from './coordinator-ask.ts'
import { NATIVE_EXECUTOR, failInterruptedCalls, nativeListed, nativeRefOf, runCoordinatorCall } from './coordinator-call.ts'
import type { CallRequest, CoordinatorCallDeps, NativeCarrier } from './coordinator-call.ts'

import { executorsOfCombos, judgeWithRecheck, readerOf } from './availability-check.ts'
import type { ReadComboFacts } from './availability-check.ts'
import type { CoreDeps } from './deps.ts'
import { confirmBySend } from './confirm-by-send.ts'
import type { ComboFact, Rejection, SendInput, SendResult, Timers } from './dispatch-types.ts'
import type { DispatchService } from './dispatch.ts'
import { suggestionFactsOf } from './handoff-intake.ts'
import { createModelRecommendService, resolvedDefaultModelOfFact } from './model-recommend-service.ts'
import type { SetModelRecommendInput } from './model-recommend-service.ts'
import { confirmationTargetOf, confirmTrackOf } from './recommendation-target.ts'
import { reject } from './rejection.ts'
import { scopeWritable } from './scope-gate.ts'
import { RoomWriter } from './room-writer.ts'

export interface CoordinatorDeps extends CoreDeps {
  /** 已验证口径：协调载体与档次（只认封闭执行入口与已验证目录，F033 design「其它 comboFacts 调用点」）。 */
  readonly comboFacts: () => Promise<readonly ComboFact[]>
  /** F033 FR-016：确认前提的三态读取（未知放行、拒绝前重探）；缺省退回 `comboFacts`。 */
  readonly readComboFacts?: ReadComboFacts
  /** CLI 载体经 `runSealed`（T021）；缺省时 CLI 载体的调用落 failed。 */
  readonly executors?: Pick<ExecutorService, 'runSealed'> & Partial<Pick<ExecutorService, 'list'>>
  /** dsh 原生载体（`ctx.llm` 的窄接口）；缺失 → 解析到原生的调用落 `failed(llm_unavailable)`（DOC-081）。 */
  readonly llm?: NativeCarrier
  /** `Config.coordinator.defaultCarrier`。 */
  readonly defaultCarrier?: () => string | undefined
  readonly callTimeoutMs?: number
  /** 协调调用的超时计时（缺省真实定时器；测试注入手动定时器）。 */
  readonly timers?: Timers
  /** 落下推荐之后（排期推荐布置定时器）。 */
  readonly onProposed?: (recommendation: Dispatch) => void
}

export interface ConfirmModifiedInput {
  readonly idempotencyKey: string
  readonly comboRef?: string
  readonly mode?: WorkMode
  readonly instruction?: string
  /** F033 T042：输入框里的上下文范围覆盖（计入 modified）。 */
  readonly scope?: { readonly removed: readonly SourceKey[]; readonly expanded: boolean }
  /** F033-CODE-008：输入框 @ 的目标成员（与原目标不同即算改了成员）。 */
  readonly participantId?: string
  /** F016 T044：整条移除推荐上的 `finding_brief`。 */
  readonly dropFindingBrief?: boolean
}

/** 修改后确认改了哪些项（缺省项沿用原推荐）。 */
interface Overrides { readonly comboRef?: string; readonly mode?: WorkMode; readonly instruction?: string; readonly override?: { readonly removed: readonly SourceKey[]; readonly expanded: boolean }; readonly participantId?: string; readonly dropFindingBrief?: boolean }

type Target = Pick<DispatchService, 'startProposed' | 'closeRecommendation' | 'onSubmitted' | 'propose'>

const NO_SEALED: Pick<ExecutorService, 'runSealed'> = { runSealed: async () => ({ ended: 'sealed_failed', reason: '执行器服务未提供封闭执行' }) }

const RULE_TEXT: Readonly<Record<string, string>> = {
  not_yet_due: '还没到排期时间',
  member_left: '目标成员已离开会话',
  combo_unknown: '推荐的执行组合已不在可用清单里',
  combo_unavailable: '推荐的执行组合当前不可用',
  mode_unknown: '工作模式无法识别',
  verify_single_combo: '只有一个可用组合，验证需要另一个组合：请人工指派',
  quota_exhausted: '该组合的额度已用完',
  // F016
  policy_denied: '被派工策略拒绝',
  behavior_unavailable: '该行为当前不可用（「执行」需要 Evidence 插件）',
}

export class CoordinatorService {
  readonly #deps: CoordinatorDeps
  readonly #dispatch: Target
  readonly #inFlight = new Map<string, Promise<CoordinatorCall | undefined>>()

  constructor(deps: CoordinatorDeps, dispatch: Target) {
    this.#deps = deps
    this.#dispatch = dispatch
  }

  /** 注册 onSubmitted：同一 Task（无 Task 时同一 Room）有新提交 → 更早落下、仍待确认的推荐过期（design §4 `onSubmitted`）。 */
  attach(): () => void {
    return this.#dispatch.onSubmitted(async submitted => { await this.#expireBefore(submitted) })
  }

  /** 待确认的推荐（含排期中的），按落下时间排。 */
  listPending(roomId: string): readonly Dispatch[] {
    return this.#deps.store.list('dispatches')
      .filter(d => d.room_id === roomId && d.state === 'proposed' && d.origin !== 'user')
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
  }

  /** 原样确认。 */
  confirm(dispatchId: string, input: { readonly idempotencyKey: string }): Promise<Dispatch | Rejection> {
    return this.#confirm(dispatchId, input.idempotencyKey, undefined)
  }

  /** 修改后确认：改组合 / 模式 / 指令（缺省项沿用原推荐）。 */
  confirmModified(dispatchId: string, input: ConfirmModifiedInput, send?: SendInput): Promise<Dispatch | Rejection> {
    const overrides: Overrides = {
      ...(input.comboRef === undefined ? {} : { comboRef: input.comboRef }), ...(input.mode === undefined ? {} : { mode: input.mode }),
      ...(input.instruction === undefined ? {} : { instruction: input.instruction }),
      ...(input.scope === undefined ? {} : { override: { removed: [...input.scope.removed], expanded: input.scope.expanded } }),
      ...(input.participantId === undefined ? {} : { participantId: input.participantId }),
      ...(input.dropFindingBrief === true ? { dropFindingBrief: true } : {}),
    }
    return this.#confirm(dispatchId, input.idempotencyKey, overrides, send)
  }

  /** F033 T042：带推荐关联的发送 = 修改后确认（草稿即确认，指令以输入框为准）。 */
  confirmBySend(input: SendInput): Promise<SendResult> {
    return confirmBySend(this.#deps, (id, i) => this.confirmModified(id, i, input), input)
  }

  /** 拒绝：幂等；已被确认 / 过期的返回 not_proposed 或当前记录（closeRecommendation 的口径）。 */
  reject(dispatchId: string): Promise<Dispatch | Rejection> {
    return this.#dispatch.closeRecommendation(dispatchId, 'reject')
  }

  /**
   * 用户请协调者分析（② / ③ / 用户 ④）：id = H(room_id, idempotencyKey)，同键重放返回同一条调用（DOC-075）。
   * 等调用结束才返回（dsh 原生 / CLI 载体至多 60 秒）。
   */
  async askCoordinator(roomId: string, input: AskInput): Promise<CoordinatorCall | Rejection> {
    const existing = this.#deps.store.get('coordinator_calls', coordinatorCallIdOf(roomId, `user:${input.idempotencyKey}`))
    if (existing !== undefined) return existing
    if (this.#deps.store.get('rooms', roomId) === undefined) return reject('room_not_found', `会话不存在：${roomId}`)
    const closed = scopeWritable(this.#deps.store, roomId) // F011：作用域闸
    if (closed !== undefined) return closed
    const resolved = resolveAsk(this.#deps, roomId, input)
    if ('ok' in resolved) return resolved
    const call = await this.#run({
      roomId, trigger: input.reason, initiatedBy: 'user', triggerKey: `user:${input.idempotencyKey}`, suggestionIds: resolved.suggestionIds,
      ...(resolved.subjectDispatchId === undefined ? {} : { subjectDispatchId: resolved.subjectDispatchId }),
    })
    // 准备期间作用域被关闭（F011-CODE-004）：如实返回作用域拒绝，而不是笼统的「Room 不存在」。
    return call ?? scopeWritable(this.#deps.store, roomId) ?? reject('room_not_found', `会话不存在：${roomId}`)
  }

  /** 情形 ④（系统，单独派工）：派工结束时无合法建议、被拒建议每条都带额度不可用码（落推荐时触发，T018）。 */
  async quotaReplan(d: Dispatch): Promise<CoordinatorCall | undefined> {
    return this.#run({
      roomId: d.room_id, trigger: 'quota_replan', initiatedBy: 'system', triggerKey: `quota_replan:${d.dispatch_id}`, subjectDispatchId: d.dispatch_id,
      suggestionIds: failedSuggestionsOf(this.#deps, d).map(s => s.id),
    })
  }

  /** 系统触发的组级调用（① conflict、并行组整组 ④，T022 调用）。 */
  runSystemCall(request: CallRequest): Promise<CoordinatorCall | undefined> {
    return this.#run(request)
  }

  /** 重启残留的 pending 调用 → failed(interrupted)。 */
  failInterrupted(): Promise<number> {
    return failInterruptedCalls(this.#deps)
  }

  /**
   * 协调载体清单 = 派工目标清单里**可封闭**的组合 ∪ dsh 原生路由（DOC-036 ①；F007 FR-011：没有封闭执行入口的组合
   * 当载体必然 `sealed_failed`，不列出）。派工目标清单本身不过滤。
   */
  async carriers(): Promise<readonly string[]> {
    const targets = (await this.#deps.comboFacts()).filter(c => c.sealed === true).map(c => c.comboRef)
    const native = this.#deps.llm === undefined ? [] : (await this.#deps.llm.routes().catch(() => undefined))?.routes.map(nativeRefOf) ?? []
    return [...targets, ...native]
  }

  /** 原生 ref 在它的 provider 列不出时判不了、不拒（与调用时同一判定，F005-CODE-029）；其余按协调载体清单。 */
  async #acceptsCarrier(ref: string): Promise<boolean> {
    if (parseComboRef(ref)?.executorId === NATIVE_EXECUTOR) return await nativeListed(this.#deps.llm, ref) !== 'absent'
    return (await this.carriers()).includes(ref)
  }

  /** Room 的协调载体覆盖；null = 清除；不在协调载体清单里 → unknown_carrier。经 RoomWriter 写（DOC-078）。 */
  async setRoomCarrier(roomId: string, comboRef: string | null): Promise<Room | Rejection> {
    if (this.#deps.store.get('rooms', roomId) === undefined) return reject('room_not_found', `会话不存在：${roomId}`)
    // F041 DQ-006：新写入一律新形态（旧原生引用归一后再校验、再写）。
    const ref = comboRef === null ? null : normalizeNativeRef(comboRef)
    if (ref !== null && !(await this.#acceptsCarrier(ref))) return reject('unknown_carrier', `不在协调载体清单里：${comboRef ?? ''}`)
    return new RoomWriter(this.#deps).setCoordinatorCarrier(roomId, ref)
  }

  /**
   * 同一触发键的调用在进程内合并（F005-CODE-009）：「查已有记录」到「写 pending」之间隔着载体解析与探测等几次 await，
   * 同键并发（用户双击、运行期通知与补发扫描重叠）不合并就会重复调用载体、用后一次入参覆盖审计记录。
   */
  #run(request: CallRequest): Promise<CoordinatorCall | undefined> {
    const id = coordinatorCallIdOf(request.roomId, request.triggerKey)
    const running = this.#inFlight.get(id)
    if (running !== undefined) return running
    const call = runCoordinatorCall(this.#callDeps(), request).finally(() => { this.#inFlight.delete(id) })
    this.#inFlight.set(id, call)
    return call
  }

  #callDeps(): CoordinatorCallDeps {
    const d = this.#deps
    return {
      store: d.store, operations: d.operations, now: d.now, comboFacts: d.comboFacts, executors: d.executors ?? NO_SEALED,
      propose: input => this.#dispatch.propose(input),
      ...(d.llm === undefined ? {} : { llm: d.llm }), ...(d.defaultCarrier === undefined ? {} : { defaultCarrier: d.defaultCarrier }),
      ...(d.callTimeoutMs === undefined ? {} : { timeoutMs: d.callTimeoutMs }), ...(d.timers === undefined ? {} : { timers: d.timers }), ...(d.onProposed === undefined ? {} : { onProposed: d.onProposed }),
      onTiers: (tiers, call) => this.#markTiers(tiers, call),
    }
  }

  /** 执行组合的能力档次（FR-010）。 */
  tiers(): readonly ComboTier[] {
    return this.#deps.store.list('combo_tiers')
  }

  /** 用户覆盖档次（source = user）：之后协调调用的顺带标记不再改写它。组合须在派工目标清单里。 */
  async overrideTier(comboRef: string, tier: ComboTierValue): Promise<ComboTier | Rejection> {
    if (!(COMBO_TIERS as readonly string[]).includes(tier)) return reject('unknown_target', `无法识别的档次：${tier}`)
    if (!(await this.#deps.comboFacts()).some(c => c.comboRef === comboRef)) return reject('unknown_target', `无法识别的执行组合：${comboRef}`)
    const record: ComboTier = { id: comboTierIdOf(comboRef), combo_ref: comboRef, tier, source: 'user', basis: '用户指定', updated_at: this.#deps.now() }
    await this.#deps.store.put('combo_tiers', record)
    return record
  }

  /** F055 FR-007：列出模型级「参与推荐 / 仅手动派工」规则。 */
  modelRecommendRules(): readonly ModelRecommendRuleView[] {
    return createModelRecommendService({ store: this.#deps.store, now: this.#deps.now }).list()
  }

  /** F055 FR-007：按账号 + 模型设置是否参与推荐（覆盖该模型全部深度，跨任务跨重启生效）。 */
  setModelRecommendable(input: SetModelRecommendInput): Promise<ModelRecommendRuleView> {
    return createModelRecommendService({ store: this.#deps.store, now: this.#deps.now }).set(input)
  }

  /**
   * 协调调用顺带标档次（FR-010，design §5）：只写派工目标清单里的组合；`source ∈ {user, import}` 的不改写；不为标档次单独发起调用。
   * 依据里记下是哪次协调调用标的，事后可查。
   */
  async #markTiers(tiers: NonNullable<RecommendArgs['tiers']>, call: CoordinatorCall): Promise<void> {
    const { store, now } = this.#deps
    const targets = new Set((await this.#deps.comboFacts()).map(c => c.comboRef))
    for (const t of tiers) {
      if (!targets.has(t.combo_ref)) continue
      const id = comboTierIdOf(t.combo_ref)
      const existing = store.get('combo_tiers', id)
      if (existing !== undefined && existing.source !== 'auto') continue
      await store.put('combo_tiers', { id, combo_ref: t.combo_ref, tier: t.tier, source: 'auto', basis: `${t.basis}（协调调用 ${call.id}）`, updated_at: now() })
    }
  }

  /** 取消排期 / 到点「算了」：与拒绝同一终态（cancelled + rejected，spec §5 状态表）。 */
  cancelSchedule(dispatchId: string): Promise<Dispatch | Rejection> {
    return this.#dispatch.closeRecommendation(dispatchId, 'reject')
  }

  async #confirm(dispatchId: string, idempotencyKey: string, overrides: Overrides | undefined, send?: SendInput): Promise<Dispatch | Rejection> {
    const { store, operations } = this.#deps
    const d = store.get('dispatches', dispatchId)
    if (d === undefined) return reject('dispatch_not_found', `派工不存在：${dispatchId}`)
    const input = { idempotencyKey, ...(send === undefined ? {} : { send }), ...(overrides === undefined ? {} : { overrides }) }
    if (d.state !== 'proposed' || operations.get(dispatchStartOperationIdOf(dispatchId)) !== undefined) return this.#dispatch.startProposed(dispatchId, input)
    const blocked = await this.#precondition(d, overrides)
    if (blocked !== undefined) return blocked
    return this.#dispatch.startProposed(dispatchId, input)
  }

  async #precondition(d: Dispatch, overrides: Overrides | undefined): Promise<Rejection | undefined> {
    const { store, now } = this.#deps
    const original = d.combo_snapshot.combo_ref ?? ''
    const comboRef = overrides?.comboRef ?? original
    const originalMode = mapLegacyMode(d.mode ?? 'implement').mode ?? 'implement'
    const mode = (overrides?.mode === undefined ? undefined : mapLegacyMode(overrides.mode).mode) ?? originalMode // F033-CODE-018
    const track = confirmTrackOf(this.#deps, d, mode, originalMode)
    const targetId = confirmationTargetOf(this.#deps, d, comboRef, mode, originalMode, track, overrides?.participantId)
    if (typeof targetId !== 'string') return targetId
    const member = store.get('participants', targetId)
    // F033 FR-016：能通过就不等（10 分钟内的已验证结论）；凭缓存结论将要以可用性 / 额度拒绝时先强制重探一次，以新结论为准。
    const blocked = await judgeWithRecheck(readerOf(this.#deps), (read): { rejection: Rejection; probeDerived: boolean } | undefined => {
      // F055 FR-007 / DOC-014：按最终目标组合校验模型级「仅手动派工」规则（仅对存在于目录中的组合或显式关闭的规范模型生效，不掩盖 combo_unknown）
      const recommend = createModelRecommendService({ store, now })
      const rawHit = read.combos.find(c => c.comboRef === comboRef)
      const parsedTarget = parseComboRef(comboRef)
      const isAlias = parsedTarget?.model === CLI_DEFAULT_MODEL
      const resolvedDefault = isAlias ? resolvedDefaultModelOfFact(rawHit) : undefined
      const blockedManual = isAlias ? (rawHit !== undefined && !recommend.isComboRecommendable(comboRef, resolvedDefault)) : !recommend.isComboRecommendable(comboRef)
      if (blockedManual) {
        return {
          rejection: reject('precondition_changed', '该模型当前设为「仅手动派工」，不能经推荐确认；可保留草稿并改为手动派工', 'model_manual_only'),
          probeDerived: false,
        }
      }
      const facts = suggestionFactsOf(this.#deps, d, read)
      const standing = comboStandingOf(comboRef, facts)
      if (comboRef !== original && standing.kind === 'missing') return { rejection: reject('unknown_target', `无法识别的执行组合：${comboRef}（${standing.reason ?? '目录里没有该组合'}）`), probeDerived: true }
      const verdict = validateConfirm(
        { comboRef, mode, ...(d.not_before === undefined ? {} : { notBefore: Date.parse(d.not_before) }) },
        facts, { now: Date.parse(now()), memberLeft: member?.state === 'left' },
      )
      if (verdict.ok) return undefined
      const probeDerived = PROBE_DERIVED_CODES.has(verdict.rule)
      // 文案写明类别与原因（执行器离线 + 原因 / 目录里没有该组合），并提示可以重试。
      const detail = verdict.rule === 'combo_unknown' ? (standing.kind === 'missing' ? standing.reason : undefined) ?? '目录里没有该组合' : verdict.rule === 'combo_unavailable' && standing.kind === 'unavailable' ? standing.reason
        : verdict.rule === 'policy_denied' ? verdict.detail : undefined
      const text = `这条推荐现在派不出去：${RULE_TEXT[verdict.rule] ?? verdict.rule}${detail === undefined ? '' : `（${detail}）`}${probeDerived ? '；可以稍后重试' : ''}`
      return { rejection: reject('precondition_changed', text, verdict.rule), probeDerived }
    }, r => r?.probeDerived === true, executorsOfCombos([comboRef]))
    if (blocked !== undefined) return blocked.rejection
    const busy = inFlightDispatchOf(targetId, store.list('dispatches'))
    if (busy !== undefined) return reject('member_in_flight', `${d.combo_snapshot.combo_label ?? comboRef} 正在执行，等它结束后再确认`)
    return undefined
  }

  async #expireBefore(submitted: Dispatch): Promise<void> {
    if (!advancesScope(submitted)) return // F014：摘要派工不让待确认推荐过期
    const at = Date.parse(submitted.submitted_at ?? '')
    // F011 FR-013：按有效任务（Room 现属任务）判同范围，与重启补做（replay.ts）同口径。
    const rooms = roomTaskIndexOf(this.#deps.store.list('rooms'))
    const scope = (x: Dispatch) => scopeKeyOf(x, rooms)
    for (const d of this.#deps.store.list('dispatches')) {
      if (d.state !== 'proposed' || scope(d) !== scope(submitted) || Date.parse(d.created_at) >= at) continue
      await this.#dispatch.closeRecommendation(d.dispatch_id, 'expire')
    }
  }
}
