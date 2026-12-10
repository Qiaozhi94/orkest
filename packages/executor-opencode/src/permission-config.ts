/**
 * 进程级审批注入与 `opencode agent list` 解析（F007 FR-004 / design §4「进程与注入」）。
 *
 * 注入写全局 **和** 每个 agent 的 `agent.<name>`（带原 mode）：只写全局会被项目 / 用户的 agent 级权限压过（P12）；
 * 只写 `permission` 不带 mode 会把内部 agent 从 primary 改成 subagent（P13 附测）。`task: deny`：成员不派子 agent
 * （裁决 #4；子 agent 的审批不经 ACP 转交，P13）。`continue_loop_on_deny`：拒绝后成员继续该轮（P3）。
 * 注入只经进程环境 `OPENCODE_CONFIG_CONTENT`，**不改写用户的 `opencode.json`**。
 */

import { ExecutorServiceError } from '@qiaozhi/orkest-contracts'

/** Orkest 管理的权限键（其余键保留用户原值）。 */
export const INJECTED_PERMISSION: Readonly<Record<string, 'ask' | 'deny'>> = Object.freeze({ bash: 'ask', edit: 'ask', webfetch: 'ask', 'orkest_*': 'ask', task: 'deny' })

/** 进程级配置的环境变量。 */
export const CONFIG_CONTENT_ENV = 'OPENCODE_CONFIG_CONTENT'

/** 一条有序权限规则（`agent list` 的输出形状）。 */
export interface PermissionRule {
  readonly permission: string
  readonly action: string
  readonly pattern: string
}

/** `agent list` 里的一个 agent。 */
export interface ListedAgent {
  readonly name: string
  readonly mode: string
  readonly rules: readonly PermissionRule[]
}

/**
 * 解析 `opencode agent list` 的输出：每个 agent 一行「名字 (mode)」（顶格），其后是它的有序规则（JSON 数组）。
 * @throws Error 输出形状不符（未承诺的上游行为变了）——调用方按 fail closed 处理，不猜。
 */
export function parseAgentList(text: string): ListedAgent[] {
  const parts = text.split(/^(\S.*) \((primary|subagent|all)\)$/mu)
  const agents: ListedAgent[] = []
  for (let index = 1; index + 2 <= parts.length; index += 3) {
    const name = parts[index]
    const mode = parts[index + 1]
    const body = parts[index + 2]
    if (name === undefined || mode === undefined || body === undefined) break
    let rules: unknown
    try {
      rules = JSON.parse(body)
    } catch (error) {
      throw new Error(`opencode agent list 里 ${name} 的规则不是合法 JSON：${error instanceof Error ? error.message : String(error)}`)
    }
    if (!Array.isArray(rules)) throw new Error(`opencode agent list 里 ${name} 的规则不是数组`)
    agents.push({ name, mode, rules: rules.map(r => ({ permission: String((r as PermissionRule).permission), action: String((r as PermissionRule).action), pattern: String((r as PermissionRule).pattern) })) })
  }
  if (agents.length === 0) throw new Error('opencode agent list 没有列出任何 agent（输出形状可能已变）')
  return agents
}

/** 注入内容：全局 + 每个列出的 agent（带原 mode）+ 拒绝后继续。 */
export function buildInjection(agents: readonly { readonly name: string; readonly mode: string }[]): Record<string, unknown> {
  return {
    permission: { ...INJECTED_PERMISSION },
    agent: Object.fromEntries(agents.map(agent => [agent.name, { mode: agent.mode, permission: { ...INJECTED_PERMISSION } }])),
    experimental: { continue_loop_on_deny: true },
  }
}

/**
 * 与环境里已有的 `OPENCODE_CONFIG_CONTENT` 深合并，注入的键优先；不丢用户已有的进程级配置。
 * @throws ExecutorServiceError `protocol` —— 已有值不是 JSON 对象（opencode 自己也读不了；不静默丢弃用户配置）。
 */
export function mergeConfigContent(existing: string | undefined, injection: Record<string, unknown>): string {
  if (existing === undefined || existing.trim().length === 0) return JSON.stringify(injection)
  let base: unknown
  try {
    base = JSON.parse(existing)
  } catch {
    throw new ExecutorServiceError({ code: 'protocol', message: `环境里的 ${CONFIG_CONTENT_ENV} 不是合法 JSON：无法在其上合并审批注入（不静默丢弃用户的进程级配置）` })
  }
  if (!isPlainObject(base)) throw new ExecutorServiceError({ code: 'protocol', message: `环境里的 ${CONFIG_CONTENT_ENV} 不是 JSON 对象：无法合并审批注入` })
  return JSON.stringify(deepMerge(base, injection))
}

function deepMerge(base: Record<string, unknown>, over: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base }
  for (const [key, value] of Object.entries(over)) {
    const current = out[key]
    out[key] = isPlainObject(current) && isPlainObject(value) ? deepMerge(current, value) : value
  }
  return out
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
