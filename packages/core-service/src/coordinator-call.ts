/**
 * F005 T021 — 一次协调调用（design §5「协调调用」、§4「协调者 recommend 工具」；FR-006 / FR-007，DQ-004 / DQ-016，DOC-067 / 075 / 081）。
 *
 * 解析载体（Room.coordinator_combo_ref → Config.coordinator.defaultCarrier → dsh 原生缺省路由）→ **先写 `CoordinatorCall(pending)`**
 * （确定性 id，重放命中即原样返回）→ 装配协作元信息快照 → 构造输入（固定系统提示 + 快照 + 送出的建议）→ 调载体：
 * dsh 原生经 `ctx.llm`（缺失 → `failed(llm_unavailable)`），CLI 组合经 `runSealed`（封闭失败 → `failed`，**不降级**）→
 * 取第一次 recommend 调用 → 形状与语义校验（同一规则表）→ `done` 记 `no_next_step`（不算失败）；通过则经 `propose` 落
 * `coordinator_recommended` 推荐；其余一律 `failed`，**不重试**（用户可在提醒上再请求一次，新的触发键）。
 *
 * 协调不是派工：不写 `Dispatch`（推荐经 propose）/ `ExecutionRef` / `RoomParticipant`；CLI 载体的一次性会话 id 只记入调用记录。
 * 推荐目标只看派工目标清单（F041：dsh 原生成员执行器可用时原生组合在清单里、可被推荐；不可用时不在，推荐它被 `combo_unknown` 拒绝）；
 * 载体解析不变：原生引用作载体一律走 `ctx.llm`，不拉起成员进程。
 */
import { DSH_NATIVE_EXECUTOR_ID, comboRefOf, nativeComboRefOf, nativeRouteOf, normalizeNativeRef } from '@qiaozhi/orkest-contracts'
import type { ExecutorService, HostToolSpec } from '@qiaozhi/orkest-contracts'
import {
  COMBO_TIERS, HANDOFF_ACTIONS, coordinatorCallIdOf, coordinatorInputOf, parseRecommendArgs, validateSuggestion,
} from '@qiaozhi/orkest-core-domain'
import type { CoordinatorCall, CoordinatorSuggestionInput, Dispatch, HandoffSuggestionArgs, RecommendArgs } from '@qiaozhi/orkest-core-domain'
import { WORK_MODES } from '@qiaozhi/orkest-contracts'

import { writeCollabMetaSnapshot } from './collab-meta-source.ts'
import { parseComboRef } from './combo-ref.ts'
import type { CoreDeps } from './deps.ts'
import type { ComboFact, Rejection, Timers } from './dispatch-types.ts'
import { suggestionFactsOf } from './handoff-intake.ts'
import type { ProposeInput } from './recommendation.ts'
import { scopeWritable } from './scope-gate.ts'
import { tierGatedFacts } from './tier-gate.ts'

/** dsh 原生路由的引用借用 comboRef 格式，`dsh-native` 段为保留字（design §4「载体引用与两份清单」；F041 起与成员执行器同 id）。 */
export const NATIVE_EXECUTOR = DSH_NATIVE_EXECUTOR_ID

/** dsh 原生路由；`effort`（F041 T009b）= 组合引用的深度段，作为 dsh `GenerateOptions.reasoningEffort` 下发，缺省 = provider 缺省。 */
export interface NativeRoute { readonly provider: string; readonly model: string; readonly effort?: string }

/** 原生路由清单：列得出的路由 + 列模型出错的 provider（这些 provider 下的 ref 判不了在不在清单里，F005-CODE-029）。 */
export interface NativeRouteListing {
  readonly routes: readonly NativeRoute[]
  readonly unlisted: readonly string[]
}

