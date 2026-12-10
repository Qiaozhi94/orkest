/**
 * F018 T012 — 审批规则：确定性 id、生效判断、按工具匹配与「记住」候选（spec FR-003 / FR-004 / FR-005；design §3）。
 *
 * - `rule_id` = `scope_root + tool + pattern + lifetime + dispatch_id` 的稳定哈希：重复「记住」写同一 id，不重复建。
 *   `scope_root` 的 git 解析（worktree → 主 checkout）在 core-service，这里只吃解析好的值。
 * - 「总是允许（本次派工）」是 `tool = '*'`、`pattern = '*'`、`lifetime = 'dispatch'` 的一条规则。
 * - 寿命按工具：Bash 与 WebFetch 永久直到撤销；文件编辑类只到本次派工结束（派工规则只对其 `dispatch_id` 生效）。
 * - 候选：复合命令按段、只给需要审批的段、单条最多 5 条、`*` 放在子命令后，从不生成整个工具。
 */
import { createHash } from 'node:crypto'

import type { ApprovalSubject } from '@qiaozhi/orkest-contracts'

import type { ApprovalRuleLifetime } from './approval-tier.ts'
import { presetCoverage } from './approval-presets.ts'
import { allowPatternMatches, allowView, commandText, isLiteralWord, requiresExactRule } from './bash-matcher.ts'
import { parseShell, type ShellCommand } from './bash-parse.ts'


export interface ApprovalRuleKey {
  readonly scope_root: string
  readonly tool: string
  readonly pattern: string
  readonly lifetime: ApprovalRuleLifetime
  /** `lifetime = 'dispatch'` 必带。 */
  readonly dispatch_id?: string
}

/** 判定所需的规则视图（`approval_rules` 记录的子集）。 */
export interface ApprovalRuleView extends ApprovalRuleKey {
  readonly rule_id: string
  readonly revoked_at?: string
}

export const DISPATCH_GRANT_TOOL = '*'
export const DISPATCH_GRANT_PATTERN = '*'
export const MAX_REMEMBER_CANDIDATES = 5
/** 各执行器的 shell 工具名（小写比较）；规则统一记成 `Bash`。 */
export const SHELL_TOOL_NAMES = ['bash', 'shell', 'commandexecution', 'command_execution', 'exec_command', 'run_shell_command', 'execute'] as const
/** 文件编辑类工具（小写比较，含 Codex 审批请求类型 `fileChange`）：规则互通、寿命只到本次派工。 */
export const EDIT_TOOL_NAMES = ['edit', 'write', 'multiedit', 'notebookedit', 'filechange', 'file_change', 'apply_patch', 'patch_apply'] as const

const SHELL_SET = new Set<string>(SHELL_TOOL_NAMES)
const EDIT_SET = new Set<string>(EDIT_TOOL_NAMES)

export function isShellTool(tool: string): boolean {
  return SHELL_SET.has(tool.toLowerCase())
}

/** 规则比较用的工具键：shell 类归 `Bash`，编辑类归 `Edit`，其余原样。 */
export function canonicalRuleTool(tool: string): string {
  if (isShellTool(tool)) return 'Bash'
  return EDIT_SET.has(tool.toLowerCase()) ? 'Edit' : tool
}

export function ruleLifetimeOf(tool: string): ApprovalRuleLifetime {
  return canonicalRuleTool(tool) === 'Edit' ? 'dispatch' : 'permanent'
}

export function approvalRuleIdOf(key: ApprovalRuleKey): string {
  const parts = ['apr', key.scope_root, key.tool, key.pattern, key.lifetime, key.dispatch_id ?? null]
  return `apr_${createHash('sha256').update(JSON.stringify(parts), 'utf8').digest('hex')}`
}

/** 未撤销；永久规则恒有效，派工规则只对本派工有效（派工结算后不再有请求以它为本派工）。 */
export function isRuleActive(rule: ApprovalRuleView, dispatchId: string): boolean {
  if (rule.revoked_at !== undefined) return false
  return rule.lifetime === 'permanent' || (rule.dispatch_id !== undefined && rule.dispatch_id === dispatchId)
}

