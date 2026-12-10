/**
 * F014 T014（spec FR-015 / NFR-005；design §5「pid 与内存读数」）——按成员标记读进程内存。
 *
 * Linux：扫 `/proc/<pid>/environ`（只读，读不了的条目跳过），带该标记的**全部**进程——含继承了标记的子孙（bash、MCP 服务器、
 * OpenCode 2.x 私有子服务）——的 `VmRSS` 直接求和，不下行取进程树：子孙本就属于这个成员，下行反而会漏掉被 init 收养的进程
 *（探针 T001）。清空了环境的子孙如实不计（不估）。一个都没找到即「读不出」（`undefined`，不是 0）。
 *
 * Windows 经 `process-memory-windows.ts` 读环境块里的成员标记（探针 T003）；其它平台与任何失败一律读不出
 *（spec Q-003 补充裁决：对不上或不唯一就读不出，绝不认错进程）。`/proc` 读的是宿主本机，成员经远程 provider 拉起时同样读不出。
 * @module @qiaozhi/orkest-executor-shared/process-memory
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { MEMBER_MARK_ENV, type MemberMarks } from './member-mark.ts'
import type { WindowsMemoryReader } from './process-memory-windows.ts'

/** 读数复用时长（一次全量扫描 2.5–7 ms，探针 T001）。 */
export const MEMORY_CACHE_MS = 30_000

export interface MemoryReadOptions {
  readonly procRoot?: string
  readonly platform?: NodeJS.Platform
}

/**
 * 带该标记的全部进程的常驻内存之和（字节）。
 * @returns 读不出（非 Linux、`/proc` 不可读、一个都没找到）时为 `undefined`。
 */
export function readMarkedRssBytes(mark: string, options: MemoryReadOptions = {}): number | undefined {
  if ((options.platform ?? process.platform) !== 'linux') return undefined
  const root = options.procRoot ?? '/proc'
  const needle = `${MEMBER_MARK_ENV}=${mark}`
  let names: string[]
  try { names = readdirSync(root) } catch { return undefined }
  let total = 0
  let found = 0
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue
    let environ: string
    try { environ = readFileSync(join(root, name, 'environ'), 'latin1') } catch { continue }
    if (!environ.split('\0').includes(needle)) continue
    found += 1
    total += vmRssKb(join(root, name, 'status')) * 1024
  }
  return found === 0 ? undefined : total
}

function vmRssKb(statusFile: string): number {
  try {
    const m = /^VmRSS:\s*(\d+)\s*kB/m.exec(readFileSync(statusFile, 'utf8'))
    return m === null ? 0 : Number(m[1])
  } catch {
    return 0 // 进程刚退出：按 0 计，不让一次竞态把整个成员读成「读不出」
  }
}

/** 按会话读内存，30 秒缓存。 */
export class MemberMemory {
  readonly #marks: MemberMarks
  readonly #options: MemoryReadOptions & { readonly now?: () => number; readonly windows?: WindowsMemoryReader }
  readonly #cache = new Map<string, { readonly at: number; readonly mark: string; readonly bytes: number | undefined }>()

  constructor(marks: MemberMarks, options: MemoryReadOptions & { readonly now?: () => number; readonly windows?: WindowsMemoryReader } = {}) {
    this.#marks = marks
    this.#options = options
  }

  rssOf(sessionId: string): number | undefined {
    const mark = this.#marks.markOf(sessionId)
    if (mark === undefined) return undefined
    if ((this.#options.platform ?? process.platform) === 'win32') return this.#options.windows?.read(mark)
    const now = (this.#options.now ?? Date.now)()
    const hit = this.#cache.get(sessionId)
    if (hit !== undefined && hit.mark === mark && now - hit.at < MEMORY_CACHE_MS) return hit.bytes
    const bytes = readMarkedRssBytes(mark, this.#options)
    this.#cache.set(sessionId, { at: now, mark, bytes })
    return bytes
  }
}