/** dsh 原生载体：`ctx.llm` 的窄接口（生产由插件入口适配；测试注入替身）。 */
export interface NativeCarrier {
  /** 服务此刻是否在（`ctx.llm` 是可选依赖，可能随时装卸）；缺省视为在。 */
  available?(): boolean
  routes(): Promise<NativeRouteListing>
  /** 缺省路由；没有配置任何模型 → undefined。 */
  defaultRoute(): Promise<NativeRoute | undefined>
  /** 一次调用，只带 recommend 工具；返回模型第一次工具调用的入参（没有调用 → toolArgs 缺省）。 */
  recommend(input: { readonly route: NativeRoute; readonly system: string; readonly prompt: string; readonly tool: HostToolSpec; readonly signal: AbortSignal }): Promise<{ readonly toolArgs?: unknown }>
}

/**
 * 原生路由的引用（F041 design §3 / DQ-006）：与原生成员组合同一形态 `dsh-native//<provider>%2F<model>/`。F005 落盘的旧形态
 * （configId = provider）只在读出处经 `normalizeNativeRef` 归一，不改写（#7 / DR-002）。
 */
export const nativeRefOf = (route: NativeRoute): string => nativeComboRefOf(route)

export const RECOMMEND_TOOL: HostToolSpec = Object.freeze({
  name: 'recommend',
  description: '根据成员建议与协作元信息给出下一步推荐：交给哪个执行组合、用什么工作模式、为什么，并列出候选与排除原因；'
    + '认为无需下一步时 action=done。可顺带为未标档次的组合标档次。只调用一次。',
  inputSchema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: [...HANDOFF_ACTIONS] },
      combo_ref: { type: 'string' },
      mode: { type: 'string', enum: [...WORK_MODES] },
      instruction: { type: 'string' },
      reason: { type: 'string' },
      candidates: { type: 'array', items: { type: 'string' } },
      excluded: { type: 'array', items: { type: 'object', properties: { combo_ref: { type: 'string' }, reason: { type: 'string' } }, required: ['combo_ref', 'reason'], additionalProperties: false } },
      tiers: {
        type: 'array',
        items: { type: 'object', properties: { combo_ref: { type: 'string' }, tier: { type: 'string', enum: [...COMBO_TIERS] }, basis: { type: 'string' } }, required: ['combo_ref', 'tier', 'basis'], additionalProperties: false },
      },
    },
    required: ['action', 'reason'],
    additionalProperties: false,
  },
})

export interface CallRequest {
  readonly roomId: string
  readonly trigger: CoordinatorCall['trigger']
  readonly initiatedBy: CoordinatorCall['initiated_by']
  /** 触发键：系统触发取触发对象，用户触发取 `user:<idempotencyKey>`。 */
  readonly triggerKey: string
  readonly subjectDispatchId?: string
  readonly groupId?: string
  /** 送给协调者的建议（按展示顺序）。 */
  readonly suggestionIds: readonly string[]
}

export interface CoordinatorCallDeps extends CoreDeps {
  readonly comboFacts: () => Promise<readonly ComboFact[]>
  /** `list` 可选：用来区分「执行器在线但清单里没有这个组合」（过期）与「执行器暂时不可用」（走原调用路径）。 */
  readonly executors: Pick<ExecutorService, 'runSealed'> & Partial<Pick<ExecutorService, 'list'>>
  readonly llm?: NativeCarrier
  /** 协调载体缺省（`Config.coordinator.defaultCarrier`，经用户设置热生效，故每次现取）。 */
  readonly defaultCarrier?: () => string | undefined
  /** 单次调用上限（缺省 60 秒）。 */
  readonly timeoutMs?: number
  /** dsh 原生载体的超时计时（缺省真实定时器；测试注入手动定时器，F005-CODE-013）。 */
  readonly timers?: Timers
  readonly propose: (input: ProposeInput) => Promise<Dispatch | Rejection>
  readonly onProposed?: (recommendation: Dispatch) => void
  /** 顺带标档次（T023 接上）。 */
  readonly onTiers?: (tiers: NonNullable<RecommendArgs['tiers']>, call: CoordinatorCall) => Promise<void>
}

