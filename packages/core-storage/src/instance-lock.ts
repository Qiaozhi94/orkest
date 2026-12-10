/**
 * F033 T034（`FR-011`，design §2「实例锁」）— Orkest 级实例锁：同一数据根只允许一个 Orkest 实例动用数据。
 *
 * - 锁文件以「写临时文件 → `link` 到锁路径」原子创建（`link` 撞上已存在即 EEXIST），内容 `{ pid, startTime, hostname, token }`，
 *   读到的永远是完整内容；`startTime` 取 `/proc/<pid>/stat` 第 22 列，非 Linux 缺省为空。
 * - 已存在则判定：pid 是本进程且 token 是本进程签发的 → 视为本进程的锁，原子改写为新 token 后沿用（配置重载与 HMR 都是先 dispose 再 apply）；
 *   pid 存活且启动时间与主机名都一致 → 拒绝 `instance_locked`；其余（pid 已死、pid 被复用、主机名不符、内容坏掉）按残留回收后重试一次。
 * - `release()` 可等待，删除前核对 token：只删自己的锁。
 * - 文件系统的其它错误（目录不可写等）直接抛出、带路径与原因：由调用方结算为启动失败，不得静默放行。
 * - 路径为空 = 不设锁（单测与旅程没有 ProfileContext）。
 *
 * 锁文件不是记录，不含凭据。
 */
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { link, mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { hostname as osHostname } from 'node:os'

/** 判定所需的进程事实（可注入：测试在一个进程里模拟「另一个进程」）。 */
export interface LockFacts {
  readonly pid: number
  readonly hostname: string
  isAlive(pid: number): boolean
  startTimeOf(pid: number): string | undefined
  /** 本进程签发过的 token（同进程重载据此认出自己的锁）。 */
  readonly tokens: Set<string>
}

export type AcquireResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: 'instance_locked'; readonly pid: number; readonly path: string; readonly message: string }

export interface InstanceLock {
  /** 锁文件路径；`undefined` = 不设锁。 */
  readonly path: string | undefined
  /** 本实例当前是否持有锁（不设锁时恒为 true）。 */
  readonly held: boolean
  /** 取锁：幂等、并发合流；拒绝以返回值结算，文件系统异常抛错。 */
  acquire(): Promise<AcquireResult>
  /** 释放（可等待；只删 token 与自己一致的锁）。 */
  release(): Promise<void>
}

interface LockOwner {
  readonly pid: number
  readonly startTime?: string
  readonly hostname: string
  readonly token: string
}

/** 进程级的 token 登记：HMR 会重新求值模块，挂在 globalThis 上才跨装载存活。 */
const TOKENS_KEY = Symbol.for('@qiaozhi/orkest-core-storage/instance-lock-tokens')

function processTokens(): Set<string> {
  const g = globalThis as unknown as Record<symbol, Set<string> | undefined>
  return (g[TOKENS_KEY] ??= new Set<string>())
}

