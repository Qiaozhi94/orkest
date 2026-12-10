/**
 * F016 T016 — 执行节点的具名结果（spec `FR-009` / `FR-010` / `IR-003`；design §4「能力推荐、补附推荐与结果记录」、§5 推进机制 1）。
 *
 * 结果只经这里写到派工上（`Dispatch.node_outcome`，插件核对原始工具事件后上报；成员的 handoff 不是执行结论），**先写结果、
 * 再按「验证」组合出边落推荐**（同一 `propose` 路径与确定性 id，崩在两步之间由启动补发补上）：
 * - 节点出边（`test_error` → 验证实现）：目标 = 本实例在该节点最近一次派工的成员；
 * - 绑定实例出边（`impl_error` → 开发「实现」）：目标 = 绑定开发实例在该节点最近一次派工的成员；没有绑定 → 不落推荐，交给用户；
 * - `end` / `user`：不落推荐（实例结束 / 派生提醒 `verify_needs_user`，attention-derive）。
 * 推荐来源 `system_recommended`；归属在落推荐时就算好写进 proposed 记录——`impl_error` 与 `test_error` 的目标行为都是「实现」，
 * 确认时只按行为猜不出走的是哪条出边（recommendation.ts `behaviorComboOf` 沿用它）。
 */
import { COMMAND_OUTCOME_RESULTS, comboDefOfVersion, lastSettledOf, outcomeLandingOf } from '@qiaozhi/orkest-core-domain'
import type { ComboAssignment, CommandOutcomeDetail, Dispatch, EdgeOutcome } from '@qiaozhi/orkest-core-domain'

import type { CoreDeps } from './deps.ts'
import { EVIDENCE_COMMAND_MAX_LENGTH, EVIDENCE_LIMITS } from './handoff-evidence.ts'
import { commandPlanText } from './node-sources.ts'
import { latestExecutionOf } from './queries.ts'
import type { Rejection } from './dispatch-types.ts'
import type { ProposeInput } from './recommendation.ts'
import { reject } from './rejection.ts'

export interface RecordOutcomeInput {
  readonly executionId: string
  readonly outcome: EdgeOutcome
  /** 证据引用（如 `check:<execution_id>`）。 */
  readonly checkRef: string
  /** 逐条命令结论（F016-CODE-073，可选）：随结果落到 `node_outcome.detail`，返工指令据此渲染「命令 → 退出码 / 未运行 / 被拒」。 */
  readonly detail?: readonly CommandOutcomeDetail[]
}

const RESULTS: ReadonlySet<unknown> = new Set(COMMAND_OUTCOME_RESULTS)

/**
 * `detail` 的上限（F016-CODE-081）：条数按命令清单上限（清单来自一次 `handoff` 的 `evidence.commands`），命令原文按清单单条上限；
 * `observed` 是执行成员实际跑的命令全文，不受清单约束，另截短。超出的截掉、加「…」。
 */