type Carrier =
  | { readonly kind: 'native'; readonly ref: string; readonly route?: NativeRoute }
  | { readonly kind: 'cli'; readonly ref: string }
  /** 设置 / Room 覆盖指向的载体已不在协调载体清单里（F005-CODE-012）：明确失败，不去拉起。 */
  | { readonly kind: 'unknown'; readonly ref: string }
type Invoked = { readonly args?: unknown; readonly failure?: string; readonly sessionRef?: string }

const TIMEOUT_MS = 60_000
const REAL_TIMERS: Timers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: handle => { clearTimeout(handle as ReturnType<typeof setTimeout>) },
}

/** 执行一次协调调用；同一触发键重放直接返回已有记录。 */
export async function runCoordinatorCall(deps: CoordinatorCallDeps, request: CallRequest): Promise<CoordinatorCall | undefined> {
  const { store, now } = deps
  const id = coordinatorCallIdOf(request.roomId, request.triggerKey)
  const existing = store.get('coordinator_calls', id)
  if (existing !== undefined) return existing
  const room = store.get('rooms', request.roomId)
  if (room === undefined) return undefined
  if (scopeWritable(store, room.room_id) !== undefined) return undefined // F011：作用域闸（关闭途中不发起协调调用）
  const started = Date.parse(now())
  // F052 FR-011：不支持作用域当前审批档的组合判为不可用（协调者看不到它们可选，选了即 invalid_recommendation）。
  const combos = tierGatedFacts(deps, { roomId: room.room_id }, await deps.comboFacts())
  const carrier = await carrierOf(deps, room.coordinator_combo_ref, combos)
  const snapshot = await writeCollabMetaSnapshot(deps, { roomId: room.room_id }, combos)
  const tiers = new Map(store.list('combo_tiers').map(t => [t.combo_ref, t]))
  const input = coordinatorInputOf({
    trigger: request.trigger, meta: snapshot.content, suggestions: suggestionInputsOf(deps, request.suggestionIds),
    untiered: combos.map(c => c.comboRef).filter(ref => tiers.get(ref) === undefined || tiers.get(ref)?.source === 'auto'),
  })
  const pending: CoordinatorCall = {
    id, room_id: room.room_id, ...(room.task_id === undefined ? {} : { task_id: room.task_id }), trigger: request.trigger, initiated_by: request.initiatedBy,
    ...(request.groupId === undefined ? {} : { group_id: request.groupId }),
    ...(request.subjectDispatchId === undefined ? {} : { subject_dispatch_id: request.subjectDispatchId }),
    carrier_combo_ref: carrier.ref, collab_meta_snapshot_id: snapshot.id, suggestion_ids: [...request.suggestionIds], input_fields: [...input.fields],
    outcome: 'pending', created_at: now(),
  }
  // F011-CODE-004：上面的准备是异步的（组合事实、载体、协作元信息），期间作用域可能已挂闸或任务已关闭——登记前同步地再判一次
  // （判定与写入之间没有 await：挂闸要么在此之前、被拒；要么在登记之后，等同关闭前已在飞的调用，落推荐时被闸拦下）。
  if (store.get('rooms', room.room_id) === undefined || scopeWritable(store, room.room_id) !== undefined) return undefined
  await store.put('coordinator_calls', pending)
  // 写入 pending 之后任何异常都要落终态（F005-CODE-001）：派生规则表没有 pending 行，停在 pending 用户看不到任何提醒，
  // 同一触发键重放又命中它原样返回——这次调用就永远不会再发生，只有下次重启才被清理。
  try {
    return await conclude(deps, request, pending, carrier, input, { started, combos, roomId: room.room_id })
  } catch (error) {
    const reason = `internal_error: ${error instanceof Error ? error.message : String(error)}`
    console.error(`[orkest] 协调调用 ${id} 中途出错，记为失败`, error)
    const failed: CoordinatorCall = { ...pending, outcome: 'failed', failure_reason: reason, duration_ms: Math.max(0, Date.parse(now()) - started) }
    await store.put('coordinator_calls', failed).catch((e: unknown) => { console.error(`[orkest] 协调调用 ${id} 的失败结论写不进去（重启时按残留 pending 清理）`, e) })
    return failed
  }
}

