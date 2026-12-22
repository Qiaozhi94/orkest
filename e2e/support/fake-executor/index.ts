/**
 * E2E 替身执行器插件：向 `orkestExecutors` 注册几个**不拉进程**的适配器，行为由提示词里的标记决定，
 * 让浏览器 E2E 走真实的 dsh + executor-shared + Core 全链路，而不花 CLI 额度。
 *
 * 提示词标记（可组合，按下面顺序判定）：
 * - `[fail]`：直接以 `error` 结束本轮。
 * - `[approval]`：先发一条审批请求（`rm -rf build/`），允许 → 回答「已执行」，拒绝 → 回答「已取消」。
 * - BUG-20261007002：`[approval-auto]`：一条带调用摘要的审批请求（自动档下 Core 自动应答）。
 * - F020：`[approval-twice-paced]`：同 `[approval-twice]`，两次审批之间隔 1.5 秒（通知插件区分两次出现）。
 * - F018：`[approval-pair]`：一步里同时发两条审批请求（`rm -rf build/`、`rm -rf dist/`），按 requestId 分别应答，两条都答完才结束本轮。
 * - `[hold]`：挂起直到停止（→ `status: stopped`）或被引导（回显引导内容后结束）。
 * - F011：`[hold-stuck]`：同 `[hold]`，但停止请求被拒（`not_deliverable`「会话正忙：停止被拒」）——先停再关的「停不下来」。
 * - `[long]`：输出一段多节长回答。
 * - `[md]`：输出一段含列表、强调、代码块与表格的 Markdown 回答（BUG-20260929001）。
 * - `[md-wide]`：输出一张列多、单元格长的宽表格（BUG-20261004001）。
 * - F009：`[handoff:<执行器 id>:<模式>]` 在本轮结束前经宿主工具调用 `handoff`（`next_member`，目标为该执行器的第一个模型）；
 *   `[handoff-done]` 调用 `handoff`（`done`）；`[pause:<执行器 id>]` 调用 `handoff`（`pause_until_quota`）。宿主工具未登记时忽略标记。
 * - F033：`[slow]` 默认路径先等 3 秒再交 handoff / 结束（「推荐落下时输入框里已有字」这类时序用例）。
 * - F015：`[output:<相对路径>]`（可多个）默认路径先在工作区写该文件（内容带写入时刻，每轮不同），再把它们作为 `handoff.outputs`
 *   声明（标题取文件名）；没有别的 handoff 标记时以 `done` 交 handoff。宿主工具未登记时只写文件、不声明。
 * - F016：`[claim-pass:<主张 id>@<rev>]`（可多个）作为 `handoff.evidence.claim_results` 报「通过」；`[finding:<正文>]`（可多个，正文不含 `]`）
 *   作为 `handoff.evidence.findings`（major、未定位）；没有别的 handoff 标记时以 `done` 交 handoff。宿主工具未登记时忽略。
 * - F014：`[rate-limited:<epoch 毫秒>:<account|combo>]` 以 `rate_limited` 结束并带结构化重置时刻与范围（`[rate-limited]` 不带时刻，只有 CLI 原文）；
 *   `[context:<已用>/<窗口>]` 让默认路径的 `turn_completed` 带上下文占用；`[echo-session]` 让默认路径回答「会话=<CLI 会话 id>」。
 *   摘要派工（提示词含固定指令「请写一份交接摘要」）回答 `交接摘要：SUMMARY-<CLI 会话 id>`；控制文件 `summaryMode` 可让它 `fail` / `hold`。
 * - 默认：一次工具调用 + 一句回显，然后结束。
 *
 * 适配器的在线状态与额度可在运行中改：环境变量 `ORKEST_E2E_CONTROL` 指向一个 JSON 文件
 * （`{ "offline": { "<id>": "<原因>" }, "resumeFails": { "<id>": "<原因>" }, "catalogUnknown": { "<id>": "<原因>" } }`），每次探测 / 拉起都重读。
 * `resumeFails`：按 `resumeSessionId` 续接（接管）时抛错——重启后造「状态未知」的确定方式。
 * F033：`catalogUnknown` 让该执行器在线但读不到模型目录（报 `catalog.state = unknown` + 原因、不报模型清单）。
 * BUG-20261020002：`bulkModels: { "<id>": N }` 在该执行器目录后追加 N 个 `bulk-model-<nn>`（各带 low / high 深度，
 * 菜单因此有子菜单、不滚动），复现「模型多到落出视口」。
 *
 * F014 的控制项见 `F014Control`（全部可选，不写时行为与之前相同）。每次拉起 / 回收都往 `<控制文件>.events` 追加一行 JSON（e2e 据此断言
 * 「同一 CLI 会话」「不起两个进程」「回收开始的时机」）。
 *
 * 只用可擦除的 TS 语法、只做类型导入：dsh 直接从源码装载本包（额度读取器 F014 按需动态导入）。
 */
import { runtimeSamples } from './runtime-samples.ts'
import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

import { designAdapters } from '../room-design/adapters.ts'
import type { AdapterProbe, AdapterRuntimeInfo, ApprovalResponse, CapabilityId, ExecutorEvent, ExecutorEventDraft, HostToolSpec, HostToolVerdict } from '@qiaozhi/orkest-contracts'

type HostToolCaller = (call: { toolName: string; args: unknown; via: 'callback' | 'observed' }) => Promise<HostToolVerdict>

export const name = '@qiaozhi/orkest-e2e-fake-executor'
export const inject = ['orkestExecutors'] as const

const ALL_CAPS: readonly CapabilityId[] = ['resume', 'stream_events', 'approvals', 'approvals_active', 'per_turn_model', 'per_turn_effort', 'structured_output', 'queue_followup', 'steer_followup', 'stop', 'rate_limits']

