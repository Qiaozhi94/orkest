/**
 * F016 T026 — 执行的命令核对（spec `FR-009` / `TR-002`；design §5「命令核对」）。
 *
 * 取执行锚点轮的 shell 调用（Core `orkestCapabilityApi.executionCalls`：调用 + 结果正文 + 按 call_id 关联的审批决定），按执行器
 * 取命令原文与退出码（库包 `COMMAND_EVIDENCE_SHAPES`），与冻结的命令清单逐条比对：
 * - 归一（去首尾空白、合并连续空格与制表符；换行不归一）后**完全相等**的调用（多次取最后一次；一次调用只满足一条清单项）：
 *   审批拒绝 → missing（denied）；退出码 0 → passed；非 0 → failed；没有退出码但正文标记确定失败（F041 dsh 原生）→ failed；取不到 → unknown。
 * - 只有「包含它、或按词是它的真前缀（至少两词）」的调用 → modified（`observed` 记实际命令）；都没有 → missing。
 * - 整体：全 passed → pass；有 failed 且无 modified / missing / unknown → fail；有 modified / missing → incomplete；否则 unknown。
 *   执行器不在 `COMMAND_EVIDENCE_EXECUTORS` → unknown；日志暂时读不出不落记录、留给对账重试（F016-CODE-038）；永久读不出（会话不存在 /
 *   上游拒绝解析）落 unknown 记录 → `evidence_incomplete`，实例可继续（F016-CODE-058）。
 * 写入顺序：证据链接（只挂在 `claim_ids` 声明的主张上）→ `command_checks`（按执行幂等，存在即核对已完成）→ Core `recordOutcome`
 * （只对正常结算的派工报；暂时被拒记 warn、由启动对账补调，F016-CODE-016；终局拒绝只记 info，F016-CODE-059）。
 * 结算为 failed 的执行派工照常核对（执行证据区展示），但不报结果：Core 只给已结算的派工记结果（design §4）。
 */
import { COMMAND_EVIDENCE_EXECUTORS } from '@qiaozhi/orkest-contracts'
import type { CapabilityDispatchView, DeclaredEvidenceCall, EvidenceCommand, ExecuteFailureClass } from '@qiaozhi/orkest-contracts'
import { commandEvidenceOf } from '@qiaozhi/orkest-session-log-reader'
import type { CommandEvidence, LoggedToolCall } from '@qiaozhi/orkest-session-log-reader'

import { attachEvidence } from './links.ts'
import type { EvidenceRejection, EvidenceRuntime } from './runtime.ts'
import { isRejection, rejectWith } from './runtime.ts'
import { commandCheckKeyOf } from './schema.ts'
import { sameShellCommand } from './shell-words.ts'
import type { CommandCheckRecord } from './schema.ts'

/** Core 执行锚点轮调用（`ExecutionCalls` 的结构类型）。 */
export interface ExecutionCallsLike {
  readonly executorId: string
  readonly found: boolean
  /** `commandEvidence`：Core 从完整结果正文取的命令证据（`resultText` 已截断，JSON 正文截断后解析不了，F016-CODE-005）。 */
  readonly calls: readonly (LoggedToolCall & { readonly approval?: 'allowed' | 'denied'; readonly commandEvidence?: CommandEvidence })[]
  readonly unreadable?: string
  /** 读不出的类别（F016-CODE-058）：`not_found` / `rejected` 重读也不会变，落 unknown 记录；`transient` 或缺省（旧 Core）留给对账。 */
  readonly unreadableKind?: 'not_found' | 'rejected' | 'transient'
}

export interface CommandCheckCore {
  executionCalls(executionId: string, signal?: AbortSignal): Promise<ExecutionCallsLike | EvidenceRejection>
  recordOutcome(input: { readonly executionId: string; readonly outcome: string; readonly checkRef: string; readonly detail?: readonly OutcomeDetail[] }): Promise<unknown>
}

/** 逐条命令结论（Core `recordOutcome` 的 `detail`，结构同 core-domain `CommandOutcomeDetail`；返工指令据此逐条渲染，F016-CODE-073）。 */
export interface OutcomeDetail {
  readonly command: string
  readonly result: CommandCheckRecord['items'][number]['result']
  readonly exit_code?: number
  readonly denied?: boolean
  readonly observed?: string
}