async function conclude(
  deps: CoordinatorCallDeps, request: CallRequest, pending: CoordinatorCall, carrier: Carrier, input: { readonly system: string; readonly prompt: string },
  ctx: { readonly started: number; readonly combos: readonly ComboFact[]; readonly roomId: string },
): Promise<CoordinatorCall> {
  const { store, now } = deps
  const { started, combos } = ctx
  const id = pending.id
  const invoked = await invoke(deps, carrier, input)
  const base = { ...pending, ...(invoked.sessionRef === undefined ? {} : { sealed_session_ref: invoked.sessionRef }) }
  const finish = async (fields: Partial<CoordinatorCall>): Promise<CoordinatorCall> => {
    const done: CoordinatorCall = { ...base, ...fields, duration_ms: Math.max(0, Date.parse(now()) - started) }
    await store.put('coordinator_calls', done)
    return done
  }
  if (invoked.failure !== undefined) return finish({ outcome: 'failed', failure_reason: invoked.failure })
  if (invoked.args === undefined) return finish({ outcome: 'failed', failure_reason: 'no_tool_call' })
  const parsed = parseRecommendArgs(invoked.args)
  const rawArgs = invoked.args !== null && typeof invoked.args === 'object' && !Array.isArray(invoked.args) ? invoked.args as Record<string, unknown> : { value: invoked.args }
  if (!parsed.ok) return finish({ outcome: 'failed', failure_reason: `invalid_args: ${parsed.reason}`, recommend_args: rawArgs })
  const args = parsed.args
  const subject = request.subjectDispatchId === undefined ? undefined : store.get('dispatches', request.subjectDispatchId)
  if (args.tiers !== undefined && args.tiers.length > 0) await deps.onTiers?.(args.tiers, base)
  if (args.action === 'done') return finish({ outcome: 'no_next_step', recommend_args: rawArgs })
  const facts = subject === undefined
    ? { ...suggestionFactsOf(deps, { combo_snapshot: {} } as Dispatch, combos) }
    : suggestionFactsOf(deps, subject, combos)
  const verdict = validateSuggestion(args, facts)
  if (!verdict.ok) return finish({ outcome: 'failed', failure_reason: `invalid_recommendation: ${verdict.reasons.map(r => r.code).join(',')}`, recommend_args: rawArgs })
  const proposed = await deps.propose(proposalOf(ctx.roomId, id, subject, args, verdict.notBefore))
  if ('ok' in proposed) return finish({ outcome: 'failed', failure_reason: `propose_rejected: ${proposed.code}`, recommend_args: rawArgs })
  deps.onProposed?.(proposed)
  return finish({ outcome: 'recommended', recommend_args: rawArgs, recommended_dispatch_id: proposed.dispatch_id })
}

/** 重启残留的 pending 调用 → failed(interrupted)（启动顺序第 2 步，先于补发扫描，否则补发新建的 pending 会被误判）。 */
export async function failInterruptedCalls(deps: CoreDeps): Promise<number> {
  let n = 0
  for (const c of deps.store.list('coordinator_calls')) {
    if (c.outcome !== 'pending') continue
    await deps.store.put('coordinator_calls', { ...c, outcome: 'failed', failure_reason: 'interrupted' })
    n += 1
  }
  return n
}

/**
 * 载体解析：Room 覆盖 → Config 缺省 → dsh 原生缺省路由（design §5）。空白视为未设置（用户把设置清空）；
 * 指向的载体不在协调载体清单（派工目标清单 ∪ dsh 原生路由）里 → unknown（F005-CODE-012）。
 * 只有清单确实拿到才判 unknown：原生服务不在 / 列模型出错、CLI 执行器不在线时清单不完整，交给原调用路径报
 * llm_unavailable / carrier_error / 封闭失败，不误报「设置已过期」（F005-CODE-025）。
 */