interface FakeSpec {
  readonly id: string
  readonly models: readonly string[]
  /** BUG-20260929003：每模型可选深度（只给 e2e-limited，其余保持单一默认深度，不打乱既有用例的前缀选择）。 */
  readonly modelEfforts?: AdapterRuntimeInfo['modelEfforts']
  /** F040：深度目录可按需重读——重读成功后多出 `refreshedEffort` 这一档（e2e 看档位刷新）。 */
  readonly refreshedEffort?: string
  readonly caps: Partial<Record<CapabilityId, boolean>>
  readonly reasons: Partial<Record<CapabilityId, string>>
  readonly rateLimits?: AdapterRuntimeInfo['rateLimits']
  readonly rateLimitsNote?: string
}

const HOUR = 3_600_000
// 与视觉夹具的记录时钟共用时间原点，运行计时仍用 Date.now()。
const at = (hours: number): number => new Date().getTime() + hours * HOUR

/** 三种形态：能力齐全 / 引导停止审批都不支持 / 额度打满。 */
export const FAKE_SPECS: readonly FakeSpec[] = [
  {
    id: 'e2e-full', models: ['full-model'],
    caps: { resume: true, stream_events: true, approvals: true, approvals_active: true, steer_followup: true, stop: true, rate_limits: true },
    reasons: { queue_followup: '协议面没有入队方法，只能在当前轮内引导', structured_output: '替身不输出结构化结果' },
    rateLimits: [{ label: '5h', usedPercent: 22, resetsAt: at(3) }, { label: '7d', usedPercent: 23, resetsAt: at(50) }],
  },
  {
    id: 'e2e-limited', models: ['limited-model'], modelEfforts: { 'limited-model': { efforts: ['low', 'high'], defaultEffort: 'low' } }, refreshedEffort: 'max',
    caps: { resume: true, stream_events: true },
    reasons: {
      approvals: '替身协议没有审批帧', approvals_active: '协议不支持审批', steer_followup: '运行中追加的输入被静默丢弃',
      stop: '停止请求被接受，但轮次只能跑到自然结束', queue_followup: '轮次结束后也不会接着处理', rate_limits: 'CLI 没有只读的额度接口',
    },
    rateLimitsNote: '替身未提供只读额度接口',
  },
  {
    id: 'e2e-maxed', models: ['maxed-model'],
    caps: { resume: true, stream_events: true, approvals: true, approvals_active: false, steer_followup: true, stop: true, rate_limits: true },
    reasons: { approvals_active: '审批策略为 on-request：本机是否真的会弹出判定不出来，按不启用处理', queue_followup: '协议面没有入队方法' },
    rateLimits: [{ label: '5h', usedPercent: 100, resetsAt: at(1) }, { label: '7d', usedPercent: 38, resetsAt: at(40) }],
  },
]

type ControlKey = 'offline' | 'resumeFails' | 'catalogUnknown' | 'effortsRefreshFails'

function controlReasonOf(key: ControlKey, id: string): string | undefined {
  const path = process.env.ORKEST_E2E_CONTROL
  if (path === undefined) return undefined
  try {
    const control = JSON.parse(readFileSync(path, 'utf8')) as Partial<Record<ControlKey, Record<string, string>>>
    return control[key]?.[id]
  } catch { return undefined }
}

/** BUG-20261020002：控制文件要求追加的模型数（没有 / 读不出 → 0）。 */
function bulkModelsOf(id: string): number {
  const path = process.env.ORKEST_E2E_CONTROL
  if (path === undefined) return 0
  try {
    const n = (JSON.parse(readFileSync(path, 'utf8')) as { bulkModels?: Record<string, number> }).bulkModels?.[id]
    return typeof n === 'number' && n > 0 ? Math.floor(n) : 0
  } catch { return 0 }
}

/** F040 T032：控制文件 `textBlock: ["<id>"]` 让该执行器报文本交接通道（运行时信息 `hostToolChannel`）。 */
function textBlockOf(id: string): boolean {
  const path = process.env.ORKEST_E2E_CONTROL
  if (path === undefined) return false
  try { return ((JSON.parse(readFileSync(path, 'utf8')) as { textBlock?: unknown }).textBlock as readonly string[] | undefined)?.includes(id) === true } catch { return false }
}

function offlineReasonOf(id: string): string | undefined {
  return controlReasonOf('offline', id)
}

/** F014：控制文件里给运行时工作面旅程用的键（都可选、运行中可改，除 `sealed` 只在装载时读）。 */
interface F014Control {
  /** 视觉样本通过独立控制文件发出有实际业务含义的审批请求。 */
  readonly approvalCommands?: readonly string[]
  /** 让执行标记与用户正文分开。交付仍走写盘、快照和 handoff。 */
  readonly scriptedTurn?: { readonly markers: string; readonly answer: string; readonly files?: Readonly<Record<string, string>> }
  /** 探测前等多久（「检查中」看得见）。 */
  readonly probeDelayMs?: Readonly<Record<string, number>>
  /** 探测抛这个错（探测没结论；从没在线过时是「状态未知」）。 */
  readonly probeThrows?: Readonly<Record<string, string>>
  /** 覆盖探测报告的能力位（造「声明与探测不一致」、`resume = false`）。 */
  readonly probeCaps?: Readonly<Record<string, Partial<Record<CapabilityId, boolean>>>>
  /** 探测不报这些位（`approvals_active` → `?`；其它 → 退回声明值）。 */
  readonly probeOmit?: Readonly<Record<string, readonly CapabilityId[]>>
  /** 覆盖额度窗口（`[]` = 按量计费 ∞；缺省用 FAKE_SPECS 的）。 */
  readonly rateLimits?: Readonly<Record<string, NonNullable<AdapterRuntimeInfo['rateLimits']>>>
  /** 用真实的 Claude 额度读取器读（凭据目录 + 替身 HTTP 端点），探测与运行时信息都按它（spec FR-007 的失败分类走真实实现）。 */
  readonly quotaReader?: Readonly<Record<string, { readonly credentialsDir: string; readonly url: string }>>
  /** 这些执行器实现封闭执行入口（装载时读）；否则协调调用到替身立即失败（既有用例的前提）。 */
  readonly sealed?: readonly string[]
  /** 封闭执行调用一次 `recommend` 的入参；缺省不调用（`no_tool_call`）。 */
  readonly sealedRecommend?: unknown
  /** 回收动词结束进程前等多久（回收与派工竞态的窗口）。 */
  readonly recycleDelayMs?: Readonly<Record<string, number>>
  /** 回收动词抛错（进程拒绝退出）。 */
  readonly recycleRefuses?: Readonly<Record<string, string>>
  /** 这些执行器的成员真的拉一个带成员标记的进程（`sleep`），内存读数与「进程已退出」有据可查。 */
  readonly realProcess?: readonly string[]
  /** 摘要派工的行为：`fail` 失败、`hold` 挂起（可停止）；缺省写出摘要。 */
  readonly summaryMode?: 'fail' | 'hold'
}

