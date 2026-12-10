/**
 * F033 T033（`FR-010`、`AC-010`）— core-storage 的存储租约：宿主并行卸载各插件时，存储必须等 Core 的在途工作结束
 * （租约归还）或等待超限后才关闭。
 *
 * cordis 卸载兄弟插件是并行的（`fiber._unload` 对全部 disposable 做 `Promise.all`，Loader 卸载条目走同一路径）。
 * 这里用真实 Context：把 core-storage 与一个「Core 替身」插件装在同一个作用域里，一次卸载该作用域，两者同时卸载；
 * 替身在卸载时还要写一条记录（模拟在途工作收尾），必须写得进去——存储晚于 Core 关闭。
 *
 * 边界（上游事实，见 `tests/acceptance/f033/d007-repro.md`）：宿主整体退出时 dsh 的 storage-domain 插件同样并行卸载，
 * 其 `closeAll()` 会直接关掉全部域；租约管不到上游设施，只保证 Orkest 自己的插件被并行卸载（插件管理停用、重载）时的次序。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { Context } from '@deepseek-ai/cordis'

import * as CoreStorage from '../src/index.ts'
import { bootRealDomain, tempRoot } from './support/real-domain.ts'

type StorageSvc = CoreStorage.CoreStorageService

async function waitFor<T>(get: () => T | undefined): Promise<T> {
  for (let i = 0; i < 300; i++) { const v = get(); if (v !== undefined) return v; await new Promise(r => setTimeout(r, 10)) }
  throw new Error('never became available')
}

const ROOM = (id: string) => ({ room_id: id, title: id, state: 'active' as const, created_at: '2026-10-04T00:00:00.000Z' })

test('租约：卸载先等全部租约归还再关存储；归还幂等', async () => {
  const tmp = await tempRoot()
  try {
    const d = await bootRealDomain(tmp.root)
    const scope = d.ctx.plugin({ name: 'orkest-scope', apply(sub: Context) { sub.plugin(CoreStorage) } })
    const svc = await waitFor(() => d.ctx.get('orkestCoreStorage') as StorageSvc | undefined)
    const release = svc.lease()
    let disposed = false
    const disposing = scope.dispose().then(() => { disposed = true })
    await new Promise(r => setTimeout(r, 80))
    assert.equal(disposed, false, '租约未还，存储不关')
    await svc.store.put('rooms', ROOM('rom_late'))
    release()
    release()
    await disposing
    await d.dispose()
    const again = await bootRealDomain(tmp.root)
    await again.ctx.plugin(CoreStorage)
    const reopened = await waitFor(() => again.ctx.get('orkestCoreStorage') as StorageSvc | undefined)
    assert.equal(reopened.store.get('rooms', 'rom_late')?.title, 'rom_late', '卸载期间的收尾写入已落盘')
    await again.dispose()
  } finally { await tmp.cleanup() }
})

test('租约等待有上限：超限记日志后照常关闭（不让卸载挂住）', async () => {
  const tmp = await tempRoot()
  const logs: string[] = []
  const original = console.error
  console.error = (...args: unknown[]) => { logs.push(args.map(String).join(' ')) }
  try {
    const d = await bootRealDomain(tmp.root)
    await d.ctx.plugin(CoreStorage, { leaseWaitMs: 150 })
    const svc = await waitFor(() => d.ctx.get('orkestCoreStorage') as StorageSvc | undefined)
    svc.lease() // 永不归还
    const t0 = Date.now()
    await d.dispose()
    const elapsed = Date.now() - t0
    assert.ok(elapsed >= 140 && elapsed < 2000, `等待约 150ms 后关闭（实际 ${elapsed}ms）`)
    assert.ok(logs.some(l => l.includes('core-storage') && l.includes('超时')), logs.join('\n'))
  } finally { console.error = original; await tmp.cleanup() }
})

test('并行卸载：同一作用域一次卸载 core-storage 与 Core 替身，Core 替身卸载时的收尾写入照样落盘——存储晚于 Core 关闭', async () => {
  const tmp = await tempRoot()
  try {
    const d = await bootRealDomain(tmp.root)
    const errors: unknown[] = []
    const FakeCore = {
      name: 'fake-core',
      inject: ['orkestCoreStorage'],
      apply(ctx: Context) {
        const storage = (ctx as unknown as { orkestCoreStorage: StorageSvc }).orkestCoreStorage
        const release = storage.lease()
        ctx.effect(() => async () => {
          // 在途工作收尾：卸载开始后 100ms 才写，存储若已先关会抛「store is not open」。
          await new Promise(r => setTimeout(r, 100))
          try { await storage.store.put('rooms', ROOM('rom_shutdown')) } catch (error) { errors.push(error) }
          release()
        }, 'fake-core.close')
      },
    }
    const scope = d.ctx.plugin({ name: 'orkest-scope', apply(sub: Context) { sub.plugin(CoreStorage); sub.plugin(FakeCore) } })
    await waitFor(() => d.ctx.get('orkestCoreStorage'))
    await new Promise(r => setTimeout(r, 20))
    await scope.dispose()
    await d.dispose()
    assert.deepEqual(errors.map(String), [], '收尾写入没有撞上已关闭的存储')
    const again = await bootRealDomain(tmp.root)
    await again.ctx.plugin(CoreStorage)
    const reopened = await waitFor(() => again.ctx.get('orkestCoreStorage') as StorageSvc | undefined)
    assert.equal(reopened.store.get('rooms', 'rom_shutdown')?.title, 'rom_shutdown')
    await again.dispose()
  } finally { await tmp.cleanup() }
})

test('F033-CODE-001：持租约时卸载——存储关闭之前锁文件一直在、存储仍可写；关完才释放锁', async () => {
  const tmp = await tempRoot()
  try {
    const { existsSync } = await import('node:fs')
    const { join } = await import('node:path')
    const lockPath = join(tmp.root, 'orkest.lock')
    const d = await bootRealDomain(join(tmp.root, 'storages'))
    const seen: { lockAt200: boolean | undefined; writeAt200: unknown } = { lockAt200: undefined, writeAt200: 'pending' }
    const FakeCore = {
      name: 'fake-core',
      inject: ['orkestCoreStorage'],
      apply(ctx: Context) {
        const storage = (ctx as unknown as { orkestCoreStorage: StorageSvc }).orkestCoreStorage
        const release = storage.lease()
        ctx.effect(() => async () => {
          // 收尾持续 400ms；200ms 时锁必须还在、存储必须可写（修复前锁服务 await undefined 立即放锁）。
          await new Promise(r => setTimeout(r, 200))
          seen.lockAt200 = existsSync(lockPath)
          try { await storage.store.put('rooms', ROOM('rom_mid')); seen.writeAt200 = 'ok' } catch (error) { seen.writeAt200 = error }
          await new Promise(r => setTimeout(r, 200))
          release()
        }, 'fake-core.close')
      },
    }
    const scope = d.ctx.plugin({ name: 'orkest-scope', apply(sub: Context) { sub.plugin(CoreStorage, { lockPath }); sub.plugin(FakeCore) } })
    await waitFor(() => d.ctx.get('orkestCoreStorage'))
    await new Promise(r => setTimeout(r, 20))
    assert.equal(existsSync(lockPath), true, '初始化即持锁')
    await scope.dispose()
    assert.equal(seen.lockAt200, true, '存储关闭之前锁文件一直在')
    assert.equal(seen.writeAt200, 'ok')
    assert.equal(existsSync(lockPath), false, '存储关完后释放锁')
    await d.dispose()
  } finally { await tmp.cleanup() }
})
