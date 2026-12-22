/**
 * F055-CODE-016 回归测试：
 * 取消订阅（detach）并关闭存储后，此前已启动但在途挂起的订阅回调恢复时，
 * 必须立即中止，绝不访问已关闭存储，也绝不产生 unhandledRejection。
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { ExecutorService, RuntimeInfo, RuntimeService } from '@qiaozhi/orkest-contracts'
import type { CoreStore } from '@qiaozhi/orkest-core-storage'

import { initCliManagement } from '../src/cli-wiring.ts'
import { coreFixture } from './support/core.ts'

describe('F055-CODE-016：取消订阅与关闭存储后的在途回调隔离', () => {
  it('挂起 runtimes.local()，调用 detach() 并关闭存储后再释放探测，零存储访问且零 unhandledRejection', async () => {
    const f = await coreFixture()
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => { unhandled.push(reason) }
    process.on('unhandledRejection', onUnhandled)

    let closed = false
    let accessesAfterClose = 0
    const watchedStore: CoreStore = new Proxy(f.store, {
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver)
        if (typeof value === 'function' && (prop === 'get' || prop === 'list' || prop === 'put' || prop === 'delete')) {
          return (...args: unknown[]) => {
            if (closed) accessesAfterClose += 1
            return (value as (...a: unknown[]) => unknown).apply(target, args)
          }
        }
        return value
      },
    })

    try {
      let localCalls = 0
      let markSecondStarted!: () => void
      const secondLocalStarted = new Promise<void>(r => { markSecondStarted = r })
      let releaseSecondLocal!: (info: RuntimeInfo) => void
      const listeners = new Set<() => void>()

      const executors = {
        list: async () => [{ descriptor: { id: 'codex', displayName: 'Codex' }, registration: 1 }],
      } as unknown as ExecutorService
      const runtimes: Pick<RuntimeService, 'local' | 'live' | 'subscribe'> = {
        local: async () => {
          localCalls += 1
          if (localCalls === 1) {
            return { runtimeId: 'local', hostname: 'h', kind: 'local', state: 'online', observedAt: Date.now(), adapters: [] }
          }
          markSecondStarted()
          return new Promise<RuntimeInfo>(res => { releaseSecondLocal = res })
        },
        live: () => new Map(),
        subscribe: fn => {
          listeners.add(fn as () => void)
          return () => { listeners.delete(fn as () => void) }
        },
      }

      const init = await initCliManagement({
        store: watchedStore,
        executors,
        runtimes,
        now: f.now,
        isClosed: () => closed,
        displayNames: new Map([['codex', 'Codex']]),
      })

      // 触发订阅回调，进入挂起中的第二次 runtimes.local()
      for (const fn of listeners) fn()
      await secondLocalStarted

      // 立即取消订阅并关闭存储
      init.detach()
      closed = true
      await f.close()

      // 再释放之前挂起的 runtimes.local()，并确定性等待同步链收尾
      releaseSecondLocal({ runtimeId: 'local', hostname: 'h', kind: 'local', state: 'online', observedAt: Date.now(), adapters: [] })
      await init.waitPendingSync()

      assert.equal(accessesAfterClose, 0, '关闭存储后在途订阅回调绝不可再访问 store')
      assert.deepEqual(unhandled, [], '关闭存储后绝不可产生 unhandledRejection')
    } finally {
      process.off('unhandledRejection', onUnhandled)
      if (!closed) await f.close()
    }
  })

  it('F055-CODE-016 R4：批量新增两个账号时在第一条写入后挂起并关闭存储，释放后零存储访问且零 unhandledRejection', async () => {
    const f = await coreFixture()
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => { unhandled.push(reason) }
    process.on('unhandledRejection', onUnhandled)

    let closed = false
    let accessesAfterClose = 0
    let interceptNewAccountPut = false
    let markFirstPutPaused!: () => void
    const firstPutPaused = new Promise<void>(resolve => { markFirstPutPaused = resolve })
    let releaseFirstPut!: () => void
    const firstPutGate = new Promise<void>(resolve => { releaseFirstPut = resolve })

    const watchedStore: CoreStore = new Proxy(f.store, {
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver)
        if (typeof value === 'function' && (prop === 'get' || prop === 'list' || prop === 'put' || prop === 'delete')) {
          return (...args: unknown[]) => {
            if (closed) accessesAfterClose += 1
            if (prop === 'put' && args[0] === 'cli_accounts' && interceptNewAccountPut) {
              interceptNewAccountPut = false
              const p = (value as (...a: unknown[]) => Promise<unknown>).apply(target, args)
              return p.then(async res => {
                markFirstPutPaused()
                await firstPutGate
                return res
              })
            }
            return (value as (...a: unknown[]) => unknown).apply(target, args)
          }
        }
        return value
      },
    })

    try {
      const listings = [{ descriptor: { id: 'codex', displayName: 'Codex' }, registration: 1 }]
      const listeners = new Set<() => void>()
      const executors = {
        list: async () => [...listings],
      } as unknown as ExecutorService
      const runtimes: Pick<RuntimeService, 'local' | 'live' | 'subscribe'> = {
        local: async () => ({ runtimeId: 'local', hostname: 'h', kind: 'local', state: 'online', observedAt: Date.now(), adapters: [] }),
        live: () => new Map(),
        subscribe: fn => {
          listeners.add(fn as () => void)
          return () => { listeners.delete(fn as () => void) }
        },
      }

      const init = await initCliManagement({
        store: watchedStore,
        executors,
        runtimes,
        now: f.now,
        isClosed: () => closed,
        displayNames: new Map([['codex', 'Codex']]),
      })

      // 一次通知同时新增 codex-home 与 codex-work，在第一条 cli_accounts 写入完成后挂起
      listings.push(
        { descriptor: { id: 'codex-home', displayName: '个人号' }, registration: 2 },
        { descriptor: { id: 'codex-work', displayName: '工作号' }, registration: 3 },
      )
      interceptNewAccountPut = true
      for (const fn of listeners) fn()
      await firstPutPaused

      // 此时立即取消订阅并关闭存储
      init.detach()
      closed = true
      await f.close()

      // 释放第一条写入并等待在途同步收尾
      releaseFirstPut()
      await init.waitPendingSync()

      assert.equal(accessesAfterClose, 0, '批量对账第一条写入后关闭存储，后续循环绝不可再访问 store（如 get("cli_lifecycle")）')
      assert.deepEqual(unhandled, [], '关闭存储后绝不可产生 unhandledRejection')
    } finally {
      process.off('unhandledRejection', onUnhandled)
      if (!closed) await f.close()
    }
  })
})
