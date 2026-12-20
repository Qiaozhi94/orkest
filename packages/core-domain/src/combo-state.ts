/**
 * F033 T038 — 行为组合实例的派生与归属（ADR-0013 决策 4；F033 spec `FR-014`、design §2 实例派生规则表）。
 *
 * **不另存第二份状态**：实例归属在派工提交时记录（`behavior_combo_instance_id` / `behavior_node_id` /
 * `behavior_combo_def_version`，先入 intent，静默失效清单 #12），记录为准；实例状态（当前节点、下一节点、是否结束）
 * 只由派工与被采纳的建议派生。历史派工没有记录 → 不属于任何实例、不回填（#7）。实例 id = `bci:` + 首个派工 id（#8）。
 */
import { canonicalBehaviorOf } from './behavior-profile.ts'
import { BEHAVIOR_COMBO, comboDefOfVersion, comboEntryFor, edgeModesOf } from './behavior-combo.ts'
import type { BehaviorComboDef, BoundTarget, ComboNode, EdgeOutcome } from './behavior-combo.ts'
import { subjectOf } from './dispatch-rules.ts'
import type { HandoffSuggestion } from './f005-records.ts'
import type { Dispatch, ExecutionRef, WorkMode } from './model.ts'
import { cannotStartNewText, directCandidatesOf, needsInstancePick, NOT_CANDIDATE_TEXT } from './combo-joint-pick.ts'
import { verdictOf } from './verdict.ts'
import type { VerifyVerdict } from './verdict.ts'

/** 派生所需的记录（同一 Task；无 Task 时同一 Room——范围由调用方筛好）。 */
export interface ComboStateInput {
  readonly dispatches: readonly Dispatch[]
  readonly executions: readonly ExecutionRef[]
  readonly handoffSuggestions?: readonly HandoffSuggestion[]
}

export interface ComboInstance {
  readonly id: string
  readonly comboId: string
  readonly defVersion: string
  /** 实例成员（按创建时刻）。 */
  readonly dispatchIds: readonly string[]
  /** 最近一个已结算派工的节点；尚无结算时缺省（停在起点）。 */
  readonly currentNode?: string
  /**
   * 下一节点；结束或结果未定时缺省。回到实现且检视对象是派工时带原作者。
   * `parked`（F016-CODE-020）：执行节点的结果交给用户 / 未定——用户可再派一次执行继续（只经显式归入，验证实例本就不自动归入），
   * 但它不是出边推出的下一步，不作默认行为。
   */
  readonly next?: { readonly nodeId: string; readonly behavior: WorkMode; readonly author?: string; readonly parked?: true }
  readonly ended: boolean
  /** 最近活动：成员里最新的 submitted_at（未提交的取创建时刻）。 */
  readonly lastActivityAt: string
  /** 当前节点是检视时的结果。 */
  readonly lastVerdict?: VerifyVerdict
  /** F016：「验证」实例绑定的开发实例（取自成员派工）。 */
  readonly boundInstanceId?: string
}

export interface ComboAssignment {
  readonly behavior_combo_instance_id: string
  readonly behavior_node_id: string
  readonly behavior_combo_def_version: string
  /** F016：节点的轨道（只有「验证」的节点带）；随归属一起冻结到派工、先入 intent（#23）。 */
  readonly track?: 'impl' | 'test'
  /** F016：「验证」实例绑定的开发实例（首派记录，沿出边继承）。 */
  readonly behavior_bound_instance_id?: string
}

/** 归属 + 由节点派生的轨道 + 继承的绑定实例（F016）。 */
function assignmentAt(instanceId: string, def: BehaviorComboDef, nodeId: string, bound: string | undefined): ComboAssignment {
  const track = def.nodes.find(n => n.id === nodeId)?.track
  return {
    behavior_combo_instance_id: instanceId, behavior_node_id: nodeId, behavior_combo_def_version: def.version,
    ...(track === undefined ? {} : { track }), ...(bound === undefined ? {} : { behavior_bound_instance_id: bound }),
  }
}

/**
 * F016：新「验证」实例的首派（只由能力推荐 `startCombo` 调用）：落在 `design`、测试轨，记绑定的开发实例（缺省时实现错交给用户）。
 * 实例 id = `bci:` + 首派 id（#8）。
 */
