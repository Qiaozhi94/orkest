/**
 * F005 T017 — `handoff` 宿主工具的受理（design §4「宿主工具契约」规则、§5「建议与落推荐」；FR-002，DOC-084）。
 *
 * 工具在执行器服务上**登记一次**（`DispatchService.registerHostTools(intake.registration())`），此后拉起的非封闭进程都带上。
 * 一次调用：找到派工 → `validateSuggestion` → 写 `HandoffSuggestion`（同一执行按 call_seq 串行、以最后一次为准）→ 回判定。
 *
 * **只受理 Core 发起、仍在执行中的派工的调用**：盖了 executionId、能由它找到派工（先查 ExecutionRef；W2 与 W3 之间还没有
 * ExecutionRef 时查 pending 的 dispatch_start operation），且派工 `submitted`，或 `pending_start` 且 operation 已在 `handing_off`。
 * 其余（dsh Chat 直接对话 / 接管轮盖章为空、派工已终态、服务未就绪）一律回「宿主未接收」，**不写记录**——
 * 否则和已结束派工的会话闲聊时，模型的 handoff 会被记到上一个派工名下，静默消掉它的「未给建议」提醒。
 *
 * 建议在调用时**只被记录**，不产生派工；落推荐只在派工终态时发生（T018）。
 */
import { WORK_MODES } from '@qiaozhi/orkest-contracts'
import type { HostToolCall, HostToolRegistration, HostToolSpec, HostToolVerdict } from '@qiaozhi/orkest-contracts'
import {
  HANDOFF_ACTIONS, OPEN_EDGE_BEHAVIORS, PROBE_DERIVED_CODES, WORK_MODES as MODES, dispatchStartOperationIdOf, edgePolicyOf, executionIdOf, handoffSuggestionIdOf,
  comboDefOfVersion, effectiveTaskOf, mapLegacyMode, nextEdgesOf, selectableCombosText, validateSuggestion,
  isSubjectCandidate,
} from '@qiaozhi/orkest-core-domain'
import type { Dispatch, HandoffSuggestion, HandoffSuggestionArgs, SuggestionFacts, SuggestionVerdict } from '@qiaozhi/orkest-core-domain'

import { executorsOfCombos, judgeWithRecheck, readerOf, standingFactsOf } from './availability-check.ts'
import type { ReadComboFacts } from './availability-check.ts'
import type { CoreDeps } from './deps.ts'
import { declaredRootOf } from './dispatch-workspace.ts'
import { createModelRecommendService } from './model-recommend-service.ts'
import type { ComboFact, ComboFactsRead } from './dispatch-types.ts'
import { declaredOutputsNote, declaredOutputsOf, OUTPUTS_SCHEMA } from './handoff-outputs.ts'
import { EVIDENCE_SCHEMA, evidenceNote, evidenceOf } from './handoff-evidence.ts'

/** 入参只含稳定枚举；combo_ref 是字符串，由 Core 校验并回当前清单（Codex 的工具声明随 thread 固化，design §4）。 */
export const HANDOFF_TOOL: HostToolSpec = Object.freeze({
  name: 'handoff',
  description: '给出本次派工完成后的下一步建议：交给哪个执行组合、做什么行为、为什么；无需下一步时 action=done。'
    + '非 done 时 instruction 必填：写给下一位成员的一两句话，说清要它做什么，依据与细节不必复述。只是建议，由用户确认。可以多次调用，以最后一次为准。',
  inputSchema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: [...HANDOFF_ACTIONS] },
      combo_ref: { type: 'string' },
      mode: { type: 'string', enum: [...WORK_MODES] },
      instruction: { type: 'string' },
      reason: { type: 'string' },
      // F015：本次交付的文件（可选；规范化与拒绝码见 handoff-outputs.ts）。
      outputs: OUTPUTS_SCHEMA,
      // F016：结构化证据（可选；形状校验与节点限定见 handoff-evidence.ts，语义由 Evidence 插件校验）。
      evidence: EVIDENCE_SCHEMA,
    },
    required: ['action', 'reason'],
    additionalProperties: false,
  },
})

const NOT_ACCEPTED: HostToolVerdict = Object.freeze({ ok: false, text: '宿主未接收该工具' })
const ACCEPTED_TEXT = '已记录'

