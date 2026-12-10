/**
 * core-service 测试支架：临时目录上的真实 storage-json + core-storage 的 store / operation 日志。
 *
 * 只在测试里直接构造 core-storage（运行时 core-service 经 `orkestCoreStorage` 服务拿到它，
 * 不跨插件 value-import，CLAUDE.md 静默失效清单第 5 条）。
 */
import { setTimeout as delay } from 'node:timers/promises'
import { createCoreStore, createOperationLog } from '@qiaozhi/orkest-core-storage'
import type { CoreStore, OperationLog } from '@qiaozhi/orkest-core-storage'

import { bootRealDomain, tempRoot } from '../../../core-storage/tests/support/real-domain.ts'

/** Observe an asynchronous test milestone without assuming a fixed time to get there. */
export async function until(check: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 5000
  while (!check()) {
    if (Date.now() >= deadline) throw new Error(`${label}：5 秒内未成立`)
    await delay(5)
  }
}

export interface CoreFixture {
  /** 存储根目录（断言「正文未写进 Core storage」时直接读盘用）。 */
  readonly root: string
  readonly store: CoreStore
  readonly operations: OperationLog
  readonly now: () => string
  /** 推进假时钟（毫秒）。 */
  tick(ms?: number): void
  /** 模拟重启：关掉当前 store，在同一目录上重开。 */
  reopen(): Promise<CoreFixture>
  close(): Promise<void>
}

export async function coreFixture(): Promise<CoreFixture> {
  const tmp = await tempRoot()
  const clock = { ms: Date.UTC(2026, 8, 23, 10, 0, 0) }
  const open = async (): Promise<CoreFixture> => {
    const domain = await bootRealDomain(tmp.root)
    const store = createCoreStore(domain.facility)
    await store.open()
    const shutdown = async (): Promise<void> => { await store.close(); await domain.dispose() }
    return {
      root: tmp.root,
      store,
      operations: createOperationLog(store),
      now: () => new Date(clock.ms).toISOString(),
      tick: (ms = 1000) => { clock.ms += ms },
      reopen: async () => { await shutdown(); return open() },
      close: async () => { await shutdown(); await tmp.cleanup() },
    }
  }
  return open()
}
