/**
 * F015 T032 — 快照对象库占用日志（spec Q-001：v0.1 不自动清理，占用记日志可查；界面展示随 F014）。
 *
 * 宿主启动时记一条、此后每 {@link USAGE_LOG_EVERY} 次快照记一条：各仓库目录（`<root>/<repo_key>`）的字节数与合计。
 * 只记仓库标识与字节数，不记文件名与正文；统计失败按 0 记，不抛错（不影响派工）。
 */
import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'

export const USAGE_LOG_EVERY = 50

export interface StoreUsageLog {
  /** 启动时记一条。 */
  start(): Promise<void>
  /** 每拍完一次快照调用；满 {@link USAGE_LOG_EVERY} 次记一条（异步，不阻塞调用方）。 */
  tick(): void
  idle(): Promise<void>
}

async function sizeOf(path: string): Promise<number> {
  const st = await lstat(path).catch(() => undefined)
  if (st === undefined) return 0
  if (!st.isDirectory()) return st.size
  const names = await readdir(path).catch(() => [] as string[])
  let total = 0
  for (const name of names) total += await sizeOf(join(path, name))
  return total
}

/**
 * F014 T019（spec FR-003）：运行时工作面显示的占用。目录还不存在（一次快照都没拍）是 0；其余读取失败 → `undefined`（「读不出」，不是 0）。
 * @param root - 快照对象库根目录。
 */
export async function readStoreBytes(root: string): Promise<number | undefined> {
  const walk = async (path: string): Promise<number> => {
    const st = await lstat(path)
    if (!st.isDirectory()) return st.size
    let total = 0
    for (const name of await readdir(path)) total += await walk(join(path, name))
    return total
  }
  try {
    return await walk(root)
  } catch (error) {
    return (error as { code?: unknown }).code === 'ENOENT' && await lstat(root).then(() => false, () => true) ? 0 : undefined
  }
}

export function createStoreUsageLog(opts: { readonly root: string; readonly log: (line: string) => void }): StoreUsageLog {
  let count = 0
  let pending: Promise<void> = Promise.resolve()
  const report = async (): Promise<void> => {
    const repos = await readdir(opts.root).catch(() => [] as string[])
    const parts: string[] = []
    let total = 0
    for (const repo of repos.sort()) {
      const bytes = await sizeOf(join(opts.root, repo))
      total += bytes
      parts.push(`${repo}=${bytes}B`)
    }
    opts.log(`[orkest] 工作区快照对象库占用：合计 ${total}B${parts.length === 0 ? '' : `（${parts.join('，')}）`}；v0.1 不自动清理，目录 ${opts.root}`)
  }
  return {
    start: () => report().catch(() => undefined),
    tick() {
      count++
      if (count % USAGE_LOG_EVERY === 0) pending = pending.then(report).catch(() => undefined)
    },
    idle: () => pending,
  }
}
