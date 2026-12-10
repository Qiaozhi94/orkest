/**
 * 登录态与模型（F007 FR-009）：只跑 CLI 自身的只读命令，不读、不复制凭据文件（静默失效第 9 条）。
 */

import type { AuthState, CatalogState } from '@qiaozhi/orkest-contracts'

/** `opencode auth list`（只读）。 */
export const AUTH_LIST_ARGS = ['auth', 'list'] as const
/** `opencode models`（只读；T005 实测与 `session/new` 的 configOptions 模型清单一致，73 = 73）。 */
export const MODELS_ARGS = ['models'] as const
export const ACCOUNT_TIMEOUT_MS = 20_000
export const MODELS_CACHE_MS = 10 * 60_000

/** 额度口径：OpenCode 没有只读额度接口，拿不到就是 unknown，不猜（rate_limits = false）。 */
/** F040 FR-011 / AC-016：2.x 成员关闭了 Code Mode（MCP 唯一通道），用户自己配的 MCP 不可用（组合菜单该组下一行）。 */
export const USER_MCP_NOTE_V2 = 'OpenCode 2.x 成员关闭了 Code Mode，用户 MCP 不可用'

export const RATE_LIMITS_NOTE = 'OpenCode 没有只读额度接口：探测阶段拿不到额度窗口，rate_limits 置 false（拿不到就是 unknown，不猜）；OpenCode 组合不产生 pause_until_quota'

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;]*m/gu

/** 2.2 起无凭据时的输出（BUG-20261110002）。 */
const V22_NONE = /^\s*No authenticated integrations\s*$/mu
/** 2.2 起每个凭据一行「<名称>  <类型>  stored」（BUG-20261110002，opencode 2.2.5 实测）。 */
const V22_ROW = /^\s*\S.*?\s{2,}(\S.*?)\s{2,}stored\s*$/gmu

/**
 * 解析 `auth list`，两种格式：
 * - 2.1 及以前：末行「└  N credentials」；N = 0 → 未登录；
 * - 2.2 起：表格行「<名称>  <类型>  stored」，无凭据时「No authenticated integrations」。
 * 都认不出 → undefined（不假装已登录）。
 */
export function parseAuthList(raw: string): AuthState | undefined {
  const text = raw.replace(ANSI, '')
  const match = /(\d+)\s+credentials?/u.exec(text)
  if (match !== null) {
    const count = Number(match[1])
    const apiOnly = count > 0 && /\bapi\b/u.test(text) && !/\boauth\b/u.test(text)
    return { mode: apiOnly ? 'api_key' : 'cli_login', state: count > 0 ? 'signed_in' : 'signed_out' }
  }
  if (V22_NONE.test(text)) return { mode: 'cli_login', state: 'signed_out' }
  const kinds = [...text.matchAll(V22_ROW)].map(m => m[1]!.trim().toLowerCase())
  if (kinds.length === 0) return undefined
  return { mode: kinds.every(k => k === 'api key') ? 'api_key' : 'cli_login', state: 'signed_in' }
}

/** 解析 `opencode models`：每行一个 `provider/model`。 */
export function parseModels(lines: readonly string[]): readonly string[] | undefined {
  const models = lines.map(l => l.replace(ANSI, '').trim()).filter(l => /^[^\s/]+\/\S+$/u.test(l))
  return models.length > 0 ? models : undefined
}

/** 一次模型目录查询的结论（`OpencodeProfile` 的 `opencode models` 读取）。 */
export interface ModelsResult {
  readonly models?: readonly string[]
  readonly catalog: CatalogState
}
