/**
 * OpenCode 库里已保存的「总是允许」（F040-CODE-027 / FR-012，design §4「已保存的总是允许」）。
 *
 * 2.1.1 与 1.18.34 的库同构：`permission(id, project_id, action, resource, time_created, time_updated)`，没有 effect 列、每行都是 allow；
 * OpenCode 把它们追加在全部配置规则之后，审批注入压不过。1.18.34 的二进制里同样有「总是允许 → 写这张表」的代码，确认不了
 * 1.x 不落盘，所以两个大版本同样查。
 *
 * - 库**只经 {@link openReadOnly} 以只读方式打开**（不写、不建库、不加写锁；WAL 下读者不挡写者），读完即关。
 *   `node:sqlite` 按需 import：Node 22 上该进程第一次拉起 OpenCode 成员时打印一行 `ExperimentalWarning: SQLite is an experimental feature`（每进程一次，Node 24 不打印），属预期。
 * - 工作目录 → project 只看库里 OpenCode **自己记下的目录**：版本库根（向上找 `.git` / `.hg`；没有即工作目录本身）等于某个
 *   `project.worktree` 或 `project_directory.directory`。不重算 OpenCode 的 project id（2.1.1 依次用远端 URL 哈希、缓存、根提交、
 *   目录哈希）：没记过这个目录即「未知」——成员首次拉起后 OpenCode 会记下它，此后可查。
 * - 只保留影响 Orkest 审批的动作（shell / edit / webfetch / subagent / execute / `orkest_*`，旧名按别名归并）。
 * - 读不出（库文件读不了、表或列不对、查询出错）即「未知」，不抛错；库文件不存在 = OpenCode 还没建库，没有已保存的规则。
 */

