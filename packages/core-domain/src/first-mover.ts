/**
 * 先手推荐率（F005 FR-011 / TR-003；design §6「先手推荐率」、DQ-012，DOC-067 / 087）：只读计算，从持久字段现算。
 *
 * 分母 = recommendation_outcome 非空的推荐派工（含 expired）；分子 = 其中 accepted_as_is、`created_at` 早于「下一条消息」、
 * 且不是 `initiated_by = user` 的协调调用产生的。排除：discuss 模式、确认后以额度 / 登录失败（rate_limited / not_signed_in）、
 * F016 的系统 / 能力来源推荐。
 * 入参用本文件内的只读输入类型（DOC-063），能直接吃存储快照。
 * F011：「下一条消息」的范围按有效任务（Room 现属任务）找，派工上的 `task_id` 快照不参与（FR-013）。
 */
import { effectiveTaskOf, roomTaskIndexOf } from './effective-task.ts'

export interface FirstMoverInput {
  readonly rooms: readonly { readonly room_id: string; readonly task_id?: string }[]
  readonly participants: readonly { readonly participant_id: string; readonly room_id: string; readonly kind: string }[]
  readonly messages: readonly { readonly message_id: string; readonly room_id: string; readonly author_participant_id: string; readonly created_at: string }[]
  readonly dispatches: readonly {
    readonly dispatch_id: string
    readonly room_id: string
    readonly task_id?: string
    readonly state: string
    readonly created_at: string
    readonly settled_at?: string
    readonly source_message_id?: string
    readonly mode?: string
    readonly failure_code?: string
    readonly parent_dispatch_id?: string
    readonly recommendation?: { readonly rule?: string; readonly coordinator_call_id?: string; readonly source?: string }
    readonly recommendation_outcome?: string
  }[]
  /** 协调调用（T015 起在存储里）；缺省视为没有。 */
  readonly coordinatorCalls?: readonly { readonly id: string; readonly initiated_by: string; readonly group_id?: string }[]
}

const EXCLUDED_FAILURES = new Set(['rate_limited', 'not_signed_in'])

export function firstMoverRate(input: FirstMoverInput): { readonly numerator: number; readonly denominator: number; readonly rate: number | undefined } {
  const byId = new Map(input.dispatches.map(d => [d.dispatch_id, d]))
  const calls = new Map((input.coordinatorCalls ?? []).map(c => [c.id, c]))
  const taskOfRoom = roomTaskIndexOf(input.rooms)
  const users = new Set(input.participants.filter(p => p.kind === 'user').map(p => p.participant_id))
  const scopeOf = (roomId: string, taskId: string | undefined): string => (taskId === undefined ? `room:${roomId}` : `task:${taskId}`)
  const userMessages = input.messages
    .filter(m => users.has(m.author_participant_id))
    .map(m => ({ scope: scopeOf(m.room_id, effectiveTaskOf(m, taskOfRoom)), at: Date.parse(m.created_at) }))

  let numerator = 0
  let denominator = 0
  for (const d of input.dispatches) {
    if (d.recommendation_outcome === undefined || d.mode === 'discuss') continue
    // F016：系统出边推出的、用户经能力（插件）自己发起的推荐都不是成员或协调者的先手（design §3「推荐的来源」）。
    if (d.recommendation?.source === 'system' || d.recommendation?.source === 'capability') continue
    if (d.state === 'failed' && d.failure_code !== undefined && EXCLUDED_FAILURES.has(d.failure_code)) continue
    denominator += 1
    if (d.recommendation_outcome !== 'accepted_as_is') continue
    const call = d.recommendation?.coordinator_call_id === undefined ? undefined : calls.get(d.recommendation.coordinator_call_id)
    if (call?.initiated_by === 'user') continue
    const reference = referenceTime(d, call, byId, input.dispatches)
    if (reference === undefined) continue
    const scope = scopeOf(d.room_id, effectiveTaskOf(d, taskOfRoom))
    const next = userMessages.filter(m => m.scope === scope && m.at > reference).reduce<number | undefined>((min, m) => (min === undefined || m.at < min ? m.at : min), undefined)
    if (next === undefined || Date.parse(d.created_at) < next) numerator += 1
  }
  return { numerator, denominator, rate: denominator === 0 ? undefined : numerator / denominator }
}

type D = FirstMoverInput['dispatches'][number]

/** 参照时刻：父派工 settled_at；仲裁产生的组级推荐取组内最晚 settled_at（DOC-087）。 */
function referenceTime(d: D, call: { readonly group_id?: string } | undefined, byId: ReadonlyMap<string, D>, all: readonly D[]): number | undefined {
  const parent = d.parent_dispatch_id === undefined ? undefined : byId.get(d.parent_dispatch_id)
  const groupId = d.recommendation?.rule === 'arbitration_merge' ? parent?.source_message_id : call?.group_id
  if (groupId !== undefined) {
    const settled = all.filter(x => x.source_message_id === groupId && x.settled_at !== undefined).map(x => Date.parse(x.settled_at as string))
    if (settled.length > 0) return Math.max(...settled)
  }
  return parent?.settled_at === undefined ? undefined : Date.parse(parent.settled_at)
}
