/**
 * 成员进程隔离（F008 FR-012 / CLAUDE.md 静默失效第 16 条 / ADR-0012 同类）。
 *
 * 关掉 zcode 成员读取或接收其它会话内容的全部已知通道，隔离项**最后合并**、调用方去不掉：
 * - `toolDenylist`：`ReadSessionContext`（免审批读本机任意会话）与 `Cron*`（在 Dispatch 之外自行跑轮次）；
 *   `session/create` / `session/resume` / 每一次 `session/send` 都带，与调用方的 denylist 取并集；
 * - `ZCODE_MESSAGE_ENABLED=0`：关文件信箱（`"1"` / `"true"` 时外部写入的内容会注入在飞轮次）；
 * - `ZCODE_SESSION_DB_PATH=<每个成员进程一个全新的私有库>`：成员会话不进用户默认库，成员也看不到用户会话。
 *   拉起后、首个 `session/create` 前确认该文件已出现（门前探针 Q14B 的正向信号），未出现即 `protocol` 失败。
 * 记忆开关在偏好应答里（`preferences.ts`）。唯一不设私有库的进程是只读探测进程，由 `transport.ts` 的只读客户端在类型上保证。
 *
 * 私有库的存在性核验用本机 fs：v0.1 只有本机 runner（远程 runner 时须改为经 runner 核验，design §3「仅本机」）。
 */

import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'

/** 成员一律 deny 的工具（包内常量；调用方只能追加，不能去掉）。 */
export const ZCODE_DENIED_TOOLS: readonly string[] = Object.freeze(['ReadSessionContext', 'CronCreate', 'CronUpdate', 'CronDelete', 'CronList'])

/** 跨会话读取的工具名：运行期出现即隔离失效（`protocol` 并结束进程组）。 */
export const READ_SESSION_TOOL = 'ReadSessionContext'

export const MESSAGE_ENABLED_ENV = 'ZCODE_MESSAGE_ENABLED'
export const SESSION_DB_PATH_ENV = 'ZCODE_SESSION_DB_PATH'

/** 私有库出现的等待上限（Q14B：设了变量的进程一拉起文件即创建）。 */
export const PRIVATE_DB_WAIT_MS = 5_000
/** 启动时清理多久以前的残留库（崩溃留下的保留以便排查）。 */
export const PRIVATE_DB_RETENTION_MS = 7 * 24 * 60 * 60 * 1000
/** 私有库文件的后缀（清理只认它，不碰目录里别的东西）。 */
export const PRIVATE_DB_SUFFIX = '.zcode-session.db'

/** denylist 并集：隔离项在前、调用方追加在后，去重；调用方无法去掉任何隔离项。 */
export function mergeDenylist(caller?: readonly string[]): string[] {
  return [...new Set([...ZCODE_DENIED_TOOLS, ...(caller ?? [])])]
}

/**
 * 成员进程环境：调用方各层在前，隔离项**最后**合并。
 * @param privateDbPath - 本进程的私有库（{@link privateDbPathFor} 给出的新路径）。
 * @param layers - 依优先级从低到高的调用方环境。
 */
export function withZcodeIsolation(privateDbPath: string, ...layers: ReadonlyArray<Readonly<Record<string, string>> | undefined>): Record<string, string> {
  const merged = Object.assign({}, ...layers) as Record<string, string>
  return { ...merged, [MESSAGE_ENABLED_ENV]: '0', [SESSION_DB_PATH_ENV]: privateDbPath }
}

/** 本插件实例的标识：与进程序号一起保证文件名跨重启、跨 profile 实例都不复用。 */
export function newInstanceTag(): string {
  return `${String(process.pid)}-${randomBytes(4).toString('hex')}`
}

/**
 * 每个成员进程一个新的私有库路径（不复用）。
 * @param root - 私有库目录（插件配置 `sessionDbRoot`）。
 * @param runtimeId - runner 的运行时 id。
 * @param instanceTag - {@link newInstanceTag}。
 * @param seq - 本实例内的进程序号（单调递增）。
 */
export function privateDbPathFor(root: string, runtimeId: string, instanceTag: string, seq: number): string {
  return join(root, `${runtimeId}-${instanceTag}-${String(seq)}${PRIVATE_DB_SUFFIX}`)
}