export const OUTCOME_DETAIL_MAX_ITEMS = EVIDENCE_LIMITS.commands
export const OUTCOME_DETAIL_MAX_COMMAND = EVIDENCE_COMMAND_MAX_LENGTH
export const OUTCOME_DETAIL_MAX_OBSERVED = 500

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}…` : text)

/** 逐条命令结论的运行期形状（能力入参只有类型声明）；不合形状 → undefined。只保留已知字段，按上限截。 */
function detailOf(raw: unknown): CommandOutcomeDetail[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: CommandOutcomeDetail[] = []
  for (const item of (raw as unknown[]).slice(0, OUTCOME_DETAIL_MAX_ITEMS)) {
    const i = (item ?? {}) as Record<string, unknown>
    if (typeof i.command !== 'string' || !RESULTS.has(i.result)) return undefined
    if ((i.exit_code !== undefined && !Number.isInteger(i.exit_code)) || (i.denied !== undefined && typeof i.denied !== 'boolean') || (i.observed !== undefined && typeof i.observed !== 'string')) return undefined
    out.push({
      command: clip(i.command, OUTCOME_DETAIL_MAX_COMMAND), result: i.result as CommandOutcomeDetail['result'], ...(i.exit_code === undefined ? {} : { exit_code: i.exit_code as number }),
      ...(i.denied === undefined ? {} : { denied: i.denied as boolean }), ...(i.observed === undefined ? {} : { observed: clip(i.observed as string, OUTCOME_DETAIL_MAX_OBSERVED) }),
    })
  }
  return out
}

/**
 * 成员实际跑的命令作引用数据渲染（F016-CODE-081）：空白（含换行）折成一个空格、整体加引号转义——它进的是下一位成员的指令，
 * 原样换行就能伪造出指令行。
 */
const quotedOneLine = (text: string): string => JSON.stringify(text.replace(/\s+/gu, ' ').trim())

/** 一条命令的结论文字：退出码 / 未运行 / 被拒 / 改写 / 未知。 */
function detailLine(i: CommandOutcomeDetail): string {
  const tail = i.result === 'missing' ? (i.denied === true ? '被拒（审批拒绝）' : '未运行')
    : i.result === 'modified' ? `未按原文运行（实际运行的命令，引用原文：${i.observed === undefined ? '?' : quotedOneLine(i.observed)}）`
    : i.exit_code !== undefined ? `退出码 ${String(i.exit_code)}`
    : i.result === 'failed' ? '失败（无退出码：超时、被信号终止、被停止或沙箱拒绝）' : '结果未知（取不到退出码）'
  return `- ${i.command} → ${tail}`
}

export interface RecordOutcomeDeps extends CoreDeps {
  readonly propose: (input: ProposeInput) => Promise<Dispatch | Rejection>
  /** 写派工（在派工服务的串行队列里）。 */
  readonly write: (fn: () => Promise<Dispatch | Rejection>) => Promise<Dispatch | Rejection>
}

const OUTCOME_TEXT: Readonly<Partial<Record<EdgeOutcome, string>>> = {
  pass: '通过', impl_error: '实现错', test_error: '测试错', env_error: '环境错', design_defect: '设计缺陷', evidence_incomplete: '证据不完整',
}
const ASK: Readonly<Partial<Record<EdgeOutcome, string>>> = {
  impl_error: '请按上面的执行证据修正实现；不改测试。',
  test_error: '请按上面的执行证据修正测试与命令清单；不改实现。',
}

/**
 * F016-CODE-010：返工推荐的指令带上执行证据本身——核对结论、执行成员给的失败分类与依据、所执行的命令清单（成员看不到验收视图，
 * 证据只能经指令到达；落推荐时冻结，确认前用户可改）。F016-CODE-073：结果带了逐条命令结论时，命令清单换成「命令 → 退出码 /
 * 未运行 / 被拒」逐条（结论以证据为准，#34）；没带（早于它的结果）时仍列命令清单。
 */
function instructionOf(deps: CoreDeps, d: Dispatch, o: EdgeOutcome, checkRef: string): string {
  const head = `执行结果：${OUTCOME_TEXT[o] ?? o}`
  const ask = ASK[o]
  if (ask === undefined) return head
  const exec = latestExecutionOf(deps, d.dispatch_id)
  const failure = exec === undefined ? undefined : deps.store.list('handoff_suggestions')
    .filter(s => s.execution_id === exec.execution_id && s.evidence?.accepted.failure_class !== undefined)
    .sort((a, b) => a.call_seq - b.call_seq).at(-1)?.evidence?.accepted.failure_class
  const planRef = d.context_refs?.find(r => r.kind === 'command_plan')?.id
  const plan = planRef === undefined ? '' : commandPlanText(deps.store, planRef)
  const detail = d.node_outcome?.detail ?? []
  return [
    `${head}（命令核对：未通过，${checkRef}）。`,
    ...(failure === undefined ? [] : [`执行成员的失败分类：${OUTCOME_TEXT[failure.class] ?? failure.class}——${failure.reason}`]),
    ...(detail.length > 0 ? ['逐条命令结果：', ...detail.map(detailLine)] : plan === '' ? [] : ['所执行的命令清单：', plan]),
    ask,
  ].join('\n')
}

/** 写结果（幂等：已有结果不改写），再落推荐。返回写好结果的派工。 */
export async function recordOutcome(deps: RecordOutcomeDeps, input: RecordOutcomeInput): Promise<Dispatch | Rejection> {
  // F016-CODE-043：空引用在这里拒绝（不留到 CoreStore.put 的 schema 校验抛错）。
  if (input.checkRef.trim() === '') return reject('invalid_input', '证据引用不能为空')
  const detail = input.detail === undefined ? undefined : detailOf(input.detail)
  // 逐条结论只是返工指令的呈现：形状不对（含两侧结果枚举不同步）丢弃 detail、记 warn，结果照记——不能因它让实例永停执行节点（F016-CODE-079）。
  if (input.detail !== undefined && detail === undefined) console.warn(`[orkest] 执行 ${input.executionId} 的逐条命令结论形状不对，已丢弃（结果照记）`)
  const exec = deps.store.get('executions', input.executionId)
  if (exec === undefined) return reject('execution_unknown', `执行不存在：${input.executionId}`)
  const d0 = deps.store.get('dispatches', exec.dispatch_id)
  if (d0 === undefined) return reject('dispatch_not_found', `派工不存在：${exec.dispatch_id}`)
  if (d0.mode !== 'execute' || d0.behavior_node_id === undefined) return reject('invalid_input', '只有「验证」组合执行节点上的执行派工有具名结果')
  const def = comboDefOfVersion(d0.behavior_combo_def_version)
  const edge = def?.edges.find(e => e.from === d0.behavior_node_id && e.outcome === input.outcome)
  if (def === undefined || edge === undefined) return reject('invalid_input', `结果 ${input.outcome} 不在当前节点的出边上`)
  const latest = latestExecutionOf(deps, d0.dispatch_id)
  if (latest?.execution_id !== exec.execution_id) return reject('precondition_changed', `执行 ${exec.execution_id} 不是该派工最新的一次执行`, 'execution_superseded')
  const written = await deps.write(async () => {
    const d = deps.store.get('dispatches', d0.dispatch_id)
    if (d === undefined) return reject('dispatch_not_found', `派工不存在：${d0.dispatch_id}`)
    if (d.node_outcome !== undefined) return d
    // 只给已结算、且仍是实例当前节点的执行派工记结果（在队列内复查：之后又派了一次执行、或派工未结算 / 失败，结果都不再推进实例）。
    if (d.state !== 'settled') return reject('precondition_changed', `派工 ${d.dispatch_id} 未正常结算（${d.state}），不记结果`, 'dispatch_not_settled')
    const instance = d.behavior_combo_instance_id
    const current = instance === undefined ? undefined : lastSettledOf(deps.store.list('dispatches').filter(x => x.behavior_combo_instance_id === instance))
    if (current?.dispatch_id !== d.dispatch_id) return reject('precondition_changed', `派工 ${d.dispatch_id} 已不是实例的当前节点`, 'node_not_current')
    const next: Dispatch = {
      ...d, node_outcome: { outcome: input.outcome, source: 'evidence_check', check_ref: input.checkRef, recorded_at: deps.now(), ...(detail === undefined ? {} : { detail }) },
    }
    await deps.store.put('dispatches', next)
    return next
  })
  if ('ok' in written) return written
  await landOutcome(deps, written)
  return written
}

/** 启动补发：有结果、出边要落推荐而推荐还没落的执行派工（崩在两步之间）。确定性 id，重跑安全。 */
export async function replayOutcomeRecommendations(deps: RecordOutcomeDeps): Promise<void> {
  for (const d of deps.store.list('dispatches')) if (d.mode === 'execute' && d.node_outcome !== undefined) await landOutcome(deps, d)
}

async function landOutcome(deps: RecordOutcomeDeps, d: Dispatch): Promise<void> {
  const o = d.node_outcome?.outcome
  // 与 Attention 同一判定（F016-CODE-019）：落不了推荐（没有绑定实例 / 目标节点没有原作者）→ 交给用户，派生 verify_needs_user。
  // 下面的 propose 被拒 / 原作者没有组合：推荐记录不在，Attention 与实例派生同样交给用户（`outcomeNeedsUser`，F016-CODE-074）。
  const landing = outcomeLandingOf(d, deps.store.list('dispatches'))
  if (o === undefined || landing.kind !== 'recommend') return
  const { author, node, instanceId, def } = landing
  const comboRef = deps.store.get('participants', author.target_participant_id)?.combo_ref ?? author.combo_snapshot.combo_ref
  if (comboRef === undefined) { console.error(`[orkest] 执行派工 ${d.dispatch_id} 的结果推荐没有落下：原作者 ${author.target_participant_id} 没有执行组合`); return }
  const bound = d.behavior_bound_instance_id
  // 回到本实例的节点沿用绑定；回到绑定的开发实例时 `d` 的绑定 id 不带过去（开发实例的派工不带绑定）。
  const keepBound = instanceId === d.behavior_combo_instance_id && bound !== undefined
  const assignment: ComboAssignment = {
    behavior_combo_instance_id: instanceId, behavior_node_id: node.id, behavior_combo_def_version: def.version,
    ...(node.track === undefined ? {} : { track: node.track }), ...(keepBound ? { behavior_bound_instance_id: bound } : {}),
  }
  const proposed = await deps.propose({
    roomId: d.room_id, origin: 'system_recommended', sourceId: `outcome:${d.dispatch_id}`, parentDispatchId: d.dispatch_id,
    comboRef, targetParticipantId: author.target_participant_id, mode: node.behavior,
    instruction: instructionOf(deps, d, o, d.node_outcome?.check_ref ?? ''),
    recommendation: { source: 'system', action: 'next_member', rule: 'system_edge', reason: `执行结果：${OUTCOME_TEXT[o] ?? o}` },
    behaviorCombo: assignment,
  })
  if ('ok' in proposed) console.error(`[orkest] 执行派工 ${d.dispatch_id} 的结果推荐没有落下：${proposed.code} ${proposed.message}`)
}