async function carrierOf(deps: CoordinatorCallDeps, roomCarrier: string | undefined, combos: readonly ComboFact[]): Promise<Carrier> {
  const set = (v: string | undefined): string | undefined => (v === undefined || v.trim() === '' ? undefined : v)
  // F041 DQ-006：Room 覆盖与全局缺省读出即归一（旧原生引用 → 新形态），之后的比较与调用记录只见新形态。
  const raw = set(roomCarrier) ?? set(deps.defaultCarrier?.())
  const ref = raw === undefined ? undefined : normalizeNativeRef(raw)
  if (ref === undefined) {
    const route = await deps.llm?.defaultRoute()
    return route === undefined ? { kind: 'native', ref: comboRefOf({ executorId: NATIVE_EXECUTOR, model: 'default' }) } : { kind: 'native', ref: nativeRefOf(route), route }
  }
  const parsed = parseComboRef(ref)
  if (parsed?.executorId === NATIVE_EXECUTOR) {
    if (await nativeListed(deps.llm, ref) === 'absent') return { kind: 'unknown', ref }
    const route = nativeRouteOf(ref)
    return { kind: 'native', ref, ...(route === undefined ? {} : { route: { provider: route.provider, model: route.model, ...(route.effort === undefined ? {} : { effort: route.effort }) } }) }
  }
  // F007 FR-011：在派工目标里但执行器没有封闭执行入口（OpenCode）→ 不在协调载体清单里，不去拉起。
  const fact = combos.find(c => c.comboRef === ref)
  if (fact !== undefined) return fact.sealed === true ? { kind: 'cli', ref } : { kind: 'unknown', ref }
  if (parsed === undefined) return { kind: 'unknown', ref }
  // 派工目标清单只含在线执行器的组合：执行器不在线（或列不出执行器）时判不了，走原调用路径；已卸载的执行器仍判 unknown。
  // 不可封闭的执行器离线也判 unknown：它上线了也当不了载体，这不是「清单暂时拿不到」。
  const listing = deps.executors.list === undefined ? undefined : await deps.executors.list().catch(() => undefined)
  if (listing === undefined) return { kind: 'cli', ref }
  const executor = listing.find(l => l.descriptor.id === parsed.executorId)
  return executor !== undefined && executor.capabilities.state !== 'online' && executor.sealed === true ? { kind: 'cli', ref } : { kind: 'unknown', ref }
}

/**
 * 原生 ref 在不在协调载体清单里：`absent` 只在清单确实拿到、该 provider 列得出且不含它时给出；服务不在、清单读不出、
 * 该 provider 列模型出错 → `undetermined`（调用时走原路径，写 Room 覆盖时不拒，F005-CODE-025 / 029）。
 */
export async function nativeListed(llm: NativeCarrier | undefined, ref: string): Promise<'listed' | 'absent' | 'undetermined'> {
  if (llm === undefined || llm.available?.() === false) return 'undetermined'
  const listing = await llm.routes().catch(() => undefined)
  if (listing === undefined) return 'undetermined'
  // 清单按 provider / 模型比：深度不在清单维度上（F041 T009b，带深度段的引用与同一模型的无深度引用同在清单里）。
  const route = nativeRouteOf(normalizeNativeRef(ref))
  if (route !== undefined && listing.routes.some(r => r.provider === route.provider && r.model === route.model)) return 'listed'
  const provider = route?.provider
  return provider !== undefined && listing.unlisted.includes(provider) ? 'undetermined' : 'absent'
}