function f014Control(): F014Control {
  const path = process.env.ORKEST_E2E_CONTROL
  if (path === undefined) return {}
  try { return JSON.parse(readFileSync(path, 'utf8')) as F014Control } catch { return {} }
}

/** 往 `<控制文件>.events` 追加一行（没有控制文件 = 单测，不记）。 */
function fakeEvent(entry: Record<string, unknown>): void {
  const path = process.env.ORKEST_E2E_CONTROL
  if (path === undefined) return
  appendFileSync(`${path}.events`, `${JSON.stringify({ at: Date.now(), ...entry })}\n`)
}

/** 同一 CLI 会话此刻活着的「进程」数（不起两个进程的证据）。 */
const liveProcesses = new Map<string, number>()
const realChildren = new Set<ChildProcess>()
process.once('exit', () => { for (const child of realChildren) child.kill('SIGKILL') })

type QuotaModule = typeof import('../../../packages/executor-claude-code/src/quota.ts')
interface QuotaHandle {
  read(options?: { readonly force?: boolean }): ReturnType<ReturnType<QuotaModule['createClaudeQuotaReader']>['read']>
  readonly extras: QuotaModule['quotaExtras']
}
const quotaReaders = new Map<string, Promise<QuotaHandle>>()

/** 按控制文件给的凭据目录与替身端点取读取器（配置变了换一个，缓存随之清空）；没配置为 `undefined`。 */
function quotaReaderOf(id: string): Promise<QuotaHandle> | undefined {
  const config = f014Control().quotaReader?.[id]
  if (config === undefined) return undefined
  const key = `${id}\n${config.credentialsDir}\n${config.url}`
  let reader = quotaReaders.get(key)
  if (reader === undefined) {
    reader = import('../../../packages/executor-claude-code/src/quota.ts').then(quota => {
      const source = quota.createClaudeQuotaReader({ credentialsDir: config.credentialsDir, fetch: (_url, init) => fetch(config.url, init) })
      return { read: options => source.read(options), extras: quota.quotaExtras }
    })
    quotaReaders.set(key, reader)
  }
  return reader
}

/** 最小事件通道：推事件、等下一个、结束。 */
class Channel implements AsyncIterable<ExecutorEvent> {
  private readonly queue: ExecutorEvent[] = []
  private wake: (() => void) | undefined
  private closed = false
  private seq = 0
  private readonly startedAt = Date.now()
  push(draft: ExecutorEventDraft): void {
    const now = Date.now()
    this.seq += 1
    // 事件绝对时间与宿主写入的执行时间来自同一夹具时钟，运行耗时仍用经过时间。
    this.queue.push({ ...draft, at: new Date().getTime(), elapsedMs: now - this.startedAt, seq: this.seq } as ExecutorEvent)
    this.wake?.()
  }
  close(): void { this.closed = true; this.wake?.() }
  async *[Symbol.asyncIterator](): AsyncIterator<ExecutorEvent> {
    for (;;) {
      const next = this.queue.shift()
      if (next !== undefined) { yield next; continue }
      if (this.closed) return
      await new Promise<void>(resolve => { this.wake = resolve })
      this.wake = undefined
    }
  }
}

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

/** 与 contracts 的 `TOOLS_OBSERVED_SOURCE_TYPE` 同值（本包只做类型导入）。 */
const TOOLS_OBSERVED_SOURCE = 'orkest/tools-observed'

/** F015：提示词里的 `[output:<相对路径>]`（路径只取 `[\w./-]`，不含 `..` 段）。 */
function outputPathsOf(prompt: string): string[] {
  return [...prompt.matchAll(/\[output:([\w./-]+)\]/gu)].map(m => m[1] as string).filter(p => !p.split('/').includes('..'))
}

const LONG_ANSWER = [
  '## 做法', '把引用解析改成按内容哈希派生：同一份内容在任何机器上得到同一个 locator，历史引用不会因为重排而漂移。'.repeat(6),
  '## 三个边界', '① 空内容也有确定的哈希；② 超大文件分块哈希再合并；③ 编码不同的同一文本按字节算，不做归一化。'.repeat(6),
  '## 没做的', '没有迁移旧 locator：旧引用仍按旧规则解析，新写入才用新规则。这一条需要单独的迁移任务。'.repeat(6),
  '全文结束标记：LONG-ANSWER-END',
].join('\n\n')

const MD_WIDE_ANSWER = [
  '宽表格：',
  '| 项目 | 需求 | 阶段 | 下一步 | 备注 | 依据 |', '|---|---|---|---|---|---|',
  '| AlphaMill | F013 批量评测编排与漏斗报告 | 需求设计 · 未启动 | 创建 spec / design / tasks 三件套并发起文档检视 | 当前第一优先级，必须先于研究控制台 | `reports/generation/alphagen-20260927T140500683819Z-67053132/run.json` |',
  '| AlphaMill | F005 研究控制台 | 未启动 | 等 F013 落地后立项 | 夜槽 ≥50 候选自动评测与漏斗报告 | `src/alphamill/factor_factory/generators/binding_checks.py:127-137` |',
  '',
  'MD-WIDE-END',
].join('\n')

