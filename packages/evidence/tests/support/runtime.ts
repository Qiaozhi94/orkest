/**
 * 测试支架：内存版 domain 表（与上游表同形：get / entries / put）上的 EvidenceStore 与运行时，时钟可走。
 * 「崩溃」用 {@link MemoryRuntime.failAfter} 模拟：第 n 次 put 之后的写入一律抛错。
 */
import { SerialQueue } from '../../src/queue.ts'
import type { EvidenceRuntime } from '../../src/runtime.ts'
import { createEvidenceStore } from '../../src/store.ts'
import type { EvidenceStore } from '../../src/store.ts'

export interface MemoryRuntime extends EvidenceRuntime {
  readonly tables: Map<string, Map<string, unknown>>
  /** 让第 `n` 次之后的 put 抛错（模拟崩在两次写之间）；undefined 取消。 */
  failAfter(n: number | undefined): void
  tick(ms?: number): void
  readonly warnings: string[]
}

export async function memoryRuntime(start = Date.parse('2026-10-09T08:00:00.000Z'), tables = new Map<string, Map<string, unknown>>()): Promise<MemoryRuntime> {
  let puts = 0
  let limit: number | undefined
  let clock = start
  const facility = {
    open: async () => ({
      table: (name: string) => {
        let t = tables.get(name)
        if (t === undefined) { t = new Map(); tables.set(name, t) }
        const table = t
        return {
          get: (key: string) => table.get(key),
          entries: () => table.entries(),
          put: async (key: string, value: unknown) => {
            if (limit !== undefined && puts >= limit) throw new Error('模拟崩溃：写入失败')
            puts++
            table.set(key, structuredClone(value))
          },
        }
      },
      close: async () => {},
    }),
  }
  const store: EvidenceStore = createEvidenceStore(facility)
  await store.open()
  const warnings: string[] = []
  return {
    store, queue: new SerialQueue(), now: () => new Date(clock).toISOString(), tables, warnings,
    log: { info: () => {}, warn: m => { warnings.push(m) } },
    failAfter: n => { limit = n === undefined ? undefined : puts + n },
    tick: (ms = 1000) => { clock += ms },
  }
}
