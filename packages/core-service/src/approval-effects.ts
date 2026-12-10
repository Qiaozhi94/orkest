/**
 * F018 T021 — 审批卡动作的校验与副作用（spec FR-003 / FR-005；design §3 `approval_rules`、§5.6 第 3 步）。
 *
 * - 副作用表达的是用户对**以后**的策略选择：按确定性 `rule_id` 写规则（重复写同一 id 幂等，撤销过的重新生效），
 *   升档把任务档设为 `auto`（已是 auto 不再写）。与本次回送是否成功无关。
 * - 只在队列任务内、查重与校验待答之后调用（`answerApprovalInQueue`）；请求已被应答时根本走不到这里。
 * - 规则只经 `CoreStore.put` 写入（静默失效清单 #11）；用确定性 id 重写已撤销的规则即清掉 `revoked_at`、重新生效（用户再次选择「记住」）。
 * - 升档经按任务的串行链（`serializeTaskWrite`），与置顶 / 改名 / 改档不互相覆盖。
 */
import { DEFAULT_APPROVAL_TIER, MAX_REMEMBER_CANDIDATES, approvalRuleIdOf, canonicalRuleTool, dispatchGrantRuleOf, effectiveTaskOf, roomTaskIndexOf, ruleLifetimeOf, taskApprovalTier } from '@qiaozhi/orkest-core-domain'
import type { ApprovalAction, ApprovalRuleKey, ApprovalTier, ExecutionRef, Task } from '@qiaozhi/orkest-core-domain'

import { workspaceOfDispatch } from './dispatch-workspace.ts'
import type { PendingApproval } from './approval-ledger.ts'
import type { ApprovalActionInput } from './approval-types.ts'
import type { DispatchDeps } from './dispatch-types.ts'
import { serializeTaskWrite } from './task-writes.ts'

/** 这几类卡不提供「切到自动档」（design §5.1：红线卡与摘要缺失卡）；审批卡信息（`approval-card-info.ts`）按同一口径隐藏。 */
export const NO_UPGRADE_REASONS: ReadonlySet<string> = new Set(['red_line', 'missing_subject', 'unparseable', 'target_unknown'])

/** F012：这次执行的工作目录（派工的记录，没有就回退全局，#48）。 */
export function workspaceOfExecution(deps: DispatchDeps, exec: Pick<ExecutionRef, 'dispatch_id'>): string {
  return workspaceOfDispatch(deps, deps.store.get('dispatches', exec.dispatch_id) ?? {})
}

/** F012：规则范围按这次执行的目录算；不同项目的规则互不生效。 */
export async function scopeRootOf(deps: DispatchDeps, exec: Pick<ExecutionRef, 'dispatch_id'>): Promise<string> {
  const workspace = workspaceOfExecution(deps, exec)
  return deps.scopeRootFor === undefined ? workspace : deps.scopeRootFor(workspace)
}

/** 派工的有效任务 id（F011 FR-013：Room 现属任务；独立 Room 没有）。 */
export function taskIdOfExecution(deps: Pick<DispatchDeps, 'store'>, exec: ExecutionRef): string | undefined {
  const d = deps.store.get('dispatches', exec.dispatch_id)
  return d === undefined ? undefined : effectiveTaskOf(d, deps.store.list('rooms'))
}

/** 派工所属任务（有效任务；独立 Room 没有）。 */
export function taskOfExecution(deps: DispatchDeps, exec: ExecutionRef): Task | undefined {
  const taskId = taskIdOfExecution(deps, exec)
  return taskId === undefined ? undefined : deps.store.get('tasks', taskId)
}

/**
 * F038（IR-002 / F038-DOC-001）：审批「当前档」的**唯一解析入口**——有效任务档 ?? Room 档 ?? 全局缺省。
 * 交付冻结、审批请求判定、卡片信息、动作校验、旧进程提示一律经它；无任务作用域不得在别处兜底全局缺省。
 */
export function tierOfScope(deps: Pick<DispatchDeps, 'store'>, roomId: string): ApprovalTier {
  const taskId = roomTaskIndexOf(deps.store.list('rooms')).get(roomId)
  const task = taskId === undefined ? undefined : deps.store.get('tasks', taskId)
  if (task !== undefined) return taskApprovalTier(task)
  return deps.store.get('rooms', roomId)?.approval_tier ?? DEFAULT_APPROVAL_TIER
}

/** 按执行取当前档（由派工取其 Room；派工不存在时退回全局缺省）。 */
export function tierOfExecution(deps: Pick<DispatchDeps, 'store'>, exec: ExecutionRef): ApprovalTier {
  const roomId = deps.store.get('dispatches', exec.dispatch_id)?.room_id
  return roomId === undefined ? DEFAULT_APPROVAL_TIER : tierOfScope(deps, roomId)
}

