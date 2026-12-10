/**
 * 启动参数（FR-003 / AC-002 的契约锁）。
 *
 * 这一组 flag 是**实测结论**，不是风格选择：
 * - 三个必需 flag `-p --output-format stream-json --input-format stream-json --verbose`：
 *   没有 `--verbose` 时 stream-json 不给内容帧（ADR-0009 修订记录 1）；
 * - `--permission-mode default --permission-prompt-tool stdio`：**缺了 CLI 会静默自动拒绝工具
 *   调用且不报错**（日志是 “no approval surface”），只有反向 `can_use_tool` 能把审批交出来
 *   （ADR-0009 检视 E-03）。因此 `hasApprovalSurface()` 的判定读的是**同一个构建器**，
 *   `approvals_active` 的依据由此可机械复核，而不是在别处常量赋值。
 *
 * `--model` / `--effort` / `--resume` 只在调用方显式给定时出现（不拼无来源文本，spec 不变量 2）。
 *
 * `--settings '{"disableAllHooks":true}'`（{@link MODS_ISOLATION_FLAGS}）关掉用户层 Claude Code mods 与 settings hooks
 * （BUG-20261005003）：CLI 2.1.287 起 mods 默认开启，`-p` 下照常运行，能在审批之前放行工具调用、改写上下文、
 * 让成员在派工之外自开一轮。init 帧在开关生效时仍列出 mod，运行期核验不了，只能由构建器保证必带。
 *
 * 严格档（F018 design §7）把 `permissions.ask` 与 `disableAllHooks` **合进同一个** `--settings` JSON（{@link memberSettingsFlags}）：
 * `--settings` 只能出现一次（重复时 CLI 的取舍未文档化）。合并写法已经 T006 实测：hook 仍全部关闭、注入的 ask 仍压过用户 allow
 * （`spikes/approval-policy-probe/claude-codex/README.md`「C7」）。
 */

import { DEFAULT_APPROVAL_TIER } from '@qiaozhi/orkest-contracts'
import type { ApprovalTier } from '@qiaozhi/orkest-contracts'

/** 与 CLI 协议有关的必需 flag（顺序即实测的调用形态）。 */
export const REQUIRED_CLAUDE_FLAGS = [
  '-p',
  '--output-format',
  'stream-json',
  '--input-format',
  'stream-json',
  '--verbose',
] as const

/** 审批启用路径：两个 flag 必须**相邻成套**出现，缺一即静默失效。 */
export const REQUIRED_PERMISSION_FLAGS = [
  '--permission-mode',
  'default',
  '--permission-prompt-tool',
  'stdio',
] as const

/**
 * 关闭用户层 mods 与 settings hooks 的开关（BUG-20261005003，`spikes/claude-mods-probe/` M2）。成员与封闭形态共用；
 * 内置 mods（agents-md、telemetry 等）不受它影响（官方文档）。代价：用户自己的 settings hooks 不在成员里运行。
 */
export const MODS_ISOLATION_FLAGS: readonly string[] = Object.freeze(['--settings', JSON.stringify({ disableAllHooks: true })])

/**
 * 严格档注入 `permissions.ask` 的工具（F018 design §4 / §7）：这几类调用即使命中用户本机 `permissions.allow` 也转交 Orkest。
 * 不带规则说明符 = 该工具的全部调用；`Edit` 规则覆盖全部内置编辑类工具。
 */
export const STRICT_ASK_TOOLS: readonly string[] = Object.freeze(['Bash', 'Edit', 'Write', 'NotebookEdit', 'WebFetch'])

/**
 * 成员进程唯一的 `--settings`（同一构建器产出，#20）：恒带 `disableAllHooks: true`；严格档另加 `permissions.ask`。
 * 非严格档就是 {@link MODS_ISOLATION_FLAGS} 本身。
 * @param tier - 本次拉起的审批档；缺省 `standard`。
 */
export function memberSettingsFlags(tier: ApprovalTier = DEFAULT_APPROVAL_TIER): readonly string[] {
  if (tier !== 'strict') return MODS_ISOLATION_FLAGS
  return ['--settings', JSON.stringify({ disableAllHooks: true, permissions: { ask: [...STRICT_ASK_TOOLS] } })]
}