const MD_ANSWER = [
  '## 结论', '改动分三步：', '1. 先写 **回归测试**', '2. 再改 `AnswerText`', '3. 最后跑门禁', '',
  '```ts', "const answer = 'markdown'", '```', '',
  '| 项 | 结果 |', '|---|---|', '| 列表 | 通过 |', '',
  'MD-ANSWER-END',
].join('\n')

class FakeSession {
  readonly events = new Channel()
  private pendingApproval: ((decision: 'allow' | 'deny') => void) | undefined
  /** `[approval-pair]`：同时在等的多条审批（按 requestId 应答）。 */
  private readonly pendingById = new Map<string, (decision: 'allow' | 'deny') => void>()
  private startingTurn: Promise<void> | undefined
  private held: ((outcome: { kind: 'stop' } | { kind: 'steer'; text: string }) => void) | undefined
  /** F011：`[hold-stuck]` 的轮次——停止请求被拒。 */
  private stuck = false
  private approvalSeq = 0

  readonly executorId: string
  readonly sessionRef: { executorId: string; sessionId: string }
  readonly hostToolsDeclared?: readonly string[]
  private readonly callHostTool: HostToolCaller | undefined

  /** F015：CLI 的工作目录（`[output:…]` 写在这里）。 */
  private readonly workspace: string | undefined

  /** F014：`realProcess` 的成员进程。 */
  private readonly child: ChildProcess | undefined
  /** F014：进程已结束（回收 / 释放），幂等。 */
  private ended = false

  constructor(executorId: string, sessionRef: { executorId: string; sessionId: string }, host?: { tools: readonly HostToolSpec[]; call: HostToolCaller }, workspace?: string, child?: ChildProcess) {
    this.executorId = executorId
    this.sessionRef = sessionRef
    this.workspace = workspace
    this.child = child
    if (host !== undefined) { this.hostToolsDeclared = host.tools.map(t => t.name); this.callHostTool = host.call }
  }