async function invoke(deps: CoordinatorCallDeps, carrier: Carrier, input: { readonly system: string; readonly prompt: string }): Promise<Invoked> {
  const timeoutMs = deps.timeoutMs ?? TIMEOUT_MS
  if (carrier.kind === 'unknown') return { failure: `unknown_carrier: ${carrier.ref} 不在协调载体清单里（设置或会话覆盖已过期）` }
  if (carrier.kind === 'native') {
    if (deps.llm === undefined || deps.llm.available?.() === false) return { failure: 'llm_unavailable' }
    if (carrier.route === undefined) return { failure: 'no_native_route' }
    const abort = new AbortController()
    const timers = deps.timers ?? REAL_TIMERS
    const timer = timers.setTimeout(() => { abort.abort() }, timeoutMs)
    try {
      const timeout = new Promise<'timeout'>(resolve => { abort.signal.addEventListener('abort', () => { resolve('timeout') }) })
      const out = await Promise.race([deps.llm.recommend({ route: carrier.route, system: input.system, prompt: input.prompt, tool: RECOMMEND_TOOL, signal: abort.signal }), timeout])
      return out === 'timeout' ? { failure: 'timeout' } : out.toolArgs === undefined ? {} : { args: out.toolArgs }
    } catch (error) {
      return { failure: `carrier_error: ${error instanceof Error ? error.message : String(error)}` }
    } finally { timers.clearTimeout(timer) }
  }
  const combo = parseComboRef(carrier.ref)
  if (combo === undefined) return { failure: 'unknown_carrier' }
  let first: unknown
  let called = false
  const outcome = await deps.executors.runSealed({
    executorId: combo.executorId, ...(combo.configId === undefined ? {} : { configId: combo.configId }), model: combo.model,
    ...(combo.effort === undefined ? {} : { effort: combo.effort }), prompt: `${input.system}\n\n${input.prompt}`, hostTools: [RECOMMEND_TOOL], timeoutMs,
    onHostToolCall: async call => {
      if (call.toolName !== RECOMMEND_TOOL.name) return { ok: false, text: '宿主未接收该工具' }
      if (called) return { ok: false, text: '只调用一次：以第一次为准' }
      called = true
      first = call.args
      return { ok: true, text: '已收到' }
    },
  })
  const sessionRef = outcome.cliSessionRef === undefined ? {} : { sessionRef: outcome.cliSessionRef }
  if (outcome.ended !== 'completed') return { failure: outcome.ended, ...sessionRef }
  return called ? { args: first, ...sessionRef } : sessionRef
}

function suggestionInputsOf(deps: CoreDeps, ids: readonly string[]): CoordinatorSuggestionInput[] {
  const out: CoordinatorSuggestionInput[] = []
  for (const id of ids) {
    const s = deps.store.get('handoff_suggestions', id)
    if (s === undefined) continue
    const label = deps.store.get('dispatches', s.dispatch_id)?.combo_snapshot.combo_label ?? '成员'
    out.push({ memberLabel: label, args: s.args as unknown as HandoffSuggestionArgs, verdict: s.verdict, reasonCodes: s.reasons.map(r => r.code) })
  }
  return out
}

function proposalOf(roomId: string, callId: string, subject: Dispatch | undefined, args: RecommendArgs, notBefore: number | undefined): ProposeInput {
  return {
    roomId, origin: 'coordinator_recommended', sourceId: callId, ...(subject === undefined ? {} : { parentDispatchId: subject.dispatch_id }),
    comboRef: args.combo_ref ?? '', mode: args.mode ?? 'implement', instruction: args.instruction ?? `（协调者推荐）${args.reason}`,
    recommendation: {
      source: 'coordinator', coordinator_call_id: callId, action: args.action as Exclude<RecommendArgs['action'], 'done'>, rule: 'coordinator', reason: args.reason,
      ...(args.candidates === undefined ? {} : { candidates: args.candidates }), ...(args.excluded === undefined ? {} : { excluded: args.excluded }),
    },
    ...(notBefore === undefined ? {} : { notBefore }),
  }
}