const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''

/**
 * 动作入参不合法时返回原因（Remote 入参不经类型检查，先在业务边界校验）；合法返回 undefined。
 * 拒绝不带动作；「记住」1–5 条且不是整个工具；红线卡 / 摘要缺失卡不切自动档；严格档不给派工授权。
 */
export function invalidActionOf(deps: DispatchDeps, exec: ExecutionRef, pending: PendingApproval, decision: unknown, action: ApprovalActionInput | undefined): string | undefined {
  if (decision !== 'allow' && decision !== 'deny') return '决定只能是允许或拒绝'
  if (action === undefined || action.kind === 'once') return undefined
  if (decision === 'deny') return '拒绝不能附带「记住 / 总是允许 / 切到自动档」'
  const task = taskOfExecution(deps, exec)
  switch (action.kind) {
    case 'remember': {
      const rules = (action as { rules?: unknown }).rules
      if (!Array.isArray(rules) || rules.length === 0 || rules.length > MAX_REMEMBER_CANDIDATES) return `「记住此规则」需要 1–${MAX_REMEMBER_CANDIDATES} 条规则`
      for (const r of rules as { tool?: unknown; pattern?: unknown }[]) {
        if (!isText(r?.tool) || !isText(r.pattern)) return '规则缺工具名或匹配文本'
        if (r.tool.trim() === '*' || r.pattern.trim() === '*') return '不能记住整个工具：请给出具体的命令前缀、路径或域名'
      }
      return undefined
    }
    case 'grant_dispatch':
      return tierOfExecution(deps, exec) === 'strict' ? '严格档不提供「总是允许（本次派工）」' : undefined
    case 'upgrade_task_to_auto':
      if (task === undefined) return '这个会话不属于任何任务，没有可切换的审批档'
      return pending.ask !== undefined && NO_UPGRADE_REASONS.has(pending.ask.reason) ? '红线卡与摘要缺失卡不能切到自动档' : undefined
    default:
      return '不认识的审批动作'
  }
}

async function putRule(deps: DispatchDeps, key: ApprovalRuleKey, sourceOperationId: string): Promise<string> {
  const ruleId = approvalRuleIdOf(key)
  const existing = deps.store.get('approval_rules', ruleId)
  if (existing === undefined || existing.revoked_at !== undefined) {
    await deps.store.put('approval_rules', { rule_id: ruleId, ...key, source_operation_id: sourceOperationId, created_at: deps.now() })
  }
  return ruleId
}

/** 执行副作用并返回写进 intent 的动作快照（`once` / 无动作返回 undefined）。调用方已校验过入参。 */
export async function applyActionEffects(
  deps: DispatchDeps, exec: ExecutionRef, action: ApprovalActionInput | undefined, sourceOperationId: string,
): Promise<ApprovalAction | undefined> {
  if (action === undefined || action.kind === 'once') return undefined
  const scopeRoot = await scopeRootOf(deps, exec)
  if (action.kind === 'remember') {
    const remember = action.rules.map(r => ({ tool: r.tool.trim(), pattern: r.pattern.trim() }))
    const ruleIds: string[] = []
    for (const r of remember) {
      const lifetime = ruleLifetimeOf(r.tool)
      const key: ApprovalRuleKey = {
        scope_root: scopeRoot, tool: canonicalRuleTool(r.tool), pattern: r.pattern, lifetime, ...(lifetime === 'dispatch' ? { dispatch_id: exec.dispatch_id } : {}),
      }
      const id = await putRule(deps, key, sourceOperationId)
      if (!ruleIds.includes(id)) ruleIds.push(id)
    }
    return { remember, rule_ids: ruleIds }
  }
  if (action.kind === 'grant_dispatch') {
    const { rule_id: _id, revoked_at: _revoked, ...key } = dispatchGrantRuleOf(scopeRoot, exec.dispatch_id)
    return { grant_dispatch: true, rule_ids: [await putRule(deps, key, sourceOperationId)] }
  }
  // 与置顶 / 改名 / 改档共用按任务的串行链（task-writes.ts）：链内现读现写，否则互相覆盖。
  const taskId = taskIdOfExecution(deps, exec)
  if (taskId !== undefined) {
    await serializeTaskWrite(deps.store, taskId, async () => {
      const task = deps.store.get('tasks', taskId)
      if (task !== undefined && task.approval_tier !== 'auto') await deps.store.put('tasks', { ...task, approval_tier: 'auto', updated_at: deps.now() })
    })
  }
  return { upgrade_task_to_auto: true }
}