/** 输出摘录上限（字符）。 */
const EXCERPT = 2000
const CAN_EVIDENCE: ReadonlySet<string> = new Set(COMMAND_EVIDENCE_EXECUTORS)

/** 归一：去首尾空白、合并连续的空格与制表符；换行是命令分隔符，不归一（F016-CODE-015）。 */
const norm = (command: string): string => command.trim().replace(/[ \t]+/gu, ' ')
const excerpt = (text: string | undefined): string | undefined => (text === undefined ? undefined : text.length > EXCERPT ? `${text.slice(0, EXCERPT)}…` : text)

type Item = CommandCheckRecord['items'][number]
export type CommandJudgement = Pick<CommandCheckRecord, 'items' | 'extra_calls' | 'verdict'>

export function judgeCommands(calls: ExecutionCallsLike, plan: readonly EvidenceCommand[]): CommandJudgement {
  if (!calls.found || calls.unreadable !== undefined || !CAN_EVIDENCE.has(calls.executorId)) {
    return { items: plan.map(p => ({ command: p.command, result: 'unknown' as const })), extra_calls: [], verdict: 'unknown' }
  }
  const shell = calls.calls.flatMap(call => {
    // Core 给了就用它（取自完整正文）；没给（不是 shell 调用）时按本地正文判定，结果同为「不是 shell 调用」。
    const ev = call.commandEvidence ?? commandEvidenceOf(calls.executorId, call)
    return ev?.command === undefined ? [] : [{ call, ev, normalized: norm(ev.command), command: ev.command }]
  })
  const exact = new Set<string>()
  /** 已被前面清单项取作命中的调用：一次调用只满足一条清单项（清单有重复项时各要一次调用，F016-CODE-035）。 */
  const claimed = new Set<string>()
  const items: Item[] = plan.map(p => {
    const want = norm(p.command)
    // 归一后原文相等，或按 POSIX 引号规则切出的参数相同（T032）；Codex 拆不出脚本的包装串（legacy）一律不算相等。
    const same = (s: (typeof shell)[number]) => s.ev.legacy !== true && (s.normalized === want || sameShellCommand(s.command, p.command))
    const hit = shell.filter(s => same(s) && !claimed.has(s.call.callId)).at(-1)
    for (const s of shell) if (same(s)) exact.add(s.call.callId)
    if (hit !== undefined) {
      claimed.add(hit.call.callId)
      const base = { command: p.command, call_id: hit.call.callId }
      if (hit.call.approval === 'denied') return { ...base, result: 'missing' as const, denied: true }
      const output = excerpt(hit.ev.output)
      const tail = output === undefined ? {} : { output_excerpt: output }
      // 没有退出码但正文标记确定失败（F041：dsh 原生超时 / 信号 / 停止 / 沙箱拒绝）→ failed、不带退出码；否则取不到 → unknown。
      if (hit.ev.exitCode === undefined) return { ...base, result: hit.ev.failure === undefined ? 'unknown' as const : 'failed' as const, ...tail }
      return { ...base, result: hit.ev.exitCode === 0 ? 'passed' as const : 'failed' as const, exit_code: hit.ev.exitCode, ...tail }
    }
    const near = shell.filter(s => !claimed.has(s.call.callId) && isRewriteOf(s.normalized, want)).at(-1)
    return near === undefined
      ? { command: p.command, result: 'missing' as const }
      : { command: p.command, result: 'modified' as const, call_id: near.call.callId, observed: near.command }
  })
  const extra = shell.filter(s => !exact.has(s.call.callId)).map(s => ({ call_id: s.call.callId, command: s.command, ...(s.ev.exitCode === undefined ? {} : { exit_code: s.ev.exitCode }) }))
  return { items, extra_calls: extra, verdict: verdictOf(items) }
}

/**
 * 调用是不是对清单项的「改写」（modified）：包含整条清单命令（加了参数 / 前后缀），或按词是它的真前缀且至少两个词（删了尾部参数）。
 * 任意短调用（`ls`、`npm`）不算——子串规则会把它们都记成改写，`observed` 误导（F016-CODE-036）。
 */
