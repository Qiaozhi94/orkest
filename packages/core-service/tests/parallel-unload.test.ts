/**
 * F033 T033（`FR-010`、`AC-010`）— 真实 Loader 同时卸载 core-storage 与 core-service：存储必须等 Core 的在途工作收尾
 * （归还租约）后才关闭。
 *
 * 场景：一次交付卡在执行器 `start` 里；两个条目同时停用（Loader 并行卸载，cordis `fiber._unload` 的 `Promise.all`）；
 * 卸载开始 100ms 后放行 `start`——交付的收尾写入（落 submitted）发生在 Core 关闭期间，必须写进存储而不是撞上已关闭的域。
 * core-service 装的是构建产物 `lib/index.js`。
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { Plugin } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import * as CoreStorage from '@qiaozhi/orkest-core-storage'

import { bootRealDomain, tempRoot } from '../../core-storage/tests/support/real-domain.ts'
import { CODEX } from './support/dispatch-harness.ts'
import { FakeExecutors } from './support/fake-executors.ts'

const LIB = new URL('../lib/index.js', import.meta.url)

interface LoaderLike {
  builtins: Record<string, unknown>
  create(o: object): Promise<string>
  update(id: string, o: object): Promise<void>
  entries(): Iterable<{ readonly id: string; readonly fiber?: { readonly inertia?: Promise<void> } }>
}

type Fn = (input: unknown) => Promise<unknown>

async function waitFor<T>(get: () => T | undefined | Promise<T | undefined>, ms = 3000): Promise<T> {
  for (let i = 0; i < ms / 10; i++) { const v = await get(); if (v !== undefined) return v; await new Promise(r => setTimeout(r, 10)) }
  throw new Error('never became available')
}


/** F043：真实插件没有 profile 数据目录时无项目派工会按设计以 scratch_unavailable 失败；给一个临时草稿根。 */
const SCRATCH_ROOT = mkdtempSync(join(tmpdir(), 'f043-scratch-'))
after(() => { rmSync(SCRATCH_ROOT, { recursive: true, force: true }) })
test('真实 Loader 并行卸载两插件：Core 在途交付的收尾写入照样落盘（存储晚于 Core 关闭）', async () => {
  assert.ok(existsSync(LIB), 'core-service 未构建：先 pnpm --filter @qiaozhi/orkest-core-service build')
  const tmp = await tempRoot()
  const domain = await bootRealDomain(tmp.root)
  const errors: string[] = []
  const originalError = console.error
  console.error = (...args: unknown[]) => { errors.push(args.map(a => (a instanceof Error ? a.message : String(a))).join(' ')) }
  try {
    const executors = new FakeExecutors()
    for (const name of ['orkestExecutors', 'orkestRuntimes', 'sessionPersistence']) domain.ctx.provide(name)
    domain.ctx.set('orkestExecutors', executors)
    domain.ctx.set('orkestRuntimes', executors)
    domain.ctx.set('sessionPersistence', { async open() { return { async read() { return { events: [] } }, async close() {} } } })
    await domain.ctx.plugin(Loader)
    const loader = (domain.ctx as unknown as { loader: LoaderLike }).loader
    loader.builtins['orkest-core-storage'] = CoreStorage as unknown as Plugin
    loader.builtins['orkest-core-service'] = await import(LIB.href) as Plugin
    const storageId = await loader.create({ name: 'cordis:orkest-core-storage' })
    const serviceId = await loader.create({ name: 'cordis:orkest-core-service', config: { workspace: '/repo', scratchRoot: SCRATCH_ROOT } })
    const tasks = await waitFor(() => domain.ctx.get('orkestTasks') as Record<string, Fn> | undefined)
    const dispatch = await waitFor(() => domain.ctx.get('orkestDispatch') as Record<string, Fn> | undefined)
    const created = await waitFor(async () => {
      const out = await tasks.createTask!({ goal: 'g', idempotencyKey: 'k' }) as { room?: { room_id: string } }
      return out.room === undefined ? undefined : out as { room: { room_id: string } }
    })
    const unhold = executors.hold('start')
    const sent = await dispatch.send!({ roomId: created.room.room_id, clientMessageId: 'm', body: '@codex', mentions: [{ comboRef: CODEX.comboRef }] }) as { ok: boolean; dispatches: { dispatch_id: string }[] }
    assert.ok(sent.ok)
    // 启动窗口 3 秒后交付开始，卡在 start。
    await waitFor(() => (executors.calls.start.length > 0 ? true : undefined), 6000)
    setTimeout(unhold, 100)
    const fibers = [storageId, serviceId].map(id => [...loader.entries()].find(e => e.id === id)?.fiber)
    await Promise.all([loader.update(storageId, { disabled: true }), loader.update(serviceId, { disabled: true })])
    // cordis 4.0.5（F035）：`update({ disabled: true })` 只发起 dispose、不等卸载完成；显式等两个 fiber 卸完（`inertia`），
    // 与 4.0.2 下 update 返回即卸完的语义对齐。
    await Promise.all(fibers.map(f => f?.inertia))
    await new Promise(r => setTimeout(r, 50))
    const dispatchId = sent.dispatches[0]!.dispatch_id
    await domain.dispose()
    assert.deepEqual(errors.filter(e => /closed|not open/u.test(e)), [], '收尾写入没有撞上已关闭的存储')
    const again = await bootRealDomain(tmp.root)
    await again.ctx.plugin(CoreStorage)
    const storage = await waitFor(() => again.ctx.get('orkestCoreStorage') as unknown as { store: { get(t: string, k: string): { state: string } | undefined } } | undefined)
    assert.equal(storage.store.get('dispatches', dispatchId)?.state, 'submitted', '交付在 Core 关闭期间完成并落盘')
    await again.dispose()
  } finally { console.error = originalError; await tmp.cleanup() }
})
