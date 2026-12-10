/**
 * codex app-server 的**出站帧**构造（newline-delimited JSON-RPC 2.0 over stdio）。
 *
 * 形状依据 codex-cli 0.154.0 的 `codex app-server generate-json-schema` 输出与 F001 实测
 * （ADR-0009 修订记录 4）：
 * - 握手：请求 `initialize`（`clientInfo` + `capabilities.experimentalApi`），随后发 `initialized` 通知；
 * - `thread/start` / `thread/resume`：`cwd` + `approvalPolicy` + `approvalsReviewer` + `sandbox` + `ephemeral:false`，及 cwd 的内存信任覆盖（BUG-20261006003）；
 * - 审批策略按本次请求的审批档映射（F018），`thread/start|resume` 与每次 `turn/start` 都带（见 {@link memberApprovalParams}）；
 * - `turn/start.input` 是 `UserInput[]`，**文本项必须带 `text_elements`**（漏了这轮直接失败）；
 * - `turn/steer` **必须带 `expectedTurnId`**（协议要求：与当前活动轮次不符即报错）。
 *
 * 这些是纯函数：出站形状由测试直接锁定，不依赖任何进程。
 */

import { DEFAULT_APPROVAL_TIER, type ApprovalTier, type HostToolSpec } from '@qiaozhi/orkest-contracts'

import type { CodexApprovalPolicy, CodexSandbox } from './types.ts'

/** JSON-RPC 版本字面量。 */
export const JSONRPC_VERSION = '2.0' as const

/** 客户端信息（服务端据此识别调用方；与包名一致）。 */
export const CLIENT_INFO = Object.freeze({
  name: 'orkest-executor-codex',
  title: 'Orkest Codex Executor',
  version: '0.1.0',
})

/** 出站请求帧。 */
export interface RpcRequestFrame {
  readonly jsonrpc: typeof JSONRPC_VERSION
  readonly id: number
  readonly method: string
  readonly params?: unknown
}

/** 出站通知帧。 */
export interface RpcNotificationFrame {
  readonly jsonrpc: typeof JSONRPC_VERSION
  readonly method: string
  readonly params?: unknown
}

/** 出站应答帧（对服务端请求的应答）。 */
export interface RpcResponseFrame {
  readonly jsonrpc: typeof JSONRPC_VERSION
  readonly id: number | string
  readonly result?: unknown
  readonly error?: { readonly code: number; readonly message: string; readonly data?: unknown }
}

/** 文本输入项（`UserInput` 的文本分支）。 */
export interface TextInputItem {
  readonly type: 'text'
  readonly text: string
  /** 必须存在：0.154.0 要求文本项带 `text_elements`（ADR-0009 修订记录 4）。 */
  readonly text_elements: readonly unknown[]
}

/** `initialize` 的参数（`initialize` 请求与一次性查询共用同一形状）。 */
export function initializeParams(): Record<string, unknown> {
  return { clientInfo: CLIENT_INFO, capabilities: { experimentalApi: true } }
}

/** `initialize` 请求。 */
export function initializeRequest(id: number): RpcRequestFrame {
  return {
    jsonrpc: JSONRPC_VERSION,
    id,
    method: 'initialize',
    params: initializeParams(),
  }
}

/** 握手第二步的方法名（`connection.notify(INITIALIZED_METHOD)`）。 */
export const INITIALIZED_METHOD = 'initialized'

/** `initialized` 通知（握手第二步，缺了后续请求会被拒）。 */
export function initializedNotification(): RpcNotificationFrame {
  return { jsonrpc: JSONRPC_VERSION, method: INITIALIZED_METHOD }
}

/** 文本输入项数组（`turn/start` / `turn/steer` 的 `input`）。 */
export function userInput(text: string): TextInputItem[] {
  return [{ type: 'text', text, text_elements: [] }]
}

/**
 * 审批的审查方（F018）：三档都显式 `user`。不下发时 codex 继承用户全局的 `approvals_reviewer`（常见 `auto_review`），
 * 审批请求可能被自动审查直接结算、不进 Room（探针 claude-codex「意外发现」2）。
 */
export const APPROVALS_REVIEWER = 'user' as const

/**
 * 审批档 → codex `approvalPolicy`（F018 DQ-004）：严格档 `untrusted`（几乎每条命令都来问，探针 X4）；标准 / 自动档
 * `on-request`（沙箱内直接执行，联网或写工作区外时以提权请求来问）。缺省按 `standard`。
 */
export function approvalPolicyFor(tier: ApprovalTier | undefined): CodexApprovalPolicy {
  return (tier ?? DEFAULT_APPROVAL_TIER) === 'strict' ? 'untrusted' : 'on-request'
}

/** 普通成员的审批参数：`thread/start|resume` 与每次 `turn/start` 共用（`turn/start` 下一轮即生效，探针 X3）。 */
export function memberApprovalParams(tier: ApprovalTier | undefined): { approvalPolicy: CodexApprovalPolicy; approvalsReviewer: typeof APPROVALS_REVIEWER } {
  return { approvalPolicy: approvalPolicyFor(tier), approvalsReviewer: APPROVALS_REVIEWER }
}