export function startVerifyInstance(dispatchId: string, boundInstanceId?: string): ComboAssignment {
  const def = BEHAVIOR_COMBO.verify
  return assignmentAt(`${COMBO_INSTANCE_PREFIX}${dispatchId}`, def, def.entries[0] as string, boundInstanceId)
}

export const COMBO_INSTANCE_PREFIX = 'bci:'

/** 每个派工最新一次执行的建议记录。 */
export function suggestionsByDispatch(input: ComboStateInput): ReadonlyMap<string, readonly HandoffSuggestion[]> {
  const latest = new Map<string, ExecutionRef>()
  for (const e of input.executions) {
    const prev = latest.get(e.dispatch_id)
    if (prev === undefined || e.sequence > prev.sequence) latest.set(e.dispatch_id, e)
  }
  const byExec = new Map<string, HandoffSuggestion[]>()
  for (const s of input.handoffSuggestions ?? []) byExec.set(s.execution_id, [...(byExec.get(s.execution_id) ?? []), s])
  const out = new Map<string, readonly HandoffSuggestion[]>()
  for (const [dispatchId, e] of latest) out.set(dispatchId, byExec.get(e.execution_id) ?? [])
  return out
}

const activityOf = (d: Dispatch): string => d.submitted_at ?? d.created_at
const byCreated = (a: Dispatch, b: Dispatch): number => a.created_at.localeCompare(b.created_at) || a.dispatch_id.localeCompare(b.dispatch_id)

function outcomeOf(d: Dispatch, def: BehaviorComboDef, node: ComboNode, suggestions: readonly HandoffSuggestion[]): { outcome?: EdgeOutcome; verdict?: VerifyVerdict } {
  // F016：执行节点的结论只看 Core 记录的 node_outcome（插件核对原始事件后写入），成员的 done 不是执行结论。
  if (node.behavior === 'execute') return d.node_outcome === undefined ? {} : { outcome: d.node_outcome.outcome }
  const behavior = canonicalBehaviorOf(node.behavior)
  if (behavior === 'implement') {
    if (def.edges.some(e => e.from === node.id && e.outcome === 'done')) {
      const last = suggestions.filter(s => s.verdict === 'accepted').sort((a, b) => b.call_seq - a.call_seq)[0]
      if (last?.args.action === 'done') return { outcome: 'done' }
    }
    return { outcome: 'handoff' }
  }
  if (behavior === 'verify') {
    const verdict = verdictOf(d, suggestions)
    return { ...(verdict === 'pass' || verdict === 'fail' ? { outcome: verdict } : {}), ...(verdict === undefined ? {} : { verdict }) }
  }
  const last = suggestions.filter(s => s.verdict === 'accepted').sort((a, b) => b.call_seq - a.call_seq)[0]
  return { outcome: last !== undefined && last.args.action !== 'done' ? 'handoff' : 'done' }
}

/** 实例当前节点所在的派工：成员里最近结算的那个（按结算时刻，同刻按创建时刻与 id）；尚无结算 → undefined。 */
export function lastSettledOf(members: readonly Dispatch[]): Dispatch | undefined {
  return members.filter(d => d.state === 'settled').sort((a, b) => (a.settled_at ?? '').localeCompare(b.settled_at ?? '') || byCreated(a, b)).at(-1)
}