/** Linux：`/proc/<pid>/stat` 第 22 列（进程启动时刻，单位 jiffies）；读不到返回 undefined。 */
export function startTimeOfPid(pid: number): string | undefined {
  if (process.platform !== 'linux') return undefined
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
    // 第 2 列 comm 带括号且可能含空格：从最后一个 ')' 之后切，第 3 列起算，第 22 列即下标 19。
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
    const value = fields[19]
    return value !== undefined && /^\d+$/.test(value) ? value : undefined
  } catch {
    return undefined
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function realFacts(): LockFacts {
  return { pid: process.pid, hostname: osHostname(), isAlive, startTimeOf: startTimeOfPid, tokens: processTokens() }
}

function parseOwner(text: string): LockOwner | undefined {
  try {
    const v = JSON.parse(text) as Partial<LockOwner>
    if (typeof v.pid !== 'number' || typeof v.hostname !== 'string' || typeof v.token !== 'string') return undefined
    return { pid: v.pid, hostname: v.hostname, token: v.token, ...(typeof v.startTime === 'string' ? { startTime: v.startTime } : {}) }
  } catch {
    return undefined
  }
}

function lockedMessage(pid: number, path: string): string {
  return `另一个 Orkest 实例（pid ${pid}，锁文件 ${path}）正在使用这份数据；确认它已退出后可删除该锁文件`
}

const describe = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** 取锁的轮数：每轮「建锁 → 读现有 → 判定 / 回收」；回收互斥忙时下一轮重来。 */
const ACQUIRE_ROUNDS = 4
/** 回收互斥：等待次数、每次间隔、持有者崩溃后多久判过期。 */
const RECLAIM_TRIES = 100
const RECLAIM_WAIT_MS = 10
const RECLAIM_STALE_MS = 10_000

/** 文件距今多久没改过（毫秒）；读不到（不存在等）返回 0，即「不算过期」。 */
const ageOf = (file: string): Promise<number> => stat(file).then(st => Date.now() - st.mtimeMs, () => 0)

/**
 * 回收过期的互斥文件（F033-CODE-049）。两个等待者同时判过期时，先删的那个随即以 wx 建出自己的新互斥，后删的若直接 unlink
 * 就删掉了这个新互斥，二者同时进临界区（ABA）。所以判过期后先以 wx 取第二级互斥 `<mutex>.gc`，持有期间**重新判一次**，仍过期才删：
 * 新建的互斥是新鲜的，不会被误删。gc 只包住一次 stat + unlink，持有者在这一瞬崩溃留下的 gc 同样按过期回收。
 * @param mutex - 互斥文件路径。
 * @param staleMs - 多久没改过算过期。
 * @returns 是否删掉了过期互斥；没删（gc 被别人持有、或复核时已不过期）时调用方须等一等再重试，否则重试转眼耗尽（BUG-20261006005 补修）。
 */
export async function reclaimStaleMutex(mutex: string, staleMs: number): Promise<boolean> {
  const gc = `${mutex}.gc`
  try {
    await writeFile(gc, '', { flag: 'wx' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST' && await ageOf(gc) > staleMs) await unlink(gc).catch(() => undefined)
    return false
  }
  try {
    if (await ageOf(mutex) <= staleMs) return false
    await unlink(mutex).catch(() => undefined)
    return true
  } finally {
    await unlink(gc).catch(() => undefined)
  }
}

export function createInstanceLock(options: { readonly path: string | undefined; readonly facts?: LockFacts }): InstanceLock {
  const path = options.path
  const facts = options.facts ?? realFacts()
  let token: string | undefined
  let acquiring: Promise<AcquireResult> | undefined

  const ownerOf = (mine: string): LockOwner => ({ pid: facts.pid, hostname: facts.hostname, token: mine, ...(facts.startTimeOf(facts.pid) === undefined ? {} : { startTime: facts.startTimeOf(facts.pid) as string }) })

  /** 原子创建：写临时文件再 link；已存在返回 false。 */
  const tryCreate = async (lockPath: string, mine: string): Promise<boolean> => {
    const tmp = `${lockPath}.${mine}.tmp`
    try {
      await writeFile(tmp, JSON.stringify(ownerOf(mine)), { flag: 'wx' })
      await link(tmp, lockPath)
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
      throw new Error(`无法创建实例锁 ${lockPath}：${describe(error)}`)
    } finally {
      await unlink(tmp).catch(() => undefined)
    }
  }

  const readOwner = async (lockPath: string): Promise<{ text: string; owner: LockOwner | undefined } | undefined> => {
    try {
      const text = await readFile(lockPath, 'utf8')
      return { text, owner: parseOwner(text) }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw new Error(`无法读取实例锁 ${lockPath}：${describe(error)}`)
    }
  }

  const liveOther = (owner: LockOwner): boolean => {
    if (owner.hostname !== facts.hostname) return false
    if (!facts.isAlive(owner.pid)) return false
    return owner.startTime === facts.startTimeOf(owner.pid)
  }

  /**
   * 回收互斥（F033 Round 4，取代 CODE-013 / 031 的「挪走→核对→放回」：放回前锁路径是空的，第三个实例能趁机建锁、原锁被吞）。
   * 不变量：**改动已存在的锁文件**（删残留、同进程沿用时改写、释放时删除）一律在 `<lock>.reclaim` 互斥里做；**新建锁**只在锁文件
   * 不存在时以 link 原子创建。互斥以 wx 创建；持有者崩溃留下的互斥按 mtime 超过 `RECLAIM_STALE_MS` 判过期，过期回收经 {@link reclaimStaleMutex}
   * 的第二级互斥复核（CODE-049）。拿不到（忙）返回 undefined。
   */
  const withReclaim = async <T>(lockPath: string, mine: string, run: () => Promise<T>): Promise<T | undefined> => {
    const mutex = `${lockPath}.reclaim`
    for (let i = 0; i < RECLAIM_TRIES; i++) {
      try {
        await writeFile(mutex, mine, { flag: 'wx' })
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw new Error(`无法取得实例锁回收互斥 ${mutex}：${describe(error)}`)
        // 删掉了过期互斥 → 立即重试 wx；否则（未过期、gc 被别人持有、复核时已被重建）都等一等，不空转耗尽重试次数
        const reclaimed = await ageOf(mutex) > RECLAIM_STALE_MS && await reclaimStaleMutex(mutex, RECLAIM_STALE_MS)
        if (!reclaimed) await new Promise(resolve => { setTimeout(resolve, RECLAIM_WAIT_MS) })
        continue
      }
      try {
        return await run()
      } finally {
        await unlink(mutex).catch(() => undefined)
      }
    }
    return undefined
  }

  const attempt = async (lockPath: string): Promise<AcquireResult> => {
    const mine = randomUUID()
    // 全新 profile 的数据根在第一次启动时还不存在（存储后端要等首个域打开才建目录）：锁在动用数据**之前**取，目录自己建。
    // 不建的话第一次启动取锁抛 ENOENT，启动 claim 被跳过且不再重试（取证时发现，CODE-002 / 004 之后取锁提前到激活期）。
    try {
      await mkdir(dirname(lockPath), { recursive: true, mode: 0o700 }) // F033-CODE-039：与上游数据目录同为 0700
    } catch (error) {
      throw new Error(`无法创建实例锁目录 ${dirname(lockPath)}：${describe(error)}`)
    }
    for (let round = 0; round < ACQUIRE_ROUNDS; round++) {
      if (await tryCreate(lockPath, mine)) {
        facts.tokens.add(mine)
        token = mine
        return { ok: true }
      }
      const found = await readOwner(lockPath)
      if (found === undefined) continue // 对方刚好释放：重试创建
      const { owner } = found
      if (owner !== undefined && owner.pid === facts.pid && facts.tokens.has(owner.token)) {
        // 同进程重载（F033-CODE-003）：在回收互斥里核对仍是那份、再原子改写成本装载的新 token——旧装载随后 release 时 token 对不上、
        // 不会删掉新装载持有的锁文件。
        const rewritten = await withReclaim(lockPath, mine, async () => {
          if ((await readOwner(lockPath))?.text !== found.text) return false
          const tmp = `${lockPath}.${mine}.tmp`
          try {
            await writeFile(tmp, JSON.stringify(ownerOf(mine)), { flag: 'wx' })
            await rename(tmp, lockPath)
          } catch (error) {
            await unlink(tmp).catch(() => undefined)
            throw new Error(`无法改写实例锁 ${lockPath}：${describe(error)}`)
          }
          return true
        })
        if (rewritten !== true) continue
        facts.tokens.add(mine)
        token = mine
        return { ok: true }
      }
      if (owner !== undefined && owner.pid !== facts.pid && liveOther(owner)) {
        return { ok: false, code: 'instance_locked', pid: owner.pid, path: lockPath, message: lockedMessage(owner.pid, lockPath) }
      }
      // 残留：在回收互斥里核对锁文件仍是刚才读到的那份才删（别人可能已回收并建了新锁），然后重试创建。
      await withReclaim(lockPath, mine, async () => {
        if ((await readOwner(lockPath))?.text === found.text) await unlink(lockPath).catch(() => undefined)
      })
    }
    const last = await readOwner(lockPath)
    const pid = last?.owner?.pid ?? -1
    return { ok: false, code: 'instance_locked', pid, path: lockPath, message: lockedMessage(pid, lockPath) }
  }

  return {
    path,
    get held() { return path === undefined || token !== undefined },
    acquire() {
      if (path === undefined || token !== undefined) return Promise.resolve({ ok: true })
      acquiring ??= attempt(path).finally(() => { acquiring = undefined })
      return acquiring
    },
    async release() {
      if (acquiring !== undefined) await acquiring.catch(() => undefined)
      const mine = token
      token = undefined
      if (path === undefined || mine === undefined) return
      // F033-CODE-031：在回收互斥里核对 token 仍是自己的才删（同进程新装载可能已改写成它的 token）。互斥忙到用完重试仍拿不到时
      // 不删——留下的锁内容是本进程签发、随即从登记表移除的 token，下次按残留回收。
      await withReclaim(path, mine, async () => {
        if ((await readOwner(path).catch(() => undefined))?.owner?.token === mine) await unlink(path).catch(() => undefined)
      }).catch(() => undefined)
      facts.tokens.delete(mine)
    },
  }
}