export interface HandoffIntakeDeps extends CoreDeps {
  /** 派工目标清单与额度（与交付时的协作元信息同一来源）。 */
  readonly comboFacts: () => Promise<readonly ComboFact[]>
  /** F033 FR-016：三态读取（未知放行、拒绝前重探）；缺省退回已验证口径的 `comboFacts`。 */
  readonly readComboFacts?: ReadComboFacts
  /** 启动对账跑完之前不受理（重启接管拉起的进程可能在对账期间就调用）。 */
  readonly isReady: () => boolean
  /** F015：工作区目录（`outputs` 的存在性与越界判定）；缺省只做形状校验。 */
  readonly fallbackWorkspace?: string
}

export class HandoffIntake {
  readonly #deps: HandoffIntakeDeps
  /** 按 execution_id 串行：保证「最后一次为准」可判定。 */
  readonly #chains = new Map<string, Promise<HostToolVerdict>>()

  constructor(deps: HandoffIntakeDeps) {
    this.#deps = deps
  }

  registration(): HostToolRegistration {
    return { specs: [HANDOFF_TOOL], onCall: call => this.onCall(call) }
  }

  onCall(call: HostToolCall): Promise<HostToolVerdict> {
    const executionId = call.executionId
    if (call.toolName !== HANDOFF_TOOL.name || executionId === undefined || !this.#deps.isReady()) return Promise.resolve(NOT_ACCEPTED)
    const prev = this.#chains.get(executionId) ?? Promise.resolve(NOT_ACCEPTED)
    const next = prev.catch(() => NOT_ACCEPTED).then(() => this.#handle(executionId, call))
    this.#chains.set(executionId, next)
    void next.catch(() => undefined).finally(() => { if (this.#chains.get(executionId) === next) this.#chains.delete(executionId) })
    return next
  }

  /** 该执行在途的受理全部处理完（落推荐读建议之前等它，F005-CODE-008）。 */
  async idle(executionId: string): Promise<void> {
    await this.#chains.get(executionId)?.catch(() => undefined)
  }

  async #handle(executionId: string, call: HostToolCall): Promise<HostToolVerdict> {
    const { store, now } = this.#deps
    const d = this.#runningDispatchOf(executionId)
    if (d === undefined) return NOT_ACCEPTED
    const id = handoffSuggestionIdOf(executionId, call.callSeq)
    const existing = store.get('handoff_suggestions', id)
    if (existing !== undefined) return withNote(verdictOf(existing), existing.declared_outputs, existing.evidence) // 重放：同一次调用只记一条
    const args = recordOf(call.args)
    // F014：摘要派工不是工作成果——成员在其中调 handoff 只留痕，不产生推荐（design §5）。
    if (!isSubjectCandidate(d)) {
      const text = '这是换会话前的交接摘要，不产生下一步建议'
      await store.put('handoff_suggestions', { id, dispatch_id: d.dispatch_id, execution_id: executionId, call_seq: call.callSeq, args, verdict: 'rejected', reasons: [{ code: 'purpose_excluded', text }], observed_via: call.via, ...(call.source === 'text_block' ? { observed_source: 'text_block' as const } : {}), created_at: now() })
      return { ok: false, text: `校验未通过：${text}。` }
    }
    // F015：交付件声明与建议本身的判定无关——建议被拒时同一调用里的 outputs 照样记下（design §4）。
    // F011 FR-013：「是否有任务」按有效任务（转成任务后确认的独立期推荐也算有任务）。
    const hasTask = effectiveTaskOf(d, store.list('rooms')) !== undefined
    // F012：按派工的目录校验；`handing_off` 窗口内字段已在派工上（DOC-002）。
    const root = declaredRootOf(this.#deps, d)
    const declared = await declaredOutputsOf(args.outputs, { ...(root === undefined ? {} : { workspace: root }), hasTask })
    // F016：evidence 同理——与建议本身的判定无关，照记。
    const comboId = comboDefOfVersion(d.behavior_combo_def_version)?.id
    const evidence = evidenceOf(args.evidence, { hasTask, mode: d.mode, ...(comboId === undefined || d.behavior_node_id === undefined ? {} : { node: { comboId, nodeId: d.behavior_node_id } }) })
    // F033 FR-016：凭已验证结论判；将要以探测得出的码拒绝时先强制重探一次（一次调用最多等一次探测）。
    const { facts, verdict } = await judgeWithRecheck(readerOf(this.#deps), read => {
      const f = memberSuggestionFactsOf(this.#deps, d, read)
      return { facts: f, verdict: judge(args, f) }
    }, r => !r.verdict.ok && r.verdict.reasons.some(x => PROBE_DERIVED_CODES.has(x.code)),
    executorsOfCombos([typeof args.combo_ref === 'string' ? args.combo_ref : undefined, d.combo_snapshot.combo_ref]))
    const mappedFrom = mappedFromOf(args, facts)
    const accepted = store.list('handoff_suggestions').filter(s => s.execution_id === executionId && s.verdict === 'accepted')
    const overtaken = accepted.some(s => s.call_seq > call.callSeq)
    const record: HandoffSuggestion = {
      id, dispatch_id: d.dispatch_id, execution_id: executionId, call_seq: call.callSeq, args,
      verdict: !verdict.ok ? 'rejected' : overtaken ? 'superseded' : 'accepted', reasons: verdict.ok ? [] : verdict.reasons,
      observed_via: call.via, ...(call.source === 'text_block' ? { observed_source: 'text_block' as const } : {}), created_at: now(), ...(mappedFrom === undefined ? {} : { mode_mapped_from: mappedFrom }),
      ...(declared === undefined ? {} : { declared_outputs: declared }), ...(evidence === undefined ? {} : { evidence }),
    }
    // 先写新的、再改记旧的：崩在两步之间时存储里有两条 accepted，取最后一条（按 call_seq）仍可判定。
    await store.put('handoff_suggestions', record)
    if (record.verdict === 'accepted') {
      for (const s of accepted) if (s.call_seq < call.callSeq) await store.put('handoff_suggestions', { ...s, verdict: 'superseded' })
    }
    return withNote(verdict.ok ? { ok: true, text: ACCEPTED_TEXT } : { ok: false, text: verdict.text }, declared, evidence)
  }

  #runningDispatchOf(executionId: string): Dispatch | undefined {
    const { store, operations } = this.#deps
    const dispatchId = store.get('executions', executionId)?.dispatch_id
      ?? operations.listPending('dispatch_start').find(op => op.dispatch_id !== undefined && executionIdOf(op.dispatch_id) === executionId)?.dispatch_id
    const d = dispatchId === undefined ? undefined : store.get('dispatches', dispatchId)
    if (d?.state === 'submitted') return d
    if (d?.state === 'pending_start' && operations.get(dispatchStartOperationIdOf(d.dispatch_id))?.phase === 'handing_off') return d
    return undefined
  }
}

/**
 * 建议校验的事实：派工目标清单与额度、档次、建议者自己的组合（父派工的 combo_snapshot）。受理与落推荐共用。
 * 传三态读取（F033 FR-016）时带上组合可用性与执行器级事实；传组合数组时是已验证口径（协调调用沿用）。
 */
export function suggestionFactsOf(deps: CoreDeps, d: Dispatch, source: readonly ComboFact[] | ComboFactsRead): SuggestionFacts {
  const suggester = d.combo_snapshot.combo_ref
  const recommend = createModelRecommendService({ store: deps.store, now: deps.now })
  const rawCombos = isRead(source) ? source.combos : source
  // F055-CODE-011：候选路径与确认路径共用同一推荐规则（未解析的 CLI 默认别名一律不入候选）
  const allowedRefs = new Set(recommend.filterFacts(rawCombos).map(c => c.comboRef))
  const standing = isRead(source)
    ? standingFactsOf({ ...source, combos: source.combos.filter(c => allowedRefs.has(c.comboRef)) })
    : { combos: source.filter(c => allowedRefs.has(c.comboRef)).map(c => ({ comboRef: c.comboRef, available: c.available, rateLimits: c.rateLimits, ...(c.windows === undefined ? {} : { windows: c.windows }) })) }
  return {
    ...standing,
    tiers: new Map(deps.store.list('combo_tiers').map(t => [t.combo_ref, t.tier])),
    ...(suggester === undefined ? {} : { suggesterComboRef: suggester }),
    // F016：dispatch.policy 与行为可用性（成员建议、推荐确认共用这份事实）。
    ...policyFactsOf(deps, effectiveTaskOf(d, deps.store.list('rooms'))), // F011：有效任务
  }
}

/** F016：校验事实里的 policy 部分（没有登记表时为空）。 */
export function policyFactsOf(deps: CoreDeps, taskId: string | undefined): Pick<SuggestionFacts, 'policy' | 'behaviorAvailable' | 'taskId'> {
  const reg = deps.policies
  if (reg === undefined) return {}
  const check = reg.check
  return { ...(check === undefined ? {} : { policy: check }), behaviorAvailable: mode => reg.behaviorAvailable(mode), ...(taskId === undefined ? {} : { taskId }) }
}

/**
 * 成员建议的校验事实：在 {@link suggestionFactsOf} 之上带建议者所在行为组合节点的合法出边（F033，design §2「出边的作用面」）。
 * 只用于成员建议（受理与落推荐、并行组仲裁）；确认、协调推荐与用户直接派工不查出边，用 `suggestionFactsOf`。
 */
export function memberSuggestionFactsOf(deps: CoreDeps, d: Dispatch, source: readonly ComboFact[] | ComboFactsRead): SuggestionFacts {
  const nextEdges = nextEdgesOf(d.behavior_combo_def_version, d.behavior_node_id)
  return { ...suggestionFactsOf(deps, d, source), ...(nextEdges === undefined ? {} : { nextEdges }), requireInstruction: true }
}

function isRead(source: readonly ComboFact[] | ComboFactsRead): source is ComboFactsRead {
  return !Array.isArray(source)
}

/** F033：旧会话建议了旧值（plan / rework / research）时，记下映射前的原值（ADR-0013 决策 3 的留痕）；入参原样保留。 */
function mappedFromOf(args: Record<string, unknown>, facts: SuggestionFacts): HandoffSuggestion['mode_mapped_from'] {
  const mode = args.mode
  if (typeof mode !== 'string' || !(MODES as readonly string[]).includes(mode)) return undefined
  return mapLegacyMode(mode as HandoffSuggestionArgs['mode'], facts.nextEdges === undefined ? undefined : edgePolicyOf(facts.nextEdges).behaviors).mappedFrom
}

/** 原始入参原样留下（被拒的也留）；不是对象的包一层，不猜。 */
function recordOf(args: unknown): Record<string, unknown> {
  return args !== null && typeof args === 'object' && !Array.isArray(args) ? { ...(args as Record<string, unknown>) } : { value: args }
}

/** 形状不对（action 不在枚举、字段类型不对）→ missing_field，文本同样带可选清单。 */
function judge(args: Record<string, unknown>, facts: SuggestionFacts): SuggestionVerdict {
  const str = (k: string): string | undefined => (typeof args[k] === 'string' ? args[k] as string : undefined)
  const action = str('action')
  if (action === undefined || !(HANDOFF_ACTIONS as readonly string[]).includes(action)) {
    const text = `action 必须是 ${HANDOFF_ACTIONS.join(' / ')} 之一`
    const combos = selectableCombosText(facts.combos)
    return { ok: false, reasons: [{ code: 'missing_field', text }], text: `校验未通过：${text}。可选组合：${combos || '（无）'}；可选行为：${OPEN_EDGE_BEHAVIORS.join('、')}。` }
  }
  const combo = str('combo_ref')
  const mode = str('mode')
  const instruction = str('instruction')
  const parsed: HandoffSuggestionArgs = {
    action: action as HandoffSuggestionArgs['action'], reason: str('reason') ?? '',
    ...(combo === undefined ? {} : { combo_ref: combo }), ...(mode === undefined ? {} : { mode: mode as HandoffSuggestionArgs['mode'] & string }),
    ...(instruction === undefined ? {} : { instruction }),
  }
  return validateSuggestion(parsed, facts)
}

/** F015 / F016：应答末尾追加交付件与 evidence 说明（都没有时原样，旧应答不变）。 */
function withNote(verdict: HostToolVerdict, declared: HandoffSuggestion['declared_outputs'], evidence: HandoffSuggestion['evidence']): HostToolVerdict {
  const note = declaredOutputsNote(declared) + evidenceNote(evidence)
  return note === '' ? verdict : { ...verdict, text: `${verdict.text.replace(/。$/u, '')}${note}。` }
}

function verdictOf(s: HandoffSuggestion): HostToolVerdict {
  if (s.verdict === 'rejected') return { ok: false, text: `校验未通过：${s.reasons.map(r => r.text).join('；')}。` }
  return { ok: true, text: ACCEPTED_TEXT }
}