export function isDispatchGrant(rule: ApprovalRuleKey): boolean {
  return rule.tool === DISPATCH_GRANT_TOOL && rule.pattern === DISPATCH_GRANT_PATTERN && rule.lifetime === 'dispatch'
}

export function dispatchGrantRuleOf(scopeRoot: string, dispatchId: string): ApprovalRuleView {
  const key: ApprovalRuleKey = { scope_root: scopeRoot, tool: DISPATCH_GRANT_TOOL, pattern: DISPATCH_GRANT_PATTERN, lifetime: 'dispatch', dispatch_id: dispatchId }
  return { rule_id: approvalRuleIdOf(key), ...key }
}

/** 本派工下生效、且工具键相同的规则（派工授权不在其列，它由判定第 4 步单独处理）。 */
export function activeRulesFor(rules: readonly ApprovalRuleView[], tool: string, dispatchId: string): ApprovalRuleView[] {
  const key = canonicalRuleTool(tool)
  return rules.filter(r => !isDispatchGrant(r) && isRuleActive(r, dispatchId) && canonicalRuleTool(r.tool) === key)
}

function escapeRegExp(s: string): string {
  return s.replace(/[.+^${}()|[\]\\]/g, '\\$&')
}

/** 路径规则：`*` 全部；含通配时 `**` 跨目录、`*` / `?` 不跨；以 `/` 结尾为目录前缀；否则整串相等。 */
export function pathRuleMatches(pattern: string, target: string): boolean {
  if (pattern === '*') return true
  if (/[*?]/.test(pattern)) {
    const re = pattern.split(/(\*\*|\*|\?)/).map(t => (t === '**' ? '.*' : t === '*' ? '[^/]*' : t === '?' ? '[^/]' : escapeRegExp(t))).join('')
    return new RegExp(`^${re}$`).test(target)
  }
  return pattern.endsWith('/') ? target.startsWith(pattern) : target === pattern
}

/** 域名规则：`*` 全部；`*.example.com` 匹配其子域；兼容 `domain:` 前缀；不区分大小写。 */
export function domainRuleMatches(pattern: string, domain: string): boolean {
  const p = pattern.replace(/^domain:/, '').toLowerCase()
  const d = domain.toLowerCase()
  if (p === '*') return true
  return p.startsWith('*.') ? d.endsWith(p.slice(1)) : d === p
}

/**
 * 模式里的括号是否配对：从左到右深度不为负、结尾归零。shell 模式另认引号——引号内的括号不计，引号须闭合，
 * 反斜杠转义下一个字符（单引号内除外）；路径 / 域名模式没有引号语法。
 * **只作保存时的提示**（界面二次确认），不参与解析与匹配：模式按字面匹配去引号后的命令文本，字面括号合法（F018-CODE-010）。
 */
export function balancedPattern(text: string, shell: boolean): boolean {
  let depth = 0
  let quote: '"' | "'" | undefined
  for (let k = 0; k < text.length; k++) {
    const c = text[k] as string
    if (shell && c === '\\' && quote !== "'") { k += 1; continue }
    if (quote !== undefined) { if (c === quote) quote = undefined; continue }
    if (shell && (c === '"' || c === "'")) quote = c
    else if (c === '(') depth += 1
    else if (c === ')' && --depth < 0) return false
  }
  return depth === 0 && quote === undefined
}

/**
 * 用户红线的规则文本（F018-CODE-001；spec FR-007「规则语法同 FR-004」）：`工具(模式)` 拆成工具与模式（外壳是首个 `(` 与末尾 `)`，
 * 其间原样是模式，含字面括号）；不带外壳的裸文本是 Bash 模式的简写（早期 API 写法）。残缺外壳（`Bash(git reset`）或空模式返回
 * undefined：保存时拒绝；已存的这类红线判定时保守按命中处理（F018-CODE-010），不当作不存在。
 */