function isRewriteOf(observed: string, want: string): boolean {
  if (observed.includes(want)) return true
  const o = observed.split(' ')
  const w = want.split(' ')
  return o.length >= 2 && o.length < w.length && o.every((word, i) => word === w[i])
}

function verdictOf(items: readonly Item[]): CommandCheckRecord['verdict'] {
  const has = (r: Item['result']) => items.some(i => i.result === r)
  if (items.length > 0 && items.every(i => i.result === 'passed')) return 'pass'
  if (has('modified') || has('missing') || items.length === 0) return 'incomplete'
  if (has('failed') && !has('unknown')) return 'fail'
  return 'unknown'
}

export interface RunCommandCheckInput {
  readonly taskId: string
  readonly executionId: string
  readonly dispatchId: string
  /** 冻结的命令清单（Core 装配的 `command_plan`）。 */
  readonly plan: readonly EvidenceCommand[]
  /** 执行成员最后一次 `handoff` 的自述：`done` 且无分类 = 称通过；带 `failureClass` = 称失败。 */
  readonly member?: { readonly action?: string; readonly failureClass?: ExecuteFailureClass }
  /** 核对后调 Core `recordOutcome`（缺省 true）；派工 failed 时 false——只核对供展示（F016-CODE-059）。 */
  readonly report?: boolean
}

/** 执行派工结算的触发（`orkest/dispatch-transition`）：读视图里的冻结清单与成员最后一次调用的自述，核对并记结果。 */
export interface SettledExecuteCore extends CommandCheckCore {
  dispatchView(dispatchId: string): Promise<CapabilityDispatchView | undefined | EvidenceRejection>
  declaredEvidenceOf(executionId: string): Promise<readonly DeclaredEvidenceCall[] | EvidenceRejection>
}

export async function checkSettledExecute(rt: EvidenceRuntime, core: SettledExecuteCore, event: { readonly dispatch_id: string; readonly to: string; readonly at?: string }): Promise<void> {
  if (event.to !== 'settled' && event.to !== 'failed') return
  const view = await core.dispatchView(event.dispatch_id)
  if (view === undefined || isRejection(view) || view.mode !== 'execute' || view.taskId === undefined || view.latestExecutionId === undefined) return
  if (view.commandPlan === undefined) { rt.log.warn(`执行派工 ${view.dispatchId} 没有冻结的命令清单（未交付？），不核对`); return }
  const calls = await core.declaredEvidenceOf(view.latestExecutionId)
  const ordered = isRejection(calls) ? [] : [...calls].sort((a, b) => a.call_seq - b.call_seq)
  const failure = ordered.map(c => c.evidence.failure_class).filter(f => f !== undefined).at(-1)
  const action = ordered.at(-1)?.action
  const r = await runCommandCheck(rt, core, {
    taskId: view.taskId, executionId: view.latestExecutionId, dispatchId: view.dispatchId, plan: view.commandPlan,
    member: { ...(action === undefined ? {} : { action }), ...(failure === undefined ? {} : { failureClass: failure.class }) },
    report: view.state === 'settled',
  })
  if (isRejection(r)) rt.log.warn(`命令核对（${view.latestExecutionId}）未完成（${r.code}）：${r.message}`)
}

/** 记到执行节点上的具名结果（Core `recordOutcome`）。 */
export function outcomeOfCheck(rec: Pick<CommandCheckRecord, 'verdict' | 'member_class'>): string {
  if (rec.verdict === 'pass') return 'pass'
  if (rec.verdict === 'fail') return rec.member_class ?? 'env_error'
  return 'evidence_incomplete'
}

