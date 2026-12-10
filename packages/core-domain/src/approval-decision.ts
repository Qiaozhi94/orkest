/**
 * F018 T011 — 应答层判定 `decideApproval`（spec FR-001 / FR-002 / FR-005 / FR-007；design §5.1）。
 *
 * 首个命中决定结果，只产出 `allow` / `ask`（v0.1 不自动拒绝）：
 * 1. 摘要缺失，或无法判定红线（有红线时命令不可解析——含 `-c` 脚本解析不了或嵌套超限；有删除红线时删除目标无法确定）→ ask；
 * 2. 红线命中 → ask（优先于档位、派工授权与规则，具体度不改变顺序；深入 `sh -c` / `bash -lc` 的脚本，见 `bash-script.ts`）；
 * 3. 严格档 → ask（派工授权与规则在严格档不生效）；
 * 4. 本派工有效的「总是允许」→ allow（依据 `dispatch_grant`）；
 * 5. 自动档 → allow（依据 `tier_auto`）；
 * 6. 标准档：预置只读包或本项目有效规则逐段命中（写重定向目标另需编辑类规则覆盖）→ allow（依据 `rule`），否则 ask。
 *
 * 带 `command` 的摘要按 shell 命令判定（与执行器的工具名无关）；宿主工具在适配器层已分流，不会到这里（design §5.8）。
 * 输入类型与 contracts 的 `approval_request.subject`（T014）同形，命名照 design §4。
 */
import { posix as path } from 'node:path'

import type { ApprovalSubject, ApprovalTier } from '@qiaozhi/orkest-contracts'

import { PRESET_READ_ONLY_REF, presetCoverage, isForcePush } from './approval-presets.ts'
import { RED_LINE_DELETE_OUTSIDE_WORKSPACE, RED_LINE_FORCE_PUSH, type RedLine } from './approval-tier.ts'
import {
  activeRulesFor,
  canonicalRuleTool,
  domainRuleMatches,
  isDispatchGrant,
  isRuleActive,
  isShellTool,
  parseRedLinePattern,
  pathRuleMatches,
  type ApprovalRuleView,
} from './approval-rules.ts'
import { allowPatternMatches, denyPatternMatches, redirectTargetsOf } from './bash-matcher.ts'
import { parseShell, type ShellParse } from './bash-parse.ts'
import { expandShellScripts } from './bash-script.ts'
import { checkDeleteTarget, isDeleteTargetUnknown, type DeleteTargetReason } from './delete-target.ts'

export interface DecideApprovalInput {
  /** 缺失即「摘要缺失」。 */
  readonly subject: ApprovalSubject | undefined
  readonly tier: ApprovalTier
  /** 任务红线（缺省已由调用方读作默认两条；空数组表示用户删光）。 */
  readonly redLines: readonly RedLine[]
  /** 本项目（同一 `scope_root`）的规则，含派工授权行；由调用方按 scope_root 取。 */
  readonly rules: readonly ApprovalRuleView[]
  /** 本次请求所属派工。 */
  readonly dispatchId: string
  /** 工作区绝对路径（删除红线的「工作区外」以它为界；不冒充调用的实际 cwd）。 */
  readonly workspace: string
}

export type ApprovalAskReason = 'missing_subject' | 'unparseable' | 'target_unknown' | 'red_line' | 'strict' | 'no_rule'

/** 自动应答的依据（写进 approval operation 的 `intent.basis`）。 */
export interface ApprovalDecisionBasis {
  readonly kind: 'rule' | 'dispatch_grant' | 'tier_auto'
  /** `dispatch_grant` 时为授权规则 id。 */
  readonly ref?: string
  /** `rule` 时为逐段命中的依据：规则 id，预置只读包记 `PRESET_READ_ONLY_REF`。 */
  readonly rule_ids?: readonly string[]
}

export type ApprovalDecision =
  | { readonly decision: 'allow'; readonly basis: ApprovalDecisionBasis }
  | { readonly decision: 'ask'; readonly reason: ApprovalAskReason; readonly red_line_id?: string; readonly detail?: DeleteTargetReason }

type ParsedShell = Extract<ShellParse, { ok: true }>