export function parseRedLinePattern(text: string): { readonly tool: string; readonly pattern: string } | undefined {
  const t = text.trim()
  if (t === '') return undefined
  const m = /^([A-Za-z][\w.-]*)\((.*)\)$/s.exec(t)
  if (m !== null) {
    const tool = canonicalRuleTool(m[1] as string)
    const pattern = (m[2] as string).trim()
    return pattern === '' ? undefined : { tool, pattern }
  }
  return /^[A-Za-z][\w.-]*\(/.test(t) ? undefined : { tool: 'Bash', pattern: t }
}

// —— 「记住」候选 ——

/** 有子命令的工具：候选为 `名字 子命令 *`。 */
const MULTI_COMMAND_TOOLS = new Set([
  'git', 'npm', 'pnpm', 'yarn', 'bun', 'cargo', 'go', 'docker', 'kubectl', 'gh', 'pip', 'pip3', 'uv', 'poetry', 'deno', 'dotnet',
  'mvn', 'gradle', 'rustup', 'brew', 'apt', 'apt-get', 'systemctl', 'terraform', 'nx', 'turbo', 'npx', 'make', 'just', 'helm',
])
/** 包管理器的脚本运行子命令：候选再带上脚本名。 */
const SCRIPT_RUNNERS: Readonly<Record<string, readonly string[]>> = {
  npm: ['run', 'run-script', 'exec', 'x'],
  pnpm: ['run', 'exec', 'dlx'],
  yarn: ['run', 'exec', 'dlx'],
  bun: ['run', 'x'],
}
/** 解释器与求值类命令：前缀规则等于放行任意代码，只给整串。 */
const INTERPRETERS = new Set(['python', 'python2', 'python3', 'node', 'ruby', 'perl', 'php', 'bash', 'sh', 'zsh', 'fish', 'dash', 'ksh', 'lua', 'pwsh', 'osascript', 'eval', 'source', '.', 'exec', 'sudo', 'env'])
const SUBCOMMAND = /^[A-Za-z][A-Za-z0-9:._-]*$/

function candidateFor(cmd: ShellCommand): string | undefined {
  const words = allowView(cmd)
  if (words === undefined) return undefined
  const name = (words[0] as { text: string }).text
  const [, sub, script] = words
  let pattern: string
  if (requiresExactRule(words) || INTERPRETERS.has(name)) pattern = commandText(words)
  else if (!MULTI_COMMAND_TOOLS.has(name)) pattern = `${name} *`
  else if (sub === undefined) pattern = `${name} *`
  else if (!isLiteralWord(sub) || !SUBCOMMAND.test(sub.text)) pattern = commandText(words)
  else if (SCRIPT_RUNNERS[name]?.includes(sub.text) && isLiteralWord(script) && SUBCOMMAND.test(script.text)) pattern = `${name} ${sub.text} ${script.text} *`
  else pattern = `${name} ${sub.text} *`
  return allowPatternMatches(cmd, pattern) ? pattern : undefined
}

/** Bash 命令的候选前缀：只给预置只读包与本项目有效规则都没覆盖的段，去重后最多 5 条；不可解析时为空。 */
export function bashRememberCandidates(command: string, opts: { readonly rules?: readonly ApprovalRuleView[]; readonly dispatchId?: string } = {}): string[] {
  const parsed = parseShell(command)
  if (!parsed.ok) return []
  const coverage = presetCoverage(parsed)
  const rules = activeRulesFor(opts.rules ?? [], 'Bash', opts.dispatchId ?? '')
  const out: string[] = []
  parsed.commands.forEach((cmd, k) => {
    if (coverage[k] === true || rules.some(r => allowPatternMatches(cmd, r.pattern))) return
    const c = candidateFor(cmd)
    if (c !== undefined && !out.includes(c)) out.push(c)
  })
  return out.slice(0, MAX_REMEMBER_CANDIDATES)
}

/** 审批卡「记住此规则」的候选：带命令原文即按 Bash 按段、WebFetch 按域名、编辑类按路径；其它工具不给（从不生成整个工具）。 */
export function rememberCandidatesOf(
  subject: ApprovalSubject,
  opts: { readonly rules?: readonly ApprovalRuleView[]; readonly dispatchId?: string } = {},
): { readonly tool: string; readonly pattern: string }[] {
  if (subject.command !== undefined) return bashRememberCandidates(subject.command, opts).map(pattern => ({ tool: 'Bash', pattern }))
  const patterns = subject.paths !== undefined && subject.paths.length > 0 ? [...new Set(subject.paths)] : subject.domain !== undefined ? [subject.domain] : []
  return patterns.slice(0, MAX_REMEMBER_CANDIDATES).map(pattern => ({ tool: subject.tool, pattern }))
}