/** `thread/start` 入参。 */
export interface ThreadStartInput {
  readonly cwd: string
  /** 本次请求的审批档；缺省按 `standard`。审批参数**总是**下发（不下发就继承用户全局配置）。 */
  readonly approvalTier?: ApprovalTier
  readonly sandbox?: CodexSandbox
  readonly model?: string
  /** 宿主工具（F005 T005）：随 thread 持久化，`thread/resume` 不接受也不需要重带（spike C3）。 */
  readonly dynamicTools?: readonly HostToolSpec[]
  /** 带 `cwd` 的内存信任覆盖（BUG-20261006003，见 {@link projectTrustConfig}）；由 {@link needsTrustOverride} 判定。 */
  readonly trustCwd?: boolean
}

/**
 * BUG-20261006003：`cwd` 的内存信任覆盖。codex（0.160.0 实测）在 `thread/start` 时，若 cwd 位于 git 仓库、仓库根与 cwd
 * 都没有信任记录、且有效权限能写 cwd（成员缺省 `workspace-write`），就把仓库根以 `trusted` **写进用户的
 * `~/.codex/config.toml`**——冒烟 / e2e 每个新临时工作区都多一条。请求里带上 `projects[cwd]` 后，上游先按 cwd 查到记录，
 * 只在内存里信任、不写盘；运行行为与原先落盘后一致。`thread/resume` 实测不写盘，同样带上：否则续接时该目录没有记录、
 * 按未信任运行，与首派不一致。
 */
export function projectTrustConfig(cwd: string): Record<string, unknown> {
  return { projects: { [cwd]: { trust_level: 'trusted' } } }
}

/**
 * 是否需要信任覆盖：用户在 cwd 或其任一上级目录**显式**给过非 `trusted` 的信任级别 → 不覆盖，以用户配置为准（不替用户把
 * 不信任的仓库改成信任）；其余（没有记录、或已信任）→ 覆盖。`projects` 取自 `config/read` 的生效配置。
 */
export function needsTrustOverride(cwd: string, projects: Record<string, unknown> | undefined): boolean {
  const trim = (p: string) => (p.length > 1 && p.endsWith('/') ? p.slice(0, -1) : p)
  const target = trim(cwd)
  for (const [key, value] of Object.entries(projects ?? {})) {
    const k = trim(key)
    const covers = k === target || target.startsWith(k === '/' ? '/' : `${k}/`)
    const level = typeof value === 'object' && value !== null ? (value as { trust_level?: unknown }).trust_level : undefined
    if (covers && level !== undefined && level !== 'trusted') return false
  }
  return true
}

/** `thread/start` 参数（`ephemeral:false`：执行器会话必须落盘，重启接管要用 `thread/resume`）。 */
export function threadStartParams(input: ThreadStartInput): Record<string, unknown> {
  return {
    cwd: input.cwd,
    ephemeral: false,
    ...(input.model === undefined ? {} : { model: input.model }),
    ...memberApprovalParams(input.approvalTier),
    ...(input.sandbox === undefined ? {} : { sandbox: input.sandbox }),
    ...(input.trustCwd === true ? { config: projectTrustConfig(input.cwd) } : {}),
    ...(input.dynamicTools === undefined || input.dynamicTools.length === 0
      ? {}
      : { dynamicTools: input.dynamicTools.map(t => ({ type: 'function', name: t.name, description: t.description, inputSchema: t.inputSchema })) }),
  }
}

/** `thread/resume` 入参（**不含** `dynamicTools`：协议不接受）。 */
export interface ThreadResumeInput extends Omit<ThreadStartInput, 'dynamicTools'> {
  readonly threadId: string
}

/** `thread/resume` 参数。 */
export function threadResumeParams(input: ThreadResumeInput): Record<string, unknown> {
  return {
    threadId: input.threadId,
    cwd: input.cwd,
    ...(input.model === undefined ? {} : { model: input.model }),
    ...memberApprovalParams(input.approvalTier),
    ...(input.sandbox === undefined ? {} : { sandbox: input.sandbox }),
    ...(input.trustCwd === true ? { config: projectTrustConfig(input.cwd) } : {}),
  }
}

/** `turn/start` 入参。 */
export interface TurnStartInput {
  readonly threadId: string
  readonly text: string
  readonly model?: string
  readonly effort?: string
  /**
   * 本轮审批档（F018）：普通成员**每轮都给**（会话层保证），映射成 `approvalPolicy` + `approvalsReviewer`；
   * `null` 只给封闭形态——thread 已固定 `never`，逐轮覆盖会把它改掉，故不带审批参数。
   */
  readonly approvalTier: ApprovalTier | null
}

