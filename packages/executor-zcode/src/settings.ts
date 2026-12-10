/**
 * 本机放行面的只读解析（F008 FR-002 `approvals_active`，同 Claude 执行器读本机 `permissions.allow` 的先例）。
 *
 * 只读 `~/.zcode/cli/config.json` 与成员工作目录下项目级 `zcode.json` / `.zcode/config.json` 的
 * `permission.allowedTools`、`permission.autoApproveHighRisk`，以及 `hooks.enabled` / `hooks.events` 的**事件名**；
 * 不写任何文件、不解析会话库、不读取也不执行 hook 脚本。`workspace/readState` 的 `settings.permission` 只给 `mode`，
 * 放行项只能从配置文件读。
 */

import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { HOOK_WARNING, LOW_RISK_NOTE, PRE_TOOL_USE_INVISIBLE } from './capabilities.ts'

/** 会触发审批的中风险工具（全部在放行项里且高风险自动放行时，等于审批全部失效）。 */
export const MEDIUM_RISK_TOOLS: readonly string[] = Object.freeze(['Bash', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'WebFetch'])

/** 会抢答审批或改写入参的钩子事件。 */
export const APPROVAL_HOOK_EVENTS: readonly string[] = Object.freeze(['PermissionRequest', 'PreToolUse'])

/** 一份配置文件里的放行面。 */
export interface ApprovalSurface {
  readonly source: string
  readonly allowedTools: readonly string[]
  readonly autoApproveHighRisk: boolean
  readonly hookEvents: readonly string[]
}

/** 放行面汇总（执行器级探测与每次执行的说明共用）。 */
export interface ApprovalsSummary {
  readonly active: boolean
  readonly reason: string
  /** 检测到会抢答审批的钩子。 */
  readonly hooks: boolean
}

/** 用户级配置文件。 */
export function userConfigPath(home: string = homedir()): string {
  return join(home, '.zcode', 'cli', 'config.json')
}

/** 项目级配置文件（成员工作目录下）。 */
export function projectConfigPaths(workspace: string): string[] {
  return [join(workspace, 'zcode.json'), join(workspace, '.zcode', 'config.json')]
}

/**
 * 解析一份配置的放行面；文件不存在返回 undefined，读不懂按「无放行项」处理并在 source 里注明。
 * @param read - 读文件（测试注入）。
 */
export function readSurface(path: string, read: (path: string) => string = p => readFileSync(p, 'utf8')): ApprovalSurface | undefined {
  let text: string
  try {
    text = read(path)
  } catch {
    return undefined
  }
  let config: { permission?: { allowedTools?: unknown; autoApproveHighRisk?: unknown }; hooks?: { enabled?: unknown; events?: unknown } }
  try {
    config = JSON.parse(text) as typeof config
  } catch {
    return { source: `${path}（无法解析）`, allowedTools: [], autoApproveHighRisk: false, hookEvents: [] }
  }
  const allowed = Array.isArray(config.permission?.allowedTools) ? config.permission.allowedTools.filter((t): t is string => typeof t === 'string') : []
  const hooksOn = config.hooks?.enabled !== false
  const events = config.hooks?.events
  const names = Array.isArray(events)
    ? events.map(e => (typeof e === 'string' ? e : typeof e === 'object' && e !== null ? (e as { event?: unknown }).event : undefined)).filter((e): e is string => typeof e === 'string')
    : typeof events === 'object' && events !== null ? Object.keys(events) : []
  return { source: path, allowedTools: allowed, autoApproveHighRisk: config.permission?.autoApproveHighRisk === true, hookEvents: hooksOn ? names : [] }
}

/**
 * 汇总放行面 → `approvals_active` 与原因。
 * 取值：放行面覆盖全部会触发审批的工具（`allowedTools` 含通配，或高风险自动放行且中风险工具全在放行项里）时为 false，其余为 true。
 */
export function summarizeSurfaces(surfaces: readonly ApprovalSurface[]): ApprovalsSummary {
  const allowed = [...new Set(surfaces.flatMap(s => s.allowedTools))]
  const autoHigh = surfaces.some(s => s.autoApproveHighRisk)
  const hooks = surfaces.some(s => s.hookEvents.some(e => APPROVAL_HOOK_EVENTS.includes(e)))
  const wildcard = allowed.some(t => t === '*' || t === '**' || t.toLowerCase() === 'all')
  const mediumCovered = MEDIUM_RISK_TOOLS.every(t => allowed.includes(t))
  const active = !(wildcard || (autoHigh && mediumCovered))
  const parts = [LOW_RISK_NOTE]
  if (allowed.length > 0) parts.push(`本机 zcode 配置放行：${allowed.join('、')}`)
  if (autoHigh) parts.push('本机开启了高风险自动放行')
  parts.push(PRE_TOOL_USE_INVISIBLE)
  if (hooks) parts.push(HOOK_WARNING)
  if (!active) parts.unshift('本机放行面覆盖了全部会触发审批的工具：审批实际不生效')
  return { active, reason: parts.join('；'), hooks }
}

/**
 * 读本机放行面并汇总。
 * @param workspace - 成员工作目录（执行器级探测时没有，只读用户级）。
 */
export function readApprovals(options: { readonly workspace?: string; readonly home?: string; readonly read?: (path: string) => string } = {}): ApprovalsSummary {
  const paths = [userConfigPath(options.home), ...(options.workspace === undefined ? [] : projectConfigPaths(options.workspace))]
  const surfaces = paths.map(p => readSurface(p, options.read)).filter((s): s is ApprovalSurface => s !== undefined)
  return summarizeSurfaces(surfaces)
}