export async function runCommandCheck(rt: EvidenceRuntime, core: CommandCheckCore, input: RunCommandCheckInput): Promise<CommandCheckRecord | EvidenceRejection> {
  const done = rt.store.get('command_checks', commandCheckKeyOf(input.executionId))
  if (done !== undefined) return done
  const calls = await core.executionCalls(input.executionId)
  if (isRejection(calls)) return calls
  if (calls.unreadable !== undefined) {
    // 日志暂时读不出（锁住、宿主关停中等）不是结论：不落 command_checks、不记结果，留给启动对账重试（F016-CODE-038）。
    if (calls.unreadableKind !== 'not_found' && calls.unreadableKind !== 'rejected') {
      return rejectWith('log_unreadable', `执行 ${input.executionId} 的会话日志暂时读不出，稍后由对账重试：${calls.unreadable}`)
    }
    // 永久读不出（会话不存在 / 上游拒绝解析）：重读也不会变，落 unknown 记录 → evidence_incomplete，实例不停在执行节点（F016-CODE-058）。
    rt.log.warn(`执行 ${input.executionId} 的会话日志读不出（${calls.unreadableKind}），命令核对记为未知：${calls.unreadable}`)
  }
  const judged = judgeCommands(calls, input.plan)
  const claimed = input.member?.failureClass !== undefined ? 'fail' : input.member?.action === 'done' ? 'pass' : undefined
  const record: CommandCheckRecord = {
    execution_id: input.executionId, dispatch_id: input.dispatchId, executor_id: calls.executorId,
    plan: input.plan.map(p => ({ command: p.command, ...(p.purpose === undefined ? {} : { purpose: p.purpose }), ...(p.claim_ids === undefined ? {} : { claim_ids: [...p.claim_ids] }) })),
    ...judged, divergent: claimed !== undefined && (claimed === 'pass') !== (judged.verdict === 'pass'), checked_at: rt.now(),
    ...(input.member?.failureClass === undefined ? {} : { member_class: input.member.failureClass }), ...(claimed === undefined ? {} : { member_claimed: claimed }),
  }
  const ref = `check:${input.executionId}`
  for (const claimId of new Set(input.plan.flatMap(p => p.claim_ids ?? []))) {
    const claim = rt.store.get('claims', claimId)
    if (claim === undefined || claim.task_id !== input.taskId) { rt.log.warn(`命令清单声明的主张 ${claimId} 不属于本任务，不挂执行证据`); continue }
    await attachEvidence(rt, { claimId, stance: judged.verdict === 'fail' ? 'refutes' : 'supports', ref, origin: 'execute_check', fromDispatchId: input.dispatchId, selfReport: false, key: [input.executionId] })
  }
  const written = await rt.queue.run(async () => {
    const raced = rt.store.get('command_checks', commandCheckKeyOf(input.executionId))
    if (raced !== undefined) return { record: raced, fresh: false }
    await rt.store.put('command_checks', record)
    return { record, fresh: true }
  })
  if (written.fresh && input.report !== false) await reportOutcome(rt, core, written.record)
  return written.record
}

/** Core `recordOutcome` 的终局拒绝：派工未正常结算 / 执行已被取代 / 已不是当前节点、或结果不在出边上——重报也不会被收下。 */
const FINAL_REJECTIONS: ReadonlySet<string> = new Set(['precondition_changed', 'invalid_input'])

/**
 * 按核对记录调 Core `recordOutcome`（Core 幂等：已有结果不改写）。暂时被拒（关停中 `not_ready` 等）记 warn——记录已在，启动对账见
 * 「有记录而已结算的派工无 `node_outcome`」会按记录补调（F016-CODE-016）；终局拒绝只记 info，不再提「留待对账」（F016-CODE-059）。
 */
export async function reportOutcome(rt: EvidenceRuntime, core: Pick<CommandCheckCore, 'recordOutcome'>, record: CommandCheckRecord): Promise<void> {
  const detail: OutcomeDetail[] = record.items.map(i => ({
    command: i.command, result: i.result, ...(i.exit_code === undefined ? {} : { exit_code: i.exit_code }),
    ...(i.denied === undefined ? {} : { denied: i.denied }), ...(i.observed === undefined ? {} : { observed: i.observed }),
  }))
  const r = await core.recordOutcome({ executionId: record.execution_id, outcome: outcomeOfCheck(record), checkRef: `check:${record.execution_id}`, detail })
  if (!isRejection(r)) return
  if (FINAL_REJECTIONS.has(r.code)) rt.log.info(`执行 ${record.execution_id} 的核对结果不记到派工上（${r.code}）：${r.message}`)
  else rt.log.warn(`执行 ${record.execution_id} 的核对结果未能记到派工上（${r.code}）：${r.message}；留待启动对账补记`)
}