/** 私有库目录：不存在即建（0700：库里是成员的完整会话历史）。 */
export async function ensurePrivateDbRoot(root: string): Promise<void> {
  await mkdir(root, { recursive: true, mode: 0o700 })
}

/**
 * 正向核验：拉起后、首个 `session/create` 之前该文件已出现；超时即抛（调用方以 `protocol` 结算并结束进程组）。
 * @param exited - 进程退出时 settle（不再等）。
 */
export async function awaitPrivateDb(path: string, options: { readonly timeoutMs?: number; readonly pollMs?: number; readonly exited?: Promise<unknown>; readonly exists?: (path: string) => boolean } = {}): Promise<void> {
  const exists = options.exists ?? existsSync
  const deadline = Date.now() + (options.timeoutMs ?? PRIVATE_DB_WAIT_MS)
  let gone = false
  void options.exited?.then(() => { gone = true }, () => { gone = true })
  for (;;) {
    if (exists(path)) return
    if (gone) throw new Error(`zcode 进程在私有会话库出现之前退出（${SESSION_DB_PATH_ENV}=${path}）`)
    if (Date.now() >= deadline) throw new Error(`私有会话库未生效：拉起 ${String(options.timeoutMs ?? PRIVATE_DB_WAIT_MS)}ms 后 ${path} 仍不存在（${SESSION_DB_PATH_ENV} 可能被顶掉或上游改名），隔离项失效`)
    await new Promise(resolve => setTimeout(resolve, options.pollMs ?? 50))
  }
}

/** 正常释放：删掉该进程的私有库（含 SQLite 的 `-wal` / `-shm` 旁文件）。 */
export async function removePrivateDb(path: string): Promise<void> {
  await Promise.all(['', '-wal', '-shm', '-journal'].map(ext => rm(`${path}${ext}`, { force: true }).catch(() => undefined)))
}

/**
 * 插件启动时清理残留：只删本插件命名的库文件里 mtime 早于保留期的，跳过仍被本实例活着的进程使用的。
 * @returns 删掉的文件名。
 */
export async function sweepPrivateDbs(root: string, options: { readonly now?: number; readonly retentionMs?: number; readonly live?: ReadonlySet<string> } = {}): Promise<string[]> {
  let names: string[]
  try {
    names = await readdir(root)
  } catch {
    return []
  }
  const now = options.now ?? Date.now()
  const retention = options.retentionMs ?? PRIVATE_DB_RETENTION_MS
  // 按主库分组、取组内最新 mtime（F008-CODE-008）：WAL 模式下活着的库只写 -wal，主库 mtime 可能停在很久以前；
  // 逐文件判断会删掉别的实例仍在用的主库。整组都过期才删。
  const groups = new Map<string, { files: string[]; latest: number }>()
  for (const name of names) {
    const base = baseOf(name)
    if (base === undefined || options.live?.has(join(root, base)) === true) continue
    try {
      const info = await stat(join(root, name))
      const group = groups.get(base) ?? { files: [], latest: 0 }
      group.files.push(name)
      group.latest = Math.max(group.latest, info.mtimeMs)
      groups.set(base, group)
    } catch {
      /* 并发删除或读不到：跳过 */
    }
  }
  const removed: string[] = []
  for (const { files, latest } of groups.values()) {
    if (now - latest < retention) continue
    for (const name of files) {
      try {
        await rm(join(root, name), { force: true })
        removed.push(name)
      } catch {
        /* 并发删除：跳过 */
      }
    }
  }
  return removed
}

/** 库文件（含旁文件）对应的主库名；不是本插件命名的文件返回 undefined。 */
function baseOf(name: string): string | undefined {
  for (const ext of ['', '-wal', '-shm', '-journal']) {
    if (name.endsWith(`${PRIVATE_DB_SUFFIX}${ext}`)) return name.slice(0, name.length - ext.length)
  }
  return undefined
}

/** 运行期核验：工具名是跨会话读取即返回失败原因。 */
export function isolationBreachOf(toolName: unknown): string | undefined {
  if (toolName !== READ_SESSION_TOOL) return undefined
  return `zcode 成员调用了被隔离的 ${READ_SESSION_TOOL}（toolDenylist 应已关掉它，可能被上游改名或未生效）：隔离项失效，结束成员进程`
}