function instanceOf(id: string, members: readonly Dispatch[], def: BehaviorComboDef, all: ReadonlyMap<string, Dispatch>, sug: ReadonlyMap<string, readonly HandoffSuggestion[]>): ComboInstance {
  const bound = members.find(d => d.behavior_bound_instance_id !== undefined)?.behavior_bound_instance_id
  const base = {
    id, comboId: def.id, defVersion: def.version, dispatchIds: members.map(d => d.dispatch_id),
    lastActivityAt: members.map(activityOf).sort().at(-1) ?? '', ...(bound === undefined ? {} : { boundInstanceId: bound }),
  }
  const last = lastSettledOf(members)
  if (last === undefined) {
    const start = def.nodes.find(n => n.id === members[0]?.behavior_node_id)
    return { ...base, ended: false, ...(start === undefined ? {} : { next: { nodeId: start.id, behavior: start.behavior } }) }
  }
  const node = def.nodes.find(n => n.id === last.behavior_node_id)
  if (node === undefined) return { ...base, ended: false }
  const { outcome, verdict } = outcomeOf(last, def, node, sug.get(last.dispatch_id) ?? [])
  const at = { ...base, currentNode: node.id, ...(verdict === undefined ? {} : { lastVerdict: verdict }) }
  // F016-CODE-020（design §5 推进机制 1）：执行节点结果未定、或结果交给用户（含要落推荐而落不了）→ 停在执行节点，用户可直接再派执行。
  const parked = { ...at, ended: false, next: { nodeId: node.id, behavior: node.behavior, parked: true as const } }
  if (node.behavior === 'execute' && (outcome === undefined || outcomeNeedsUser(last, [...all.values()]))) return parked
  const edge = outcome === undefined ? undefined : def.edges.find(e => e.from === node.id && e.outcome === outcome)
  if (edge === undefined) return { ...at, ended: false }
  if (edge.to === 'end') return { ...at, ended: true }
  // F016：绑定实例的出边（推荐可落）不在本实例推进（停在当前节点，推荐落在开发实例）。
  if (edge.to === 'user' || (typeof edge.to === 'object' && 'bound' in edge.to)) return { ...at, ended: false }
  if (typeof edge.to !== 'string') return { ...at, ended: true } // 跨组合出边（讨论之后）：本实例结束
  const toId = edge.to
  const to = def.nodes.find(n => n.id === toId)
  if (to === undefined) return { ...at, ended: false }
  const subject = edge.target === 'same_author_or_suggested' ? subjectOf(last) : undefined
  // F016：执行节点没有检视对象——回到某节点的原作者取本实例在该节点最近一次派工的成员（测试错 → 验证实现的作者）。
  const author = edge.target !== 'same_author_or_suggested' ? undefined
    : subject !== undefined ? all.get(subject)?.target_participant_id
    : members.filter(m => m.behavior_node_id === toId && m.state !== 'failed').sort(byCreated).at(-1)?.target_participant_id
  return { ...at, ended: false, next: { nodeId: to.id, behavior: to.behavior, ...(author === undefined ? {} : { author }) } }
}

/** 全部实例，按最近活动倒序。定义不在（插件卸载）的实例只显示、不参与推进与默认值，这里略过。 */
export function comboStateOf(input: ComboStateInput): ComboInstance[] {
  const all = new Map(input.dispatches.map(d => [d.dispatch_id, d]))
  const sug = suggestionsByDispatch(input)
  const groups = new Map<string, Dispatch[]>()
  for (const d of input.dispatches) {
    const id = d.behavior_combo_instance_id
    // 撤销的派工从未运行、proposed 还没确认：都不算实例成员（记录保留，派生不计）。
    if (id === undefined || d.state === 'proposed' || d.state === 'cancelled') continue
    groups.set(id, [...(groups.get(id) ?? []), d])
  }
  const out: ComboInstance[] = []
  for (const [id, members] of groups) {
    // F033-CODE-021（用户裁决 2026-10-05）：失败派工不推进，也不能单独撑起「进行中」实例——全部成员都失败的实例跳过
    // （不出现、不左右默认行为、新派工不归入）；失败记录照常保留与显示，与 failure_acknowledged_at 无关。
    if (members.every(d => d.state === 'failed')) continue
    const sorted = [...members].sort(byCreated)
    const def = comboDefOfVersion(sorted[0]?.behavior_combo_def_version)
    if (def !== undefined) out.push(instanceOf(id, sorted, def, all, sug))
  }
  return out.sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt) || a.id.localeCompare(b.id))
}

/**
 * F062：默认行为已与行为组合图的下一节点解耦（不再因实现结算漂移为检视），保留此函数签名并恒返回 `fallback`；
 * 服务层默认行为请调用 {@link defaultRegularBehaviorOf}。
 */
export function defaultBehaviorOf(_instances: readonly ComboInstance[], fallback: WorkMode = 'implement'): WorkMode {
  return fallback
}