import { access, lstat, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'

import type { ApprovalTier, ExecutorEventDraft, SavedAllowRule, SavedAllowRules } from '@qiaozhi/orkest-contracts'
import { ExecutorServiceError, SAVED_ALLOW_RULES_MAX, savedAllowRulesEvent, savedAllowRulesRejection } from '@qiaozhi/orkest-contracts'

import { aliasOf } from './v2/effective-rules.ts'
import { clearCommandsOf } from './saved-rules-clear.ts'

/** 只读查询的最小面。 */
export interface ReadOnlyDb {
  all(sql: string, ...params: string[]): ReadonlyArray<Record<string, unknown>>
  close(): void
}

/** 打开 OpenCode 库：**唯一**的打开入口，固定 `readOnly: true`（结构断言守护，见 `saved-rules.test.ts`）。 */
export async function openReadOnly(path: string): Promise<ReadOnlyDb> {
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(path, { readOnly: true, timeout: 1000 })
  return {
    all: (sql, ...params) => db.prepare(sql).all(...params) as ReadonlyArray<Record<string, unknown>>,
    close: () => { db.close() },
  }
}

const MANAGED_ACTIONS = new Set(['shell', 'edit', 'webfetch', 'subagent', 'execute'])
const managed = (action: string): boolean => MANAGED_ACTIONS.has(aliasOf(action)) || action.startsWith('orkest_')

/**
 * 成员进程会用的库路径（照 OpenCode：`OPENCODE_DB` 绝对路径原样、相对路径落在数据目录下；否则数据目录下的 `opencode.db`——
 * 已验证范围都是正式通道构建，不用通道名库）。`:memory:` → undefined（不落盘）。
 * @param env - 成员进程看到的环境（宿主 env 叠调用方 env）。
 */
export function opencodeDbPath(env: Readonly<Record<string, string | undefined>>, home: string): string | undefined {
  const xdg = env['XDG_DATA_HOME']
  const dataDir = join(xdg !== undefined && isAbsolute(xdg) ? xdg : join(home, '.local', 'share'), 'opencode')
  const named = env['OPENCODE_DB']
  if (named === ':memory:') return undefined
  if (named !== undefined && named !== '') return isAbsolute(named) ? named : resolve(dataDir, named)
  return join(dataDir, 'opencode.db')
}

/** 版本库根：从工作目录（真实路径）向上找第一个含 `.git` / `.hg` 的目录；没有即工作目录本身。 */
export async function projectRootOf(workspace: string): Promise<string> {
  const start = await realpath(workspace).catch(() => resolve(workspace))
  for (let dir = start; ; dir = dirname(dir)) {
    for (const marker of ['.git', '.hg']) if (await lstat(join(dir, marker)).then(() => true, () => false)) return dir
    if (dirname(dir) === dir) return start
  }
}

/**
 * 查该工作目录所属 project 已保存的允许规则。
 * @param input.env - 成员进程看到的环境（定位库）。
 * @param input.open - 打开库（测试注入；缺省 {@link openReadOnly}）。
 */
export async function readSavedAllowRules(input: { readonly workspace: string; readonly env: Readonly<Record<string, string | undefined>>; readonly home: string; readonly open?: (path: string) => Promise<ReadOnlyDb> }): Promise<SavedAllowRules> {
  const path = opencodeDbPath(input.env, input.home)
  if (path === undefined) return { status: 'none' }
  if (!(await access(path).then(() => true, () => false))) return { status: 'none' }
  const root = await projectRootOf(input.workspace)
  let db: ReadOnlyDb | undefined
  try {
    db = await (input.open ?? openReadOnly)(path)
    const ids = new Set([
      ...db.all('SELECT id FROM project WHERE worktree = ?', root),
      ...db.all('SELECT project_id AS id FROM project_directory WHERE directory = ?', root),
    ].map(row => row['id']).filter((id): id is string => typeof id === 'string'))
    if (ids.size === 0) return { status: 'unknown', reason: `OpenCode 还没记录过目录 ${root}，无法确定它对应的项目` }
    const rules: SavedAllowRule[] = []
    for (const id of [...ids].sort()) {
      for (const row of db.all('SELECT id, action, resource FROM permission WHERE project_id = ? ORDER BY time_created, id', id)) {
        const { id: ruleId, action, resource } = row
        if (typeof action !== 'string' || typeof resource !== 'string') return { status: 'unknown', reason: 'OpenCode 库的 permission 表形状不符（action / resource 不是文本）' }
        if (!managed(action)) continue
        const at = rules.findIndex(r => r.action === action && r.resource === resource)
        const ids = typeof ruleId === 'string' ? [ruleId] : []
        if (at < 0) rules.push({ action, resource, ids })
        else rules[at] = { action, resource, ids: [...(rules[at]?.ids ?? []), ...ids] }
      }
    }
    return rules.length === 0 ? { status: 'none' } : { status: 'found', rules: rules.slice(0, SAVED_ALLOW_RULES_MAX) }
  } catch (error) {
    return { status: 'unknown', reason: `读不出 OpenCode 库：${error instanceof Error ? error.message : String(error)}` }
  } finally {
    try { db?.close() } catch { /* 已关闭 */ }
  }
}

/** 严格档遇到已保存的允许规则：执行器不可用（结构化失败，原因列出规则与清除命令）。 */
export const savedRulesUnavailable = (rules: readonly SavedAllowRule[], major?: number): ExecutorServiceError => new ExecutorServiceError({ code: 'protocol', message: savedAllowRulesRejection(rules, clearCommandsOf(rules, major)) })

/**
 * 拉起前查一次（严格档有规则即抛，不拉起），返回每轮发出 prompt 之前的检查：每轮重查（规则随时可能被保存），
 * 结论作为事件记到本轮执行上；本轮档位（续派带的；不带即拉起档）为严格且有规则即抛，本轮不发。
 */
export async function savedRulesGate(input: { readonly workspace: string; readonly env: Readonly<Record<string, string | undefined>>; readonly home: string; readonly tier: ApprovalTier | undefined; readonly open?: (path: string) => Promise<ReadOnlyDb>; readonly major?: () => Promise<number | undefined> }): Promise<(tier: ApprovalTier | undefined) => Promise<ExecutorEventDraft>> {
  const reject = async (rules: readonly SavedAllowRule[]): Promise<never> => { throw savedRulesUnavailable(rules, await input.major?.().catch(() => undefined)) }
  const atLaunch = await readSavedAllowRules(input)
  if (input.tier === 'strict' && atLaunch.status === 'found') await reject(atLaunch.rules)
  return async tier => {
    const result = await readSavedAllowRules(input)
    if ((tier ?? input.tier) === 'strict' && result.status === 'found') await reject(result.rules)
    return savedAllowRulesEvent(result)
  }
}