/** 摘要缺内容：工具名为空、命令原文为空白，或 shell 类工具没带命令原文。 */
function lacksContent(subject: ApprovalSubject): boolean {
  if (subject.tool.trim() === '') return true
  return subject.command !== undefined ? subject.command.trim() === '' : isShellTool(subject.tool)
}

/** 用户红线的 shell 模式；不是 Bash 红线（或写法残缺）返回 undefined。 */
function shellRedLinePattern(line: RedLine): string | undefined {
  const parsed = parseRedLinePattern(line.pattern)
  return parsed?.tool === 'Bash' ? parsed.pattern : undefined
}

/** 已存的用户红线解析不了（修复前写进去的残缺外壳）：保守按命中处理，卡上注明是哪条（F018-CODE-010）。 */
function unreadableRedLine(line: RedLine): boolean {
  return line.builtin !== true && parseRedLinePattern(line.pattern) === undefined
}

function redLineHit(line: RedLine, parsed: ParsedShell, outside: boolean): boolean {
  if (line.builtin === true && line.id === RED_LINE_FORCE_PUSH) return parsed.commands.some(isForcePush)
  if (line.builtin === true && line.id === RED_LINE_DELETE_OUTSIDE_WORKSPACE) return outside
  if (unreadableRedLine(line)) return true
  const pattern = shellRedLinePattern(line)
  return pattern !== undefined && parsed.commands.some(c => denyPatternMatches(c, pattern))
}

/** 非 shell 摘要的红线：同一工具（编辑类互通），路径任一命中、域名命中，或模式为 `*`。 */
function toolRedLineHit(line: RedLine, subject: ApprovalSubject): boolean {
  if (line.builtin === true) return false
  if (unreadableRedLine(line)) return true
  const parsed = parseRedLinePattern(line.pattern)
  if (parsed === undefined || parsed.tool === 'Bash' || parsed.tool !== canonicalRuleTool(subject.tool)) return false
  if (parsed.pattern === '*') return true
  if (subject.paths !== undefined && subject.paths.length > 0) return subject.paths.some(p => pathRuleMatches(parsed.pattern, p))
  return subject.domain !== undefined && domainRuleMatches(parsed.pattern, subject.domain)
}

/** 写重定向目标的静态绝对路径：可信 cwd 且命令内无 `cd` 时才解析相对路径。 */
function writeTargetPath(text: string, subject: ApprovalSubject, parsed: ParsedShell): string | undefined {
  if (path.isAbsolute(text)) return path.resolve(text)
  const trusted = subject.cwd_source !== 'unknown' && subject.cwd !== undefined && path.isAbsolute(subject.cwd)
  const moved = parsed.commands.some(c => ['cd', 'pushd', 'popd'].includes(c.words[0]?.text ?? ''))
  return trusted && !moved ? path.resolve(subject.cwd as string, text) : undefined
}

/** 标准档第 6 步：返回逐段命中的依据，任一段（或写目标）未覆盖返回 undefined。 */
function shellCoverage(subject: ApprovalSubject, parsed: ParsedShell, input: DecideApprovalInput): string[] | undefined {
  const preset = presetCoverage(parsed)
  const bashRules = activeRulesFor(input.rules, 'Bash', input.dispatchId)
  const refs: string[] = []
  for (const [k, cmd] of parsed.commands.entries()) {
    if (preset[k] === true) refs.push(PRESET_READ_ONLY_REF)
    else {
      const hit = bashRules.find(r => allowPatternMatches(cmd, r.pattern))
      if (hit === undefined) return undefined
      refs.push(hit.rule_id)
    }
  }
  const editRules = activeRulesFor(input.rules, 'Edit', input.dispatchId)
  for (const w of redirectTargetsOf(parsed).writes) {
    const target = w.expansion || w.glob || w.tilde ? undefined : writeTargetPath(w.text, subject, parsed)
    const hit = target === undefined ? undefined : editRules.find(r => pathRuleMatches(r.pattern, target))
    if (hit === undefined) return undefined
    refs.push(hit.rule_id)
  }
  return refs.length > 0 ? [...new Set(refs)] : undefined
}