function startNew(dispatchId: string, behavior: WorkMode): ComboAssignment | undefined {
  const entry = comboEntryFor(behavior)
  return entry === undefined ? undefined : { behavior_combo_instance_id: `${COMBO_INSTANCE_PREFIX}${dispatchId}`, behavior_node_id: entry.node.id, behavior_combo_def_version: entry.def.version }
}

const VERIFY_COMBO = BEHAVIOR_COMBO.verify.id

/** 归到实例的下一节点（轨道取节点、绑定沿用实例的）。 */
function assignmentInto(i: ComboInstance & { readonly next: NonNullable<ComboInstance['next']> }): ComboAssignment | undefined {
  const def = comboDefOfVersion(i.defVersion)
  return def === undefined ? undefined : assignmentAt(i.id, def, i.next.nodeId, i.boundInstanceId)
}

export type DirectPick =
  | { readonly kind: 'assign'; readonly assignment: ComboAssignment | undefined }
  | { readonly kind: 'needs_pick'; readonly candidates: readonly ComboInstance[]; readonly canStartNew: boolean }
  | { readonly kind: 'mismatch'; readonly reason: string }

/**
 * F016 T042（design §5 推进机制 4，DOC-004 / DOC-024）：用户直接派工的实例归属。「验证」实例永不自动归入；候选里有验证实例、
 * 或非验证候选多于一个 → 须选（`comboInstanceId`：某候选实例或 `'new'`）；只有一个非验证候选且没有验证候选 → 自动归入；
 * 没有候选 → 新开。选了非候选（已结束 / 行为不符 / 不存在 / 不能新开却选新开）→ `mismatch`。
 */
export function pickComboDirect(
  instances: readonly ComboInstance[],
  input: { readonly dispatchId: string; readonly behavior: WorkMode; readonly targetParticipantId: string; readonly comboInstanceId?: string },
): DirectPick {
  const behavior = canonicalBehaviorOf(input.behavior)
  if (behavior === undefined) return { kind: 'assign', assignment: undefined }
  const candidates = directCandidatesOf(instances, behavior, input.targetParticipantId) as (ComboInstance & { next: NonNullable<ComboInstance['next']> })[]
  const fresh = startNew(input.dispatchId, behavior)
  if (input.comboInstanceId === 'new') {
    return fresh === undefined ? { kind: 'mismatch', reason: cannotStartNewText(behavior) } : { kind: 'assign', assignment: fresh }
  }
  if (input.comboInstanceId !== undefined) {
    const chosen = candidates.find(i => i.id === input.comboInstanceId)
    return chosen === undefined ? { kind: 'mismatch', reason: NOT_CANDIDATE_TEXT } : { kind: 'assign', assignment: assignmentInto(chosen) }
  }
  if (needsInstancePick(candidates)) return { kind: 'needs_pick', candidates, canStartNew: fresh !== undefined }
  const only = candidates[0]
  return { kind: 'assign', assignment: only === undefined ? fresh : assignmentInto(only) }
}

/**
 * 推荐确认的兜底（行为被改、或父派工没有出边可沿）：最近有活动的进行中**非验证**实例的下一节点行为 = 本次行为（回到实现、且检视
 * 对象是派工时，目标还须是原作者）→ 归入；否则新建以本次行为为起点的实例。不属任何内置组合的行为（并行调研）→ undefined。
 * 用户直接派工走 {@link pickComboDirect}（须选时由输入框给出选择）。
 */
export function assignComboDirect(instances: readonly ComboInstance[], input: { readonly dispatchId: string; readonly behavior: WorkMode; readonly targetParticipantId: string }): ComboAssignment | undefined {
  const behavior = canonicalBehaviorOf(input.behavior)
  if (behavior === undefined) return undefined
  const active = instances.find(i => !i.ended && i.comboId !== VERIFY_COMBO)
  const next = active?.next
  if (active !== undefined && next !== undefined && canonicalBehaviorOf(next.behavior) === behavior && (next.author === undefined || next.author === input.targetParticipantId)) {
    return { behavior_combo_instance_id: active.id, behavior_node_id: next.nodeId, behavior_combo_def_version: active.defVersion }
  }
  return startNew(input.dispatchId, behavior)
}

