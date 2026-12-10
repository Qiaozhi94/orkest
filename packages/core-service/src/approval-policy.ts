/**
 * F018 T025 — 审批策略服务（spec FR-001 / FR-003 / FR-007 / UX-004；design §4「Core Service API」、§6 规则面板）。
 *
 * - `setTaskApprovalTier` / `setTaskRedLines`：整条经 `CoreStore.put` 重写任务记录（静默失效 #11），与置顶 / 改名共用
 *   按任务的串行链（task-writes.ts）。红线写入即原样保存：空数组 = 用户删光了，之后不补默认（DR-001）。
 * - `listApprovalRules`：只列**本项目**（当前工作区解析出的 `scope_root`）的规则；生效的在前，派工已结算的派工规则其次，
 *   已撤销的最后；同组按创建时间新到旧。每行带 `revoked` / `expired` / `active`，界面不必自己推导。
 * - `revokeApprovalRule`：写 `revoked_at`，下一次判定即不再命中（design §5.5「读自存储，下一次判定即生效」）；重复撤销幂等。
 *   规则写入经本服务自己的串行队列（读-改-写之间要 await 落盘）。
 * - Remote 入参不经类型检查：业务边界先校验，非法入参给 `invalid_input`，不让 CoreStore 的 schema 抛 ZodError。
 */
import { createHash } from 'node:crypto'

import { APPROVAL_TIERS, DEFAULT_RED_LINES, parseRedLinePattern, taskApprovalTier } from '@qiaozhi/orkest-core-domain'
import type { ApprovalRule, ApprovalTier, Dispatch, RedLine, Task } from '@qiaozhi/orkest-core-domain'

import { workspaceOfTask } from './dispatch-workspace.ts'
import type { CoreDeps } from './deps.ts'
import type { Rejection } from './dispatch-types.ts'
import { SerialQueue } from './queue.ts'
import { reject } from './rejection.ts'
import { serializeTaskWrite } from './task-writes.ts'

/** 设置红线的一项入参：`id` 缺省按 pattern 确定性派生，`label` 缺省为 pattern；`builtin` 只对默认红线 id 保留。 */
export interface RedLineInput {
  readonly id?: string
  readonly pattern: string
  readonly label?: string
  readonly builtin?: boolean
}

/** 规则面板的一行：记录原样 + 读时结论。 */
export interface ApprovalRuleRow extends ApprovalRule {
  /** 已撤销（`revoked_at` 有值）。 */
  readonly revoked: boolean
  /** 派工规则（含「总是允许（本次派工）」）且其派工已结算：读时视为失效（design §3）。 */
  readonly expired: boolean
  /** 未撤销且未失效。 */
  readonly active: boolean
}

export interface PolicyDeps extends CoreDeps {
  /** 本项目的规则作用域（scope-root.ts，启动后解析一次并缓存）。 */
  readonly scopeRootFor: (workspace: string) => Promise<string>
  /** 全局工作目录：没有项目的任务与全局列表用它（#48）。 */
  readonly fallbackWorkspace: string
}

const TERMINAL_DISPATCH: readonly Dispatch['state'][] = ['settled', 'failed', 'cancelled']
const BUILTIN_IDS: ReadonlySet<string> = new Set(DEFAULT_RED_LINES.map(r => r.id))
const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''

export class ApprovalPolicyService {
  private readonly deps: PolicyDeps
  private readonly ruleQueue = new SerialQueue()

  constructor(deps: PolicyDeps) {
    this.deps = deps
  }

  /** 改任务审批档（运行中可改，下一次判定即生效；Claude 严格档注入以进程启动时为准，见 design §5.5）。 */
  setTaskApprovalTier(taskId: string, tier: ApprovalTier): Promise<Task | Rejection> {
    if (!nonEmpty(taskId)) return Promise.resolve(reject('invalid_input', 'taskId 必须是非空字符串'))
    if (!(APPROVAL_TIERS as readonly unknown[]).includes(tier)) return Promise.resolve(reject('invalid_input', '审批档只能是严格、标准或自动'))
    return serializeTaskWrite(this.deps.store, taskId, async () => {
      const current = this.deps.store.get('tasks', taskId)
      if (current === undefined) return reject('task_not_found', `任务不存在：${taskId}`)
      if (current.approval_tier !== undefined && taskApprovalTier(current) === tier) return current
      const next: Task = { ...current, approval_tier: tier, updated_at: this.deps.now() }
      await this.deps.store.put('tasks', next)
      return next
    })
  }

