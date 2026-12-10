/**
 * F035 T012（FR-004 / AC-004 / NFR-002）：协调载体缺省 `coordinator.defaultCarrier` 由 profile 承载的 Cordis Config 管理（ADR-0010 修订）。
 *
 * 照上游配置编辑器（`@deepseek-ai/dsh-config-editor`，0.2.1 `boot/config-editor/src/index.ts:103-104` / `:140-145`）的真实两步走：
 * 写入前 `resolveConfig(fiber.runtime, 候选值)` 校验完整 Config（不过即拒、文件不动），通过才写 profile patch 并经 Loader 的
 * `entry.update` 生效（volatile 字段走 `loader/volatile-update`，插件不重启）。这里用真实 Loader 与真实 Schemastery 复现两步，
 * 写文件那一步在 T017 的真实 dsh 里端到端验证。
 *
 * 断言：合法值热生效（下一次推荐即用新载体，core-service 不重启）、重启后保持、置空恢复 dsh 原生缺省；
 * 非法组合标识在校验步被拒，即时值不变；绕过编辑器直接下发非法值，运行中的引用也不变。
 * 插件装的是构建产物（先 `pnpm --filter @qiaozhi/orkest-core-service build`）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'

import { resolveConfig } from '@deepseek-ai/cordis'
import type { Plugin } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import * as CoreStorage from '@qiaozhi/orkest-core-storage'

import { bootRealDomain, tempRoot } from '../../core-storage/tests/support/real-domain.ts'
import { FakeExecutors } from './support/fake-executors.ts'

const LIB = new URL('../lib/index.js', import.meta.url)
const CODEX = 'codex/cli-login/gpt-5-codex/medium'
const CLAUDE = 'claude-code/cli-login/claude-sonnet-4-5/high'

type Svc = Record<string, (input: unknown) => Promise<unknown>>
interface EntryLike { readonly id: string; readonly fiber?: { readonly state: number; readonly runtime?: unknown; readonly inertia?: Promise<void> } }
interface LoaderLike {
  builtins: Record<string, unknown>
  create(o: object): Promise<string>
  update(id: string, o: object): Promise<void>
  remove(id: string): Promise<void>
  entries(): Iterable<EntryLike>
}

async function waitFor<T>(get: () => T | undefined | Promise<T | undefined>, ms = 5000): Promise<T> {
  for (let i = 0; i < ms / 10; i++) { const v = await get(); if (v !== undefined) return v; await new Promise(r => setTimeout(r, 10)) }
  throw new Error('never became available')
}

/** 数 core-service 的激活次数（插件重启会再打一次 `activated`）。 */
function countActivations(): { readonly count: () => number; readonly restore: () => void } {
  const original = process.stdout.write.bind(process.stdout)
  let n = 0
  process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => {
    if (String(chunk).includes('[orkest] core-service activated')) n++
    return (original as (...a: unknown[]) => boolean)(chunk, ...rest)
  }) as typeof process.stdout.write
  return { count: () => n, restore: () => { process.stdout.write = original } }
}