/**
 * 推荐确认（原样或只改成员 / 组合 / 指令）：沿推荐所沿的出边——父派工节点上**目标行为 = 本次行为**的出边：同组合节点 → 归原实例；
 * 跨组合 `{ combo }`（讨论之后）→ 新开实例；绑定实例 `{ bound }` → 绑定实例的该节点。父派工没有实例记录、没有这样的出边、或能匹配的
 * 出边不止一条且落点不同（执行节点的 impl_error / test_error 都通向「实现」）→ undefined（调用方按直接派工规则归属；系统出边的推荐
 * 落下时已预置归属，F016-CODE-051）。
 */
export function assignComboViaEdge(parent: Dispatch | undefined, input: { readonly dispatchId: string; readonly behavior: WorkMode }, dispatches?: readonly Dispatch[]): ComboAssignment | undefined {
  const def = comboDefOfVersion(parent?.behavior_combo_def_version)
  const instance = parent?.behavior_combo_instance_id
  const behavior = canonicalBehaviorOf(input.behavior)
  if (parent === undefined || def === undefined || instance === undefined || behavior === undefined) return undefined
  const found: ComboAssignment[] = []
  for (const e of def.edges) {
    if (e.from !== parent.behavior_node_id || !edgeModesOf(def, e).some(m => canonicalBehaviorOf(m) === behavior)) continue
    const to: unknown = e.to
    const at = typeof to === 'string' ? assignmentAt(instance, def, to, parent.behavior_bound_instance_id)
      : typeof to === 'object' && to !== null && 'bound' in to ? boundAssignment(parent.behavior_bound_instance_id, (to as BoundTarget).bound, dispatches)
        : startNew(input.dispatchId, behavior) // { combo: by_behavior }（edgeModesOf 已穷尽校验形态）
    if (at !== undefined) found.push(at)
  }
  const [first] = found
  return first !== undefined && found.every(a => JSON.stringify(a) === JSON.stringify(first)) ? first : undefined
}

/** 读取绑定开发实例既有派工的版本定义，避免向 `@1` 实例混写 `@2`（F062）。 */
function boundDefOf(bound: string | undefined, dispatches?: readonly Dispatch[]): BehaviorComboDef {
  const ver = bound === undefined ? undefined : dispatches?.find(x => x.behavior_combo_instance_id === bound && x.behavior_combo_def_version !== undefined)?.behavior_combo_def_version
  return comboDefOfVersion(ver) ?? BEHAVIOR_COMBO.develop
}

/** 绑定开发实例里的节点（开发实例的派工不带轨道与绑定）；没有绑定实例 → undefined。 */
function boundAssignment(bound: string | undefined, nodeId: string, dispatches?: readonly Dispatch[]): ComboAssignment | undefined {
  return bound === undefined ? undefined : assignmentAt(bound, boundDefOf(bound, dispatches), nodeId, undefined)
}

/**
 * F016 执行节点结果的落点（`recordOutcome` 落推荐与 Attention 派生共用一个判定，F016-CODE-019）：
 * - `none`：没有结果 / 定义或出边不在；`end`：实例结束；
 * - `user`：出边交给用户，或出边要落推荐而**落不了**（没有绑定实例、目标节点没有原作者）——派生 `verify_needs_user`；
 * - `recommend`：落到 `instanceId` 的 `node`，目标 = 该节点最近一次（非 proposed、非撤销、非失败）派工的作者（F016-CODE-072：越轨失败的
 *   实现派工不是原作者，回到它会再次失败）。
 * 这是出边的**路由**判定（`recordOutcome` 据此落推荐）；提醒与实例派生看 {@link outcomeNeedsUser}。
 */
export type OutcomeLanding =
  | { readonly kind: 'none' | 'end' | 'user' }
  | { readonly kind: 'recommend'; readonly def: BehaviorComboDef; readonly instanceId: string; readonly node: ComboNode; readonly author: Dispatch }