  /** F009：按提示词里的 handoff 标记调用宿主工具（结果文本回写进回答，便于 e2e 断言被拒原因）。 */
  private async handoff(prompt: string): Promise<string | undefined> {
    if (this.callHostTool === undefined) return undefined
    const refOf = (executorId: string): string | undefined => {
      const spec = FAKE_SPECS.find(s => s.id === executorId)
      return spec === undefined ? undefined : `${spec.id}//${spec.models[0] ?? ''}/`
    }
    const next = /\[handoff:([\w-]+):(discuss|plan|implement|verify|rework|research)\]/u.exec(prompt)
    const pause = /\[pause:([\w-]+)\]/u.exec(prompt)
    let args: Record<string, unknown> | undefined
    // F033 T041：非 done 的建议 instruction 必填（BUG-20261017003 起：给下一位成员的一两句话）。
    if (next !== null) args = { action: 'next_member', combo_ref: refOf(next[1] as string), mode: next[2], instruction: `请接着做：${next[2]}`, reason: `交给 ${next[1]} 做${next[2]}` }
    else if (pause !== null) args = { action: 'pause_until_quota', combo_ref: refOf(pause[1] as string), mode: 'implement', instruction: '额度恢复后接着实现', reason: '额度用完了，等恢复' }
    else if (prompt.includes('[handoff-done]')) args = { action: 'done', reason: '这件事已经做完' }
    const outputs = outputPathsOf(prompt).map(path => ({ path, title: basename(path) }))
    if (outputs.length > 0) args = { ...(args ?? { action: 'done', reason: '交付件已写好' }), outputs }
    // 去重：交付的提示词里正文可能出现不止一次（指令 + 装配的上下文），同一标记只报一次。
    const unique = (re: RegExp): RegExpMatchArray[] => {
      const seen = new Map<string, RegExpMatchArray>()
      for (const m of prompt.matchAll(re)) if (!seen.has(m[0])) seen.set(m[0], m)
      return [...seen.values()]
    }
    const claimResults = unique(/\[claim-pass:([\w-]+)@(\d+)\]/gu).map(m => ({ claim_id: m[1] as string, rev: Number(m[2]), result: 'pass', argument: '替身检视：按主张逐条核过' }))
    const findings = unique(/\[finding:([^\]]+)\]/gu).map(m => ({ severity: 'major', body: m[1] as string }))
    if (claimResults.length > 0 || findings.length > 0) {
      args = { ...(args ?? { action: 'done', reason: '检视完成' }), evidence: { ...(claimResults.length > 0 ? { claim_results: claimResults } : {}), ...(findings.length > 0 ? { findings } : {}) } }
    }
    if (args === undefined) return undefined
    const verdict = await this.callHostTool({ toolName: 'handoff', args, via: 'callback' })
    return verdict.text
  }

  /** F015：`[output:<路径>]` 标记的文件写进工作区（内容带写入时刻，每轮不同）。 */
  private writeOutputs(prompt: string, contents?: Readonly<Record<string, string>>): void {
    if (this.workspace === undefined) return
    for (const path of outputPathsOf(prompt)) {
      const file = join(this.workspace, path)
      mkdirSync(dirname(file), { recursive: true })
      const content = contents && Object.hasOwn(contents, path) ? contents[path] : undefined
      writeFileSync(file, content ?? `# ${basename(path)}\n\n替身成员写的交付件（${new Date().toISOString()}）\n`)
    }
  }

  run(prompt: string): void { void this.turn(prompt) }

  private async turn(promptIn: string): Promise<void> {
    const startup = sleep(150)
    this.startingTurn = startup
    this.events.push({ kind: 'status', state: 'running', sessionId: this.sessionRef.sessionId })
    await startup
    if (this.startingTurn === startup) this.startingTurn = undefined
    // F014：摘要派工的提示词是 Core 的固定模板，带不了标记：行为由控制文件定。
    // 设计预览输入永远是普通文本，不能触发测试专用的文件、工具和故障标记。
    if (process.env.ORKEST_ROOM_DESIGN === '1') promptIn = ''
    const summaryPrompt = promptIn.includes('请写一份交接摘要')
    const summaryMode = summaryPrompt ? f014Control().summaryMode : undefined
    const prompt = summaryMode === undefined ? promptIn : `[${summaryMode}] ${promptIn}`
    if (summaryPrompt && summaryMode === undefined) {
      this.events.push({ kind: 'text', delta: `交接摘要：SUMMARY-${this.sessionRef.sessionId}` })
      this.events.push({ kind: 'turn_completed' })
      return
    }
    // F014：撞限额带结构化重置时刻（真实适配器从 rate_limit_event / 结果原文解析出来后发同一形状）。
    const limit = /\[rate-limited:(\d+):(account|combo)\]/u.exec(prompt)
    if (limit !== null) {
      const text = "You've hit your session limit"
      this.events.push({ kind: 'text', delta: text })
      this.events.push({ kind: 'error', code: 'rate_limited', message: text, resetsAt: Number(limit[1]), limitScope: limit[2] as 'account' | 'combo' })
      return
    }
    // BUG-20260929011：答完这一轮后成员进程退出（空闲回收 / 被结束）：先 turn_completed，再 status:exited，事件流结束。
    if (prompt.includes('[exit-after]')) {
      this.events.push({ kind: 'text', delta: '答完了，进程随后退出' })
      this.events.push({ kind: 'turn_completed' })
      this.events.push({ kind: 'status', state: 'exited' })
      this.events.close()
      return
    }
    if (prompt.includes('[fail]')) { this.events.push({ kind: 'error', code: 'protocol', message: '替身按要求失败' }); return }
    // BUG-20261004008：模拟 Claude 被额度挡下——CLI 先发合成文本（含重置时刻），轮次以 rate_limited 结束。
    if (prompt.includes('[rate-limited]')) {
      const text = "You've hit your session limit · resets 10:20pm (Asia/Shanghai)"
      this.events.push({ kind: 'text', delta: text })
      this.events.push({ kind: 'error', code: 'rate_limited', message: text })
      return
    }
    // BUG-20260929010：同一轮串行两次审批，事件顺序照真实执行器（请求 → awaiting_approval → 应答后 running → 工具 → 下一条请求）。
    // F020 T101：`[approval-twice-paced]` 同上，但两次审批之间隔 1.5 秒（照真实执行器：工具执行 + 模型生成下一步要时间）——
    // 不隔开时「运行中」只有几毫秒，短于 Core 的 50ms 合并节拍，通知插件看不到第一次审批结束，两次审批会被当成同一次出现。
    const paced = prompt.includes('[approval-twice-paced]')
    if (prompt.includes('[approval-twice]') || paced) {
      for (const command of ['git status', 'git push']) {
        this.approvalSeq += 1
        const requestId = `fake-${this.approvalSeq}`
        await new Promise<'allow' | 'deny'>(resolve => {
          this.pendingApproval = resolve
          this.events.push({ kind: 'approval_request', requestId, approvalKind: 'command_execution', detail: { command, cwd: '/repo' } })
          this.events.push({ kind: 'status', state: 'awaiting_approval' })
        })
        this.pendingApproval = undefined
        this.events.push({ kind: 'status', state: 'running' })
        this.events.push({ kind: 'tool_use', callId: `bash-${this.approvalSeq}`, name: 'Bash', input: { command } })
        if (paced) await sleep(1500)
      }
      this.events.push({ kind: 'text', delta: '两条命令都已执行' })
      this.events.push({ kind: 'turn_completed' })
      return
    }
    const approvalCommands = f014Control().approvalCommands
    if (approvalCommands?.length || prompt.includes('[approval-pair]')) {
      const commands = approvalCommands ?? ['rm -rf build/', 'rm -rf dist/']
      const decisions = await Promise.all(commands.map(command => {
        this.approvalSeq += 1
        const requestId = `fake-${this.approvalSeq}`
        return new Promise<string>(resolve => {
          this.pendingById.set(requestId, decision => {
            this.pendingById.delete(requestId)
            // 照真实执行器（F018-CODE-004）：答掉一条、另一条还在等时不报 running，已答那条的工具照常出事件
            if (decision === 'allow') {
              this.events.push({ kind: 'tool_use', callId: requestId, name: 'shell', input: { command } })
              this.events.push({ kind: 'tool_result', callId: requestId, output: 'ok' })
            }
            resolve(`${command} → ${decision}`)
          })
          this.events.push({ kind: 'status', state: 'awaiting_approval' })
          // 显式给定的命令同时提供审批摘要，普通 approval-pair 保留缺摘要的覆盖。
          this.events.push({
            kind: 'approval_request', requestId, approvalKind: 'command_execution', detail: { command, cwd: '/repo' },
            ...(approvalCommands === undefined ? {} : { subject: { tool: 'Bash', command, cwd: '/repo', cwd_source: 'reported' as const } }),
          })
        })
      }))
      this.events.push({ kind: 'status', state: 'running' })
      this.events.push({ kind: 'text', delta: `两条审批都已应答：${decisions.join('；')}` })
      this.events.push({ kind: 'turn_completed' })
      return
    }
    if (prompt.includes('[approval-auto]')) {
      // BUG-20261007002：带归一化调用摘要的审批请求——自动档下由 Core 自动应答，界面只记一行「放行 · 依据」
      this.approvalSeq += 1
      const requestId = `fake-${this.approvalSeq}`
      const command = 'install -m 644 README.md copy.md'
      const decision = await new Promise<'allow' | 'deny'>(resolve => {
        this.pendingApproval = resolve
        this.events.push({ kind: 'status', state: 'awaiting_approval' })
        this.events.push({ kind: 'approval_request', requestId, approvalKind: 'command_execution', detail: { command, cwd: '/repo' }, subject: { tool: 'Bash', command, cwd: '/repo', cwd_source: 'reported' } })
      })
      this.pendingApproval = undefined
      this.events.push({ kind: 'status', state: 'running' })
      this.events.push({ kind: 'text', delta: decision === 'allow' ? `已执行：${command}` : '已取消：审批被拒绝' })
      this.events.push({ kind: 'turn_completed' })
      return
    }
    // BUG-20261017002 补：照 Claude 的真实顺序——先发工具调用、再请求审批；批准后才有结果。
    if (prompt.includes('[tool-then-approval]')) {
      this.approvalSeq += 1
      const requestId = `fake-${this.approvalSeq}`
      this.events.push({ kind: 'tool_use', callId: 'tta-1', name: 'Bash', input: { command: 'bash scripts/slow-test.sh' } })
      await new Promise<'allow' | 'deny'>(resolve => {
        this.pendingApproval = resolve
        this.events.push({ kind: 'approval_request', requestId, approvalKind: 'command_execution', detail: { command: 'bash scripts/slow-test.sh', cwd: '/repo' } })
        this.events.push({ kind: 'status', state: 'awaiting_approval' })
      })
      this.pendingApproval = undefined
      this.events.push({ kind: 'status', state: 'running' })
      await sleep(2500)
      this.events.push({ kind: 'tool_result', callId: 'tta-1', output: 'ok' })
      this.events.push({ kind: 'text', delta: '测试跑完了' })
      this.events.push({ kind: 'turn_completed' })
      return
    }
    if (prompt.includes('[approval]')) {
      this.approvalSeq += 1
      const requestId = `fake-${this.approvalSeq}`
      const decision = await new Promise<'allow' | 'deny'>(resolve => {
        this.pendingApproval = resolve
        this.events.push({ kind: 'approval_request', requestId, approvalKind: 'command_execution', detail: { command: 'rm -rf build/', cwd: '/repo' } })
      })
      this.pendingApproval = undefined
      this.events.push({ kind: 'status', state: 'running' })
      this.events.push({ kind: 'text', delta: decision === 'allow' ? '已执行：rm -rf build/' : '已取消：审批被拒绝，命令没有执行' })
      this.events.push({ kind: 'turn_completed' })
      return
    }
    if (!prompt.includes('[no-hold]') && (prompt.includes('[hold]') || prompt.includes('[hold-stuck]') || /\[hold:\d+\]/u.test(prompt))) {
      this.stuck = prompt.includes('[hold-stuck]')
      const holdCount = Number(/\[hold:(\d+)\]/u.exec(prompt)?.[1] ?? '1')
      this.events.push({ kind: 'text', delta: '处理中……' })
      for (let i = 0; i < holdCount; i++) {
        const outcome = await new Promise<{ kind: 'stop' } | { kind: 'steer'; text: string }>(resolve => { this.held = resolve })
        this.held = undefined
        if (outcome.kind === 'stop') { this.events.push({ kind: 'status', state: 'stopped' }); return }
        this.events.push({ kind: 'text', delta: `\n收到引导：${outcome.text}` })
      }
      this.events.push({ kind: 'turn_completed' })
      return
    }
    if (prompt.includes('[md-wide]')) {
      this.events.push({ kind: 'text', delta: MD_WIDE_ANSWER })
      this.events.push({ kind: 'turn_completed' })
      return
    }
    if (prompt.includes('[md]')) {
      this.events.push({ kind: 'text', delta: MD_ANSWER })
      this.events.push({ kind: 'turn_completed' })
      return
    }
    // BUG-20261017002：一条长命令（含 git commit）先发出、4 秒后才有结果——执行中的「当前步骤」与副作用提示。
    if (prompt.includes('[tool-hold]')) {
      this.events.push({ kind: 'tool_use', callId: 'hold-1', name: 'Bash', input: { command: 'git commit -m wip && sleep 90 && echo done' } })
      await sleep(4000)
      this.events.push({ kind: 'tool_result', callId: 'hold-1', output: 'done' })
      this.events.push({ kind: 'text', delta: '长命令跑完了' })
      this.events.push({ kind: 'turn_completed' })
      return
    }
    // F040 T032：文本通道下成员把交接块写在了末尾正文之前（用户规则要求固定结尾时的真实形态）→ Room 不采纳并提示。
    if (prompt.includes('[block-tail]')) {
      this.events.push({ kind: 'text', delta: '改好了。\n<orkest-handoff>{"action":"done","reason":"e2e"}</orkest-handoff>\nZEBRA-E2E' })
      // 真实适配器在结算时发结论（F040-CODE-006）：Core 只依据它给「未采纳」提示。
      this.events.push({ kind: 'raw', sourceType: 'orkest/handoff-block', payload: { verdict: 'rejected', reason: '交接块不在回答末尾（块后还有正文）' } })
      this.events.push({ kind: 'turn_completed' })
      return
    }
    if (prompt.includes('[long]')) {
      this.events.push({ kind: 'text', delta: LONG_ANSWER })
      this.events.push({ kind: 'turn_completed' })
      return
    }
    // F014：`[tools-full:<逗号分隔>]` 照 Claude 的 init 帧报完整工具清单（运行时工具表的「本会话带着的全部工具」口径）。
    const toolsFull = /\[tools-full:([^\]]+)\]/u.exec(prompt)
    if (toolsFull !== null) this.events.push({ kind: 'raw', sourceType: TOOLS_OBSERVED_SOURCE, payload: { tools: (toolsFull[1] as string).split(',') } })
    this.events.push({ kind: 'tool_use', callId: 'c1', name: 'Read', input: { path: 'README.md' } })
    this.events.push({ kind: 'tool_result', callId: 'c1', output: { bytes: 120 } })
    if (prompt.includes('[slow]')) await sleep(3000)
    const turn = f014Control().scriptedTurn
    const markers = turn?.markers ?? prompt
    this.writeOutputs(markers, turn?.files)
    const verdict = await this.handoff(markers)
    const echoed = prompt.includes('[echo-session]') ? `会话=${this.sessionRef.sessionId}` : `收到：${prompt.slice(0, 80)}`
    this.events.push({ kind: 'text', delta: turn?.answer ?? `${echoed}${verdict === undefined ? '' : `\nhandoff：${verdict}`}` })
    const context = /\[context:(\d+)\/(\d+)\]/u.exec(prompt)
    this.events.push({ kind: 'turn_completed', ...(context === null ? {} : { context: { used: Number(context[1]), window: Number(context[2]) } }) })
  }

  async steer(message: string): Promise<void> {
    if (this.held === undefined) throw Object.assign(new Error('没有在飞的轮次'), { code: 'session_busy' })
    this.held({ kind: 'steer', text: message })
  }
  async stop(): Promise<void> {
    // running 先发布，等本轮装好停止接收器再交付提前到达的请求。
    if (this.startingTurn !== undefined) await this.startingTurn
    if (this.stuck && this.held !== undefined) throw Object.assign(new Error('会话正忙：停止被拒'), { code: 'not_deliverable' })
    this.held?.({ kind: 'stop' })
  }
  async approve(response: ApprovalResponse): Promise<void> {
    const byId = this.pendingById.get(response.requestId)
    if (byId !== undefined) byId(response.decision)
    else this.pendingApproval?.(response.decision)
  }
  async continue(prompt: string): Promise<void> {
    fakeEvent({ ev: 'continue', executorId: this.executorId, sessionId: this.sessionRef.sessionId, prompt })
    this.run(prompt)
  }
  /** F014：进程结束后的簿记（活进程数、真实子进程），幂等。 */
  private async endProcess(): Promise<void> {
    if (this.ended) return
    this.ended = true
    const id = this.sessionRef.sessionId
    liveProcesses.set(id, (liveProcesses.get(id) ?? 1) - 1)
    const child = this.child
    if (child !== undefined && child.exitCode === null && child.signalCode === null) {
      await new Promise<void>(resolve => { child.once('exit', () => { resolve() }); child.kill('SIGTERM') })
    }
    if (child !== undefined) realChildren.delete(child)
  }
  /** F014：回收动词（对齐 `ExecutorSession.recycle`）：结束进程、不报失败，事件流只以 `status: exited` 收尾；等 `exited` 发出后才返回，已退出时幂等。 */
  async recycle(): Promise<void> {
    if (this.ended) return
    const id = this.sessionRef.sessionId
    const control = f014Control()
    fakeEvent({ ev: 'recycle-start', executorId: this.executorId, sessionId: id })
    const delay = control.recycleDelayMs?.[this.executorId]
    if (delay !== undefined) await sleep(delay)
    const refused = control.recycleRefuses?.[this.executorId]
    if (refused !== undefined) {
      fakeEvent({ ev: 'recycle-refused', executorId: this.executorId, sessionId: id })
      throw new Error(refused)
    }
    await this.endProcess()
    this.events.push({ kind: 'status', state: 'exited' })
    this.events.close()
    await sleep(20) // 事件泵消费完 exited（真实适配器等 exit 处理完才返回）
    fakeEvent({ ev: 'recycle-end', executorId: this.executorId, sessionId: id })
  }
  async dispose(): Promise<void> {
    await this.endProcess()
    this.events.close()
  }
}