async function boot() {
  assert.ok(existsSync(LIB), 'core-service 未构建：先 pnpm --filter @qiaozhi/orkest-core-service build')
  const tmp = await tempRoot()
  const domain = await bootRealDomain(tmp.root)
  const executors = new FakeExecutors()
  for (const name of ['orkestExecutors', 'orkestRuntimes', 'sessionPersistence']) domain.ctx.provide(name)
  domain.ctx.set('orkestExecutors', executors)
  domain.ctx.set('orkestRuntimes', executors)
  domain.ctx.set('sessionPersistence', { async open() { return { async read() { return { events: [] } }, async close() {} } } })
  await domain.ctx.plugin(Loader)
  const loader = (domain.ctx as unknown as { loader: LoaderLike }).loader
  loader.builtins['orkest-core-storage'] = CoreStorage as unknown as Plugin
  loader.builtins['orkest-core-service'] = await import(LIB.href) as Plugin
  await loader.create({ name: 'cordis:orkest-core-storage' })
  const entry = (id: string): EntryLike => [...loader.entries()].find(e => e.id === id)!

  /** 起 core-service 条目（相当于带着 profile patch 里的 config 启动），等到 Core 就绪并建好一个 Room。 */
  const start = async (config: Record<string, unknown>) => {
    const id = await loader.create({ name: 'cordis:orkest-core-service', config })
    const tasks = await waitFor(() => domain.ctx.get('orkestTasks') as Svc | undefined)
    await waitFor(async () => (Array.isArray(await tasks.listTasks!({})) ? true : undefined))
    const { room } = await tasks.createTask!({ goal: 'g', idempotencyKey: `k-${id}` }) as { room: { room_id: string } }
    let n = 0
    const ask = async (): Promise<string> => {
      const coordinator = domain.ctx.get('orkestCoordinator') as Svc
      const call = await coordinator.askCoordinator!({ roomId: room.room_id, reason: 'user_asked', idempotencyKey: `ask-${id}-${n++}` }) as { carrier_combo_ref: string }
      return call.carrier_combo_ref
    }
    return { id, ask }
  }

  /** 配置编辑器的两步：先校验完整候选（不过即拒、不下发），通过才经 Loader 生效。 */
  const edit = async (id: string, next: Record<string, unknown>): Promise<void> => {
    const fiber = entry(id).fiber!
    resolveConfig(fiber.runtime as never, next)
    await loader.update(id, { config: next })
  }
  return { domain, loader, entry, start, edit, close: async () => { await domain.dispose(); await tmp.cleanup() } }
}

test('AC-004：合法值热生效（Core 不重启）→ 重启后保持 → 置空恢复 dsh 原生缺省', async () => {
  const h = await boot()
  const activations = countActivations()
  try {
    const core = await h.start({ workspace: '/repo' })
    assert.match(await core.ask(), /^dsh-native\//u, '未设置时用 dsh 原生缺省')
    const activatedBefore = activations.count()

    await h.edit(core.id, { workspace: '/repo', coordinator: { defaultCarrier: CODEX } })
    assert.equal(await core.ask(), CODEX, '下一次推荐即用新载体')
    assert.equal(h.entry(core.id).fiber?.state, 2)
    assert.equal(activations.count(), activatedBefore, '热生效：core-service 没有重启（没有再次激活）')

    await h.edit(core.id, { workspace: '/repo', coordinator: { defaultCarrier: CLAUDE } })
    assert.equal(await core.ask(), CLAUDE, '再改一次照样即时生效')

    // 重启：profile patch 里存的是最后写入的完整 config，新进程带着它启动。
    const fiber = h.entry(core.id).fiber
    await h.loader.remove(core.id)
    await fiber?.inertia
    const restarted = await h.start({ workspace: '/repo', coordinator: { defaultCarrier: CLAUDE } })
    assert.equal(await restarted.ask(), CLAUDE, '重启后保持')

    await h.edit(restarted.id, { workspace: '/repo', coordinator: { defaultCarrier: '' } })
    assert.match(await restarted.ask(), /^dsh-native\//u, '置空恢复 dsh 原生缺省')
  } finally { activations.restore(); await h.close() }
})

test('AC-004 / NFR-002：非法组合标识在编辑器的校验步被拒，即时值不变；绕过编辑器直接下发也不改运行中的值', async () => {
  const h = await boot()
  try {
    const core = await h.start({ workspace: '/repo', coordinator: { defaultCarrier: CODEX } })
    assert.equal(await core.ask(), CODEX)
    await assert.rejects(h.edit(core.id, { workspace: '/repo', coordinator: { defaultCarrier: '随便写的' } }), '不是执行组合引用 → 写入前即拒')
    assert.equal(await core.ask(), CODEX, '被拒后即时值不变')

    await h.loader.update(core.id, { config: { workspace: '/repo', coordinator: { defaultCarrier: '随便写的' } } })
    assert.equal(await core.ask(), CODEX, '非法候选不进运行中的引用')
  } finally { await h.close() }
})