export function outcomeLandingOf(d: Dispatch, dispatches: readonly Dispatch[]): OutcomeLanding {
  const o = d.node_outcome?.outcome
  const def = comboDefOfVersion(d.behavior_combo_def_version)
  const edge = o === undefined ? undefined : def?.edges.find(e => e.from === d.behavior_node_id && e.outcome === o)
  if (def === undefined || edge === undefined) return { kind: 'none' }
  const to: unknown = edge.to
  if (to === 'end') return { kind: 'end' }
  if (to === 'user') return { kind: 'user' }
  const at = typeof to === 'string' ? { def, instanceId: d.behavior_combo_instance_id, nodeId: to }
    : typeof to === 'object' && to !== null && 'bound' in to ? { def: boundDefOf(d.behavior_bound_instance_id, dispatches), instanceId: d.behavior_bound_instance_id, nodeId: (to as { bound: string }).bound }
      : undefined
  if (at === undefined) return { kind: 'none' } // 跨组合出边：执行节点没有
  const node = at.def.nodes.find(n => n.id === at.nodeId)
  const instanceId = at.instanceId
  if (node === undefined || instanceId === undefined) return { kind: 'user' }
  const author = dispatches
    .filter(x => x.behavior_combo_instance_id === instanceId && x.behavior_node_id === node.id && x.state !== 'proposed' && x.state !== 'cancelled' && x.state !== 'failed')
    .sort(byCreated).at(-1)
  return author === undefined ? { kind: 'user' } : { kind: 'recommend', def: at.def, instanceId, node, author }
}

/**
 * F016-CODE-074：执行结果须交给用户（派生 `verify_needs_user`、实例停在执行节点）——出边交给用户 / 落不了（{@link outcomeLandingOf}
 * 为 `user`），或出边要落推荐而**推荐记录不在**（`recordOutcome` 的 propose 被拒、原作者没有执行组合；记录即事实，不另存「落推荐失败」
 * 标记）。崩在写结果与落推荐之间时同样提醒，启动补发落下推荐后即消失。推荐被用户拒绝 / 撤销仍算「在」（记录保留）。
 */
export function outcomeNeedsUser(d: Dispatch, dispatches: readonly Dispatch[]): boolean {
  const landing = outcomeLandingOf(d, dispatches)
  if (landing.kind === 'user') return true
  return landing.kind === 'recommend' && !dispatches.some(x => x.parent_dispatch_id === d.dispatch_id && x.origin === 'system_recommended')
}

/**
 * 推出这次实现的检视派工（沿 fail 边）：父派工是检视的，只看它（须为同实例里不通过的检视）；其余（直接派工、父派工不是检视——
 * 如执行节点的 impl_error / test_error 推荐、Finding 交回）取本实例在它之前**最近一次结算**的派工，它是不通过的检视（实例的下一节点
 * 由它推出）才算。不是来自 fail 边 → undefined（F016-CODE-010：不回落到实例里更早、已被返工处理过的检视与被取代的实现）。
 */
export function failEdgeVerifyOf(d: Dispatch, input: ComboStateInput): Dispatch | undefined {
  const instance = d.behavior_combo_instance_id
  const def = comboDefOfVersion(d.behavior_combo_def_version)
  if (instance === undefined || def === undefined) return undefined
  const intoNode = def.edges.some(e => e.outcome === 'fail' && e.to === d.behavior_node_id)
  if (!intoNode) return undefined
  const sug = suggestionsByDispatch(input)
  const failed = (v: Dispatch) => v.behavior_combo_instance_id === instance && verdictOf(v, sug.get(v.dispatch_id) ?? []) === 'fail'
  const parent = d.parent_dispatch_id === undefined ? undefined : input.dispatches.find(x => x.dispatch_id === d.parent_dispatch_id)
  if (parent !== undefined && canonicalBehaviorOf(parent.mode) === 'verify') return failed(parent) ? parent : undefined
  // 与实例派生同口径：已结算成员按结算时刻排序，取在本派工创建之前的最后一个。
  const prior = input.dispatches
    .filter(v => v.dispatch_id !== d.dispatch_id && v.behavior_combo_instance_id === instance && v.state === 'settled' && (v.settled_at ?? '') <= d.created_at)
    .sort((a, b) => (a.settled_at ?? '').localeCompare(b.settled_at ?? '') || byCreated(a, b))
    .at(-1)
  return prior !== undefined && failed(prior) ? prior : undefined
}