/** 构建启动参数时可选的四项（`extraArgs` 是逃生口，见 `ClaudeAdapterOptions`）。 */
export interface ClaudeArgInput {
  readonly model?: string
  readonly effort?: string
  readonly resumeSessionId?: string
  readonly extraArgs?: readonly string[]
  /** 宿主工具的 MCP 配置（内联 JSON，F005 T006）。`--mcp-config` 是可变参数，**必须放在最后**，免得吞掉后面的值。 */
  readonly mcpConfig?: string
  /** 拉起时的审批档（F018 IR-004）：严格档注入 `permissions.ask`；缺省 `standard`。运行中改档不重启进程（design §5.5）。 */
  readonly approvalTier?: ApprovalTier
}

/** `sequence` 是否在 `argv` 里相邻逐字出现。 */
export function containsSequence(argv: readonly string[], sequence: readonly string[]): boolean {
  if (sequence.length === 0) return true
  return argv.some((_, start) => sequence.every((token, offset) => argv[start + offset] === token))
}

/**
 * 构建 `claude` 的完整启动参数。
 * @param input - 只在给定时追加的 `--model` / `--effort` / `--resume`。
 */
export function buildClaudeArgs(input: ClaudeArgInput = {}): string[] {
  // 逃生口再带一个 `--settings` 可能顶掉 disableAllHooks 与严格档的 ask（CLI 对重复 flag 的取舍未文档化），一律拒绝。
  if (input.extraArgs?.some(token => token === '--settings' || token.startsWith('--settings='))) {
    throw new Error('claude extraArgs 不得含 --settings：会顶掉成员进程的 disableAllHooks 与严格档 permissions.ask（BUG-20261005003、F018）')
  }
  const args: string[] = [...REQUIRED_CLAUDE_FLAGS, ...REQUIRED_PERMISSION_FLAGS, ...memberSettingsFlags(input.approvalTier)]
  if (input.model !== undefined && input.model.length > 0) args.push('--model', input.model)
  if (input.effort !== undefined && input.effort.length > 0) args.push('--effort', input.effort)
  if (input.resumeSessionId !== undefined && input.resumeSessionId.length > 0) {
    args.push('--resume', input.resumeSessionId)
  }
  if (input.extraArgs !== undefined) args.push(...input.extraArgs)
  if (input.mcpConfig !== undefined) args.push('--mcp-config', input.mcpConfig)
  return args
}

/**
 * 封闭形态的启动参数（F005 T007 / DQ-004 / DQ-014 / DQ-020，spike L5 / L7 / L9 / H4 实测）：
 * `--tools ""` 关掉全部内置工具、`--strict-mcp-config` 只认我们给的 MCP、`--no-session-persistence` 不落盘、
 * `disableAllHooks` 关用户 hook。审批路径照旧（`--permission-mode default` 才有 `can_use_tool`，宿主据此对宿主工具以外
 * 的一切回 deny）。**不用** `--permission-mode plan`（L4：放行 ExitPlanMode 后可写文件），**不用** `--bare`（不读 OAuth）。
 * `--settings` 只带 `disableAllHooks`、不随审批档注入 ask（F018）：宿主工具以外的请求本来就一律 deny。
 */
export function buildSealedClaudeArgs(input: { readonly model?: string; readonly effort?: string; readonly mcpConfig: string }): string[] {
  const args: string[] = [
    ...REQUIRED_CLAUDE_FLAGS,
    '--tools', '',
    ...REQUIRED_PERMISSION_FLAGS,
    '--strict-mcp-config',
    '--no-session-persistence',
    ...MODS_ISOLATION_FLAGS,
  ]
  if (input.model !== undefined && input.model.length > 0) args.push('--model', input.model)
  if (input.effort !== undefined && input.effort.length > 0) args.push('--effort', input.effort)
  args.push('--mcp-config', input.mcpConfig)
  return args
}

/**
 * 启动参数里是否真的带着审批启用路径。
 *
 * 依据来自 {@link buildClaudeArgs} 的产物（不是另写一份常量）：`probe()` 用它推导
 * `approvals_active`，测试直接锁启动参数——两边读的是同一处。
 */
export function hasApprovalSurface(args: readonly string[] = buildClaudeArgs()): boolean {
  return containsSequence(args, REQUIRED_PERMISSION_FLAGS)
}