/** 非 shell 摘要：路径逐个命中、域名命中，或无可匹配内容时只认整工具规则。 */
function toolCoverage(subject: ApprovalSubject, input: DecideApprovalInput): string[] | undefined {
  const rules = activeRulesFor(input.rules, subject.tool, input.dispatchId)
  const pick = (ok: (r: ApprovalRuleView) => boolean) => rules.find(ok)?.rule_id
  let refs: (string | undefined)[]
  if (subject.paths !== undefined && subject.paths.length > 0) refs = subject.paths.map(p => pick(r => pathRuleMatches(r.pattern, p)))
  else if (subject.domain !== undefined) refs = [pick(r => domainRuleMatches(r.pattern, subject.domain as string))]
  else refs = [pick(r => r.pattern === '*')]
  return refs.every((r): r is string => r !== undefined) ? [...new Set(refs)] : undefined
}

/**
 * 命令解析不了时，红线是否「可能」命中：只看原文里有没有该红线的触发词。没有触发词就不可能命中，按档继续判定——
 * 否则默认红线常在，`[[ ]]`、`case`、函数定义这类解析器不支持的写法在自动档也一律弹卡，违背无人值守（F018 实现期取舍，已回写 design §5.1）。
 * 内置红线按 id 给触发词；用户 Bash 红线取模式的首词；非 Bash 红线不可能命中 shell 命令。
 */
function mayTriggerRedLine(line: RedLine, command: string): boolean {
  if (line.builtin === true && line.id === RED_LINE_FORCE_PUSH) return /\bpush\b/.test(command)
  if (line.builtin === true && line.id === RED_LINE_DELETE_OUTSIDE_WORKSPACE) return /\b(rm|rmdir|unlink)\b|-delete\b/.test(command)
  if (unreadableRedLine(line)) return true
  const pattern = shellRedLinePattern(line)
  if (pattern === undefined) return false
  const head = pattern.split(/\s+/)[0]?.replace(/\*+$/, '') ?? ''
  return head === '' || command.includes(head)
}

export function decideApproval(input: DecideApprovalInput): ApprovalDecision {
  const { subject, tier, redLines } = input
  // ① 摘要缺失或无法判定红线
  if (subject === undefined || lacksContent(subject)) return { decision: 'ask', reason: 'missing_subject' }
  const parsed = subject.command === undefined ? undefined : parseShell(subject.command)
  // 红线另看 `sh -c` 一类脚本里的命令（只用于红线；⑥ 的 allow 仍只看外层）
  const deep = parsed?.ok === true ? expandShellScripts(parsed) : parsed
  if (deep !== undefined && !deep.ok && redLines.some(l => mayTriggerRedLine(l, subject.command as string))) return { decision: 'ask', reason: 'unparseable' }
  let outside = false
  if (deep?.ok === true && redLines.some(l => l.builtin === true && l.id === RED_LINE_DELETE_OUTSIDE_WORKSPACE)) {
    const r = checkDeleteTarget({ command: subject.command as string, cwd: subject.cwd, cwdSource: subject.cwd_source, workspace: input.workspace })
    if (r.hit && isDeleteTargetUnknown(r.reason)) return { decision: 'ask', reason: 'target_unknown', detail: r.reason }
    outside = r.hit
  }
  // ② 红线
  const line = deep === undefined ? redLines.find(l => toolRedLineHit(l, subject)) : deep.ok ? redLines.find(l => redLineHit(l, deep, outside)) : undefined
  if (line !== undefined) return { decision: 'ask', reason: 'red_line', red_line_id: line.id }
  // ③ 严格档
  if (tier === 'strict') return { decision: 'ask', reason: 'strict' }
  // ④ 派工授权
  const grant = input.rules.find(r => isDispatchGrant(r) && isRuleActive(r, input.dispatchId))
  if (grant !== undefined) return { decision: 'allow', basis: { kind: 'dispatch_grant', ref: grant.rule_id } }
  // ⑤ 自动档
  if (tier === 'auto') return { decision: 'allow', basis: { kind: 'tier_auto' } }
  // ⑥ 标准档
  const ruleIds = parsed === undefined ? toolCoverage(subject, input) : parsed.ok ? shellCoverage(subject, parsed, input) : undefined
  return ruleIds === undefined ? { decision: 'ask', reason: 'no_rule' } : { decision: 'allow', basis: { kind: 'rule', rule_ids: ruleIds } }
}
