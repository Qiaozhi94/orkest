/**
 * 本机 `permissions.allow` 的影响（FR-008 / US-004.3 / NFR-003）。
 *
 * 事实：`--permission-mode default` 下，被 `~/.claude/settings.json` 的 `permissions.allow`
 * 命中的工具由 CLI **直接放行**，`can_use_tool` 永不出现（ADR-0009 §5）。这会让「审批已转交」
 * 变成假阳性，所以它必须可见——`approvals_active` 的判定与原因就以此为依据。
 *
 * 边界：**只读该文件的权限段**（`permissions.allow`）。同一文件里可能有 `env` 等字段，
 * 一律不取、不进任何返回结构、不进日志。
 */

import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** 用户级 settings 的相对路径（项目级 `.claude/settings.json` 不在本判定口径内）。 */
export const SETTINGS_RELATIVE_PATH = join('.claude', 'settings.json')

/**
 * 「会触发审批」的工具集合（与 `approvalKindForTool` 的映射同源）。
 *
 * 只读工具（Read / Glob / Grep / TodoWrite 等）在 `default` 模式下本就不问，纳入判定会把
 * `approvals_active` 算错，故不在此列。
 */
export const PROMPTABLE_TOOLS = [
  'Bash',
  'Write',
  'Edit',
  'MultiEdit',
  'NotebookEdit',
  'WebFetch',
  'WebSearch',
] as const

/** 读到的 allow 面（`error` 非空表示读不出来——按「未命中」处理，不得当成「已覆盖」）。 */
export interface AllowSurface {
  readonly path: string
  readonly read: boolean
  readonly entries: readonly string[]
  /** 被放行（不经审批）的会触发审批的工具。 */
  readonly covered: readonly string[]
  /** 仍会请求审批的工具。 */
  readonly uncovered: readonly string[]
  readonly error?: string
}

/** 一条 allow 条目是否覆盖某个工具（精确名、`*`、或 `Tool(...)` 形态）。 */
export function entryCoversTool(entry: string, tool: string): boolean {
  const trimmed = entry.trim()
  if (trimmed === '*' || trimmed === tool) return true
  return trimmed.startsWith(`${tool}(`)
}

/** 读 `~/.claude/settings.json` 的权限段（只取 `permissions.allow`）。 */
export function readAllowSurface(home: string = homedir()): AllowSurface {
  const path = join(home, SETTINGS_RELATIVE_PATH)
  let raw: string
  try {
    raw = readFileSync(path, 'utf8')
  } catch (error) {
    return {
      path,
      read: false,
      entries: [],
      covered: [],
      uncovered: [...PROMPTABLE_TOOLS],
      error: error instanceof Error ? error.message : String(error),
    }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    return {
      path,
      read: false,
      entries: [],
      covered: [],
      uncovered: [...PROMPTABLE_TOOLS],
      error: `settings.json 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`,
    }
  }

  // 只取权限段；同文件里的其它字段（可能含 env）不读、不落任何结构。
  const allow = (parsed as { permissions?: { allow?: unknown } } | null)?.permissions?.allow
  const entries = Array.isArray(allow) ? allow.filter((item): item is string => typeof item === 'string') : []
  const covered = PROMPTABLE_TOOLS.filter(tool => entries.some(entry => entryCoversTool(entry, tool)))
  const uncovered = PROMPTABLE_TOOLS.filter(tool => !covered.includes(tool))
  return { path, read: true, entries, covered, uncovered }
}

/** 会触发审批的工具是否**全部**被本机 allow 覆盖（全部覆盖 ⇒ 本机不会产生审批请求）。 */
export function coversAllPromptableTools(surface: AllowSurface): boolean {
  return surface.covered.length === PROMPTABLE_TOOLS.length
}

/** 可读说明：命中哪些工具、哪些仍会问、依据是哪条本机配置。 */
export function describeAllowSurface(surface: AllowSurface): string {
  // 工具集合是本适配器声明的最小模型（CLI 没有离线枚举工具的命令），必须写明，
  // 否则「未命中」会被读成「绝不会有审批」。
  const model = `会触发审批的工具集合取本适配器声明的最小集（${PROMPTABLE_TOOLS.join('/')}；CLI 未提供离线枚举工具的命令）`
  if (!surface.read) {
    return `本机 ${surface.path} 不可读（${surface.error ?? '未知原因'}）：无法判断哪些工具不经审批，按「未命中」处理；${model}`
  }
  if (surface.entries.length === 0) {
    return `本机 ${surface.path} 的 permissions.allow 为空：${model}，这些工具仍会请求审批`
  }
  if (surface.covered.length === 0) {
    return `本机 ${surface.path} 的 permissions.allow（${surface.entries.length} 条）未命中任何会触发审批的工具：${model}`
  }
  if (surface.uncovered.length === 0) {
    return `本机 ${surface.path} 的 permissions.allow（${surface.entries.join('、')}）覆盖了全部会触发审批的工具（${surface.covered.join('、')}）：这些工具一律不经审批，can_use_tool 不会出现；${model}`
  }
  return `本机 ${surface.path} 的 permissions.allow（${surface.entries.join('、')}）命中 ${surface.covered.join('、')}：这些工具不经审批直接放行，can_use_tool 不会出现；未被命中的 ${surface.uncovered.join('、')} 仍会请求审批；${model}`
}