export function adapterOf(spec: FakeSpec) {
  const capabilities = Object.fromEntries(ALL_CAPS.map(c => [c, spec.caps[c] ?? false])) as Record<CapabilityId, boolean>
  /** F040：重读成功过一次后，各模型多出 `refreshedEffort` 这一档。 */
  let refreshed = false
  const effortsNow = (): AdapterRuntimeInfo['modelEfforts'] => {
    if (spec.modelEfforts === undefined || !refreshed || spec.refreshedEffort === undefined) return spec.modelEfforts
    const extra = spec.refreshedEffort
    return Object.fromEntries(Object.entries(spec.modelEfforts).map(([model, e]) => [model, { ...e, efforts: [...e.efforts.filter(x => x !== extra), extra] }]))
  }
  let sessions = 0
  return {
    descriptor: {
      id: spec.id, ownerPackage: name, protocolFamily: 'acp' as const, capabilities: { ...capabilities, approvals_active: false },
      // F018 design §5.5：替身仿 Claude——严格档随进程启动下发（成员卡「当前进程仍按旧策略」的 e2e 用）
      process_bound_tiers: ['strict' as const],
    },
    async probe(options?: { readonly force?: boolean }): Promise<AdapterProbe> {
      const control = f014Control()
      // BUG-20261121001：离线状态在探测**开始**时取（真实 CLI 探测看到的是发起那一刻的机器）；放在延时之后读，
      // 延时窗口里先发起的后台探测会读到之后才设的离线，把「检查期间保留旧结论」判红。
      const offline = offlineReasonOf(spec.id)
      const delay = control.probeDelayMs?.[spec.id]
      if (delay !== undefined) await sleep(delay)
      const thrown = control.probeThrows?.[spec.id]
      if (thrown !== undefined) throw new Error(thrown)
      const quota = await (await quotaReaderOf(spec.id))?.read(options?.force === true ? { force: true } : undefined)
      const merged: Partial<Record<CapabilityId, boolean>> = { ...capabilities, ...control.probeCaps?.[spec.id], ...(quota === undefined ? {} : { rate_limits: quota.ok }) }
      for (const id of control.probeOmit?.[spec.id] ?? []) delete merged[id]
      return {
        executorId: spec.id, state: offline === undefined ? 'online' : 'offline', ...(offline === undefined ? {} : { offlineReason: offline }),
        capabilities: merged, reasons: { ...spec.reasons, ...(quota?.ok === false ? { rate_limits: quota.reason } : {}) }, observedAt: Date.now(),
      }
    },
    async runtimeInfo(probe: AdapterProbe): Promise<AdapterRuntimeInfo> {
      const unknown = controlReasonOf('catalogUnknown', spec.id)
      const bulk = Array.from({ length: bulkModelsOf(spec.id) }, (_, i) => `bulk-model-${String(i).padStart(2, '0')}`)
      const models = [...spec.models, ...bulk]
      const base = spec.modelEfforts === undefined ? undefined : effortsNow()
      const efforts = bulk.length === 0 ? base : { ...base, ...Object.fromEntries(bulk.map(m => [m, { efforts: ['low', 'high'] }])) }
      const catalog = unknown === undefined
        ? { availableModels: models, ...(efforts === undefined ? {} : { modelEfforts: efforts }), ...(spec.refreshedEffort === undefined ? {} : { modelEffortsRefreshable: true }), catalog: { state: 'verified' as const } }
        : { catalog: { state: 'unknown' as const, reason: unknown } }
      const reader = await quotaReaderOf(spec.id)
      const rateLimits = f014Control().rateLimits?.[spec.id] ?? spec.rateLimits
      const quota = reader === undefined
        ? { ...(rateLimits === undefined ? {} : { rateLimits }), ...(spec.rateLimitsNote === undefined ? {} : { rateLimitsNote: spec.rateLimitsNote }) }
        : reader.extras(await reader.read())
      return {
        executorId: spec.id, runtimeId: 'local', state: probe.state, ...(probe.offlineReason === undefined ? {} : { reason: probe.offlineReason }),
        cliPath: '(e2e fake)', cliVersion: '0.0.0', ...catalog, observedAt: Date.now(),
        ...quota,
        ...(textBlockOf(spec.id) ? { hostToolChannel: 'text_block' as const } : {}),
      }
    },
    /** F040 IR-001：重读深度（读取中留 600ms，让界面的「读取中…」看得见）；控制文件可让它失败。 */
    ...(spec.refreshedEffort === undefined ? {} : {
      async refreshModelEfforts(model?: string): Promise<{ status: 'done' | 'failed'; read: number; failed: number; reason?: string }> {
        await new Promise(resolve => { setTimeout(resolve, 600) })
        const fails = controlReasonOf('effortsRefreshFails', spec.id)
        if (fails !== undefined) return { status: 'failed', read: 0, failed: model === undefined ? spec.models.length : 1, reason: fails }
        refreshed = true
        return { status: 'done', read: model === undefined ? spec.models.length : 1, failed: 0 }
      },
    }),
    /** F014：控制文件 `sealed` 点名时才有封闭执行入口（调一次 `recommend`，入参 = `sealedRecommend`）。 */
    ...(f014Control().sealed?.includes(spec.id) === true ? {
      async openSealed(input: { prompt: string; onHostToolCall: HostToolCaller }) {
        sessions += 1
        const session = new FakeSession(spec.id, { executorId: spec.id, sessionId: `${spec.id}-sealed-${sessions}` })
        fakeEvent({ ev: 'sealed', executorId: spec.id, prompt: input.prompt })
        void (async () => {
          const args = f014Control().sealedRecommend
          if (args !== undefined) await input.onHostToolCall({ toolName: 'recommend', args, via: 'callback' })
          session.events.push({ kind: 'turn_completed' })
        })()
        return session
      },
    } : {}),
    async open(input: { prompt: string; workspace?: string; resumeSessionId?: string; env?: Readonly<Record<string, string>>; hostTools?: readonly HostToolSpec[]; onHostToolCall?: HostToolCaller }) {
      const resumeFails = input.resumeSessionId === undefined ? undefined : controlReasonOf('resumeFails', spec.id)
      if (resumeFails !== undefined) throw new Error(resumeFails)
      sessions += 1
      const host = input.hostTools !== undefined && input.onHostToolCall !== undefined ? { tools: input.hostTools, call: input.onHostToolCall } : undefined
      const sessionId = input.resumeSessionId ?? `${spec.id}-cli-${sessions}`
      // F014：带成员标记的真实进程（内存读数按标记找进程；回收后 pid 应当不在了）。
      const child = f014Control().realProcess?.includes(spec.id) === true
        ? spawn('sleep', ['600'], { env: { ...process.env, ...input.env }, stdio: 'ignore' })
        : undefined
      if (child !== undefined) { realChildren.add(child); child.unref() }
      const live = (liveProcesses.get(sessionId) ?? 0) + 1
      liveProcesses.set(sessionId, live)
      fakeEvent({ ev: 'open', executorId: spec.id, sessionId, resume: input.resumeSessionId, live, prompt: input.prompt, ...(child?.pid === undefined ? {} : { pid: child.pid }) })
      const session = new FakeSession(spec.id, { executorId: spec.id, sessionId }, host, input.workspace, child)
      // 接管（executor-shared 以空 prompt + resumeSessionId 续接）：真实 CLI 续接不会自己开轮，只建会话。
      if (input.prompt.length > 0) session.run(input.prompt)
      return session
    },
  }
}

interface ExecutorsHost { orkestExecutors: { register(adapter: unknown): () => void } }

export function apply(ctx: { effect(fn: () => () => void): void } & ExecutorsHost): void {
  const adapters = process.env.ORKEST_ROOM_DESIGN === '1' ? designAdapters(adapterOf)
    : process.env.ORKEST_VISUAL_RUNTIME === '1' ? runtimeSamples(adapterOf) : FAKE_SPECS.map(adapterOf)
  for (const adapter of adapters) {
    ctx.effect(() => ctx.orkestExecutors.register(adapter))
  }
}