  /** 整体替换任务红线（增删都传完整列表）；空数组即删光，原样保存。 */
  setTaskRedLines(taskId: string, redLines: readonly RedLineInput[]): Promise<Task | Rejection> {
    if (!nonEmpty(taskId)) return Promise.resolve(reject('invalid_input', 'taskId 必须是非空字符串'))
    const parsed = parseRedLines(redLines)
    if (typeof parsed === 'string') return Promise.resolve(reject('invalid_input', parsed))
    return serializeTaskWrite(this.deps.store, taskId, async () => {
      const current = this.deps.store.get('tasks', taskId)
      if (current === undefined) return reject('task_not_found', `任务不存在：${taskId}`)
      const next: Task = { ...current, red_lines: parsed, updated_at: this.deps.now() }
      await this.deps.store.put('tasks', next)
      return next
    })
  }

  /** 本项目的规则（含已撤销、已失效，各带标记）。 */
  async listApprovalRules(input: { readonly taskId?: string } = {}): Promise<readonly ApprovalRuleRow[]> {
    // F012：任务内的规则面板传 taskId，列该任务工作目录的规则；否则列的是启动目录的，真正生效的看不到也撤销不了。
    // F043 FR-009：无项目任务按草稿目录取；草稿目录还没建（待创建）就还没有规则。
    const workspace = workspaceOfTask(this.deps, input.taskId)
    if (workspace === undefined) return []
    const scope = await this.deps.scopeRootFor(workspace)
    const rank = (r: ApprovalRuleRow): number => (r.active ? 0 : r.revoked ? 2 : 1)
    return this.deps.store.list('approval_rules')
      .filter(r => r.scope_root === scope)
      .map(r => rowOf(this.deps, r))
      .sort((a, b) => rank(a) - rank(b) || b.created_at.localeCompare(a.created_at) || a.rule_id.localeCompare(b.rule_id))
  }

  /** 撤销一条规则：写 `revoked_at`，立即生效；已撤销的原样返回。 */
  revokeApprovalRule(ruleId: string): Promise<ApprovalRuleRow | Rejection> {
    if (!nonEmpty(ruleId)) return Promise.resolve(reject('invalid_input', 'ruleId 必须是非空字符串'))
    return this.ruleQueue.run(async () => {
      const current = this.deps.store.get('approval_rules', ruleId)
      if (current === undefined) return reject('rule_not_found', `规则不存在：${ruleId}`)
      if (current.revoked_at !== undefined) return rowOf(this.deps, current)
      const next: ApprovalRule = { ...current, revoked_at: this.deps.now() }
      await this.deps.store.put('approval_rules', next)
      return rowOf(this.deps, next)
    })
  }
}

function rowOf(deps: Pick<CoreDeps, 'store'>, rule: ApprovalRule): ApprovalRuleRow {
  const revoked = rule.revoked_at !== undefined
  const dispatch = rule.dispatch_id === undefined ? undefined : deps.store.get('dispatches', rule.dispatch_id)
  const expired = rule.lifetime === 'dispatch' && (dispatch === undefined || TERMINAL_DISPATCH.includes(dispatch.state))
  return { ...rule, revoked, expired, active: !revoked && !expired }
}

/** 用户红线的确定性 id（同一 pattern 得同一 id：重复添加即重复项，当场报出）。 */
function redLineIdOf(pattern: string): string {
  return `rl_${createHash('sha256').update(pattern, 'utf8').digest('hex').slice(0, 16)}`
}

/** 校验并规范红线入参；非法返回原因文本。只保留已知字段（Remote 入参可能夹带别的键）。 */
function parseRedLines(input: unknown): RedLine[] | string {
  if (!Array.isArray(input)) return '红线必须是数组（删光传空数组）'
  const out: RedLine[] = []
  for (const item of input as unknown[]) {
    if (typeof item !== 'object' || item === null) return '每条红线必须是对象'
    const r = item as Record<string, unknown>
    if (!nonEmpty(r.pattern)) return '红线的规则文本不能为空'
    if (r.id !== undefined && !nonEmpty(r.id)) return '红线 id 必须是非空字符串'
    if (r.label !== undefined && typeof r.label !== 'string') return '红线名称必须是字符串'
    const pattern = r.pattern.trim()
    const builtin = r.builtin === true && nonEmpty(r.id) && BUILTIN_IDS.has(r.id.trim())
    // 内置红线按 id 判定、pattern 只作展示；用户红线须是可解析的规则文本（F018-CODE-001）
    if (!builtin && parseRedLinePattern(pattern) === undefined) return `红线写法不完整：${pattern}（例如 Bash(git reset --hard *)）`
    const id = nonEmpty(r.id) ? r.id.trim() : redLineIdOf(pattern)
    if (out.some(x => x.id === id)) return `红线重复：${id}`
    const label = nonEmpty(r.label) ? r.label.trim() : pattern
    out.push({ id, pattern, label, ...(builtin ? { builtin: true as const } : {}) })
  }
  return out
}