/** `turn/start` 参数（`model` / `effort` / 审批策略都是 per-turn 覆盖，对应能力位 `per_turn_model` / `per_turn_effort`）。 */
export function turnStartParams(input: TurnStartInput): Record<string, unknown> {
  return {
    threadId: input.threadId,
    input: userInput(input.text),
    ...(input.model === undefined ? {} : { model: input.model }),
    ...(input.effort === undefined ? {} : { effort: input.effort }),
    ...(input.approvalTier === null ? {} : memberApprovalParams(input.approvalTier)),
  }
}

/** `turn/steer` 入参。 */
export interface TurnSteerInput {
  readonly threadId: string
  /** **必填**：协议的前置条件，与当前活动轮次不符即失败。 */
  readonly expectedTurnId: string
  readonly text: string
}

/** `turn/steer` 参数。 */
export function turnSteerParams(input: TurnSteerInput): Record<string, unknown> {
  return { threadId: input.threadId, expectedTurnId: input.expectedTurnId, input: userInput(input.text) }
}

/** `turn/interrupt` 参数。 */
export function turnInterruptParams(input: { threadId: string; turnId: string }): Record<string, unknown> {
  return { threadId: input.threadId, turnId: input.turnId }
}

/** `account/read` 参数（不主动刷新 token：刷新会动用户的登录态）。 */
export function accountReadParams(): Record<string, unknown> {
  return { refreshToken: false }
}

/** `account/rateLimits/read` 参数。 */
export function rateLimitsReadParams(): Record<string, unknown> {
  return {}
}

/** `model/list` 参数（可用模型目录）。 */
export function modelListParams(): Record<string, unknown> {
  return { limit: 50, includeHidden: false }
}

/**
 * 封闭形态关掉的功能开关（F005 T007 / DQ-013 / DQ-020）：取自 spike 第三轮 C6 与第六轮 H2 的实测配置——
 * shell / exec / 浏览器 / 电脑操控 / 图像 / 子 agent / apps / plugins 等，外加 `hooks`（封闭形态不运行用户 hook）。
 */
export const CODEX_SEALED_FEATURES_OFF: Readonly<Record<string, false>> = Object.freeze({
  shell_tool: false, unified_exec: false, view_image: false, browser_use: false, browser_use_external: false,
  in_app_browser: false, computer_use: false, image_generation: false, multi_agent: false, apps: false,
  plugins: false, tool_suggest: false, skill_search: false, sleep_tool: false, memories: false, goals: false,
  hooks: false,
})

/** 封闭形态运行时允许出现的 item 类型（第三层白名单；其它一律中断，C6 / C9）。 */
export const CODEX_SEALED_ALLOWED_ITEMS: ReadonlySet<string> = new Set(['userMessage', 'agentMessage', 'reasoning', 'dynamicToolCall'])

/**
 * 第三层白名单的唯一 `mcpToolCall` 例外（BUG-20261010002）：codex（0.162 实测）无论有没有 MCP 服务器都内置资源工具、且无开关可关，
 * 模型经 code mode `exec` 调用时产生 `mcpToolCall{server:'codex'}`。只放行两个**列举**工具——第二层已逐个禁用并核验全部 MCP 服务器，
 * 列举只得空表；`read_mcp_resource`（读内容）与任何别的服务器的调用照旧越界。
 */
export const CODEX_SEALED_BUILTIN_SERVER = 'codex'
export const CODEX_SEALED_ALLOWED_BUILTIN_TOOLS: ReadonlySet<string> = new Set(['list_mcp_resources', 'list_mcp_resource_templates'])

/**
 * 封闭形态的 `thread/start` 参数（DQ-013 三层中的前两层）：
 * ① 权限配置白名单——只放行 `:minimal`、CLI 安装目录与空临时 cwd，其余路径不挂载，网络默认关；**不给 `sandbox`**
 *    （`read-only` 挡写不挡读，C5）；② 按 `config/read` 的实际清单逐个禁用 MCP 服务器（`mcp_servers = {}` 覆盖不掉，C6a）、
 *    功能开关全关、`web_search: 'disabled'`。`ephemeral: true`：不落盘、不进接管（DQ-014）。
 */
export function sealedThreadStartParams(input: {
  readonly cwd: string
  readonly installDir: string
  readonly userMcpServers: readonly string[]
  readonly dynamicTools: readonly HostToolSpec[]
  readonly model?: string
}): Record<string, unknown> {
  return {
    cwd: input.cwd,
    ephemeral: true,
    approvalPolicy: 'never',
    ...(input.model === undefined ? {} : { model: input.model }),
    dynamicTools: input.dynamicTools.map(t => ({ type: 'function', name: t.name, description: t.description, inputSchema: t.inputSchema })),
    config: {
      default_permissions: 'orkest_sealed',
      permissions: { orkest_sealed: { filesystem: { ':minimal': 'read', [input.installDir]: 'read', [input.cwd]: 'read' } } },
      features: { ...CODEX_SEALED_FEATURES_OFF },
      web_search: 'disabled',
      mcp_servers: Object.fromEntries(input.userMcpServers.map(name => [name, { enabled: false }])),
    },
  }
}
