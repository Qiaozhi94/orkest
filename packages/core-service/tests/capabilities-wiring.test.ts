/**
 * F009 T011 / IR-002 — `orkestCapabilities` 的插件接线与 Typert Remote（构建产物 `lib/index.js`，同 plugin-wiring）。
 *
 * - 宿主有 loader：Cordis 服务 `orkestCapabilities` 与 Remote 门面（线上命名空间 `orkestCapabilities`，只暴露 `list`）都就绪；
 * - 宿主没有 loader：能力服务保持 pending，Core 其余服务照常（不拖住 Core）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'

import Loader from '@deepseek-ai/cordis-plugin-loader'
import * as CoreStorage from '@qiaozhi/orkest-core-storage'

import { bootRealDomain, tempRoot } from '../../core-storage/tests/support/real-domain.ts'
import { FakeExecutors } from './support/fake-executors.ts'

const LIB = new URL('../lib/index.js', import.meta.url)
const REMOTE_DTS = new URL('../lib/typert.remote-client.d.ts', import.meta.url)

async function waitFor<T>(get: () => T | undefined, tries = 300): Promise<T | undefined> {
  for (let i = 0; i < tries; i++) { const v = get(); if (v !== undefined) return v; await new Promise(r => setTimeout(r, 10)) }
  return undefined
}

async function boot(withLoader: boolean) {
  assert.ok(existsSync(LIB), 'core-service 未构建：先 pnpm --filter @qiaozhi/orkest-core-service build')
  const tmp = await tempRoot()
  const domain = await bootRealDomain(tmp.root)
  if (withLoader) await domain.ctx.plugin(Loader)
  const executors = new FakeExecutors()
  for (const name of ['orkestExecutors', 'orkestRuntimes', 'sessionPersistence']) domain.ctx.provide(name)
  domain.ctx.set('orkestExecutors', executors)
  domain.ctx.set('orkestRuntimes', executors)
  domain.ctx.set('sessionPersistence', { async open() { return { async read() { return { events: [] } }, async close() {} } } })
  await domain.ctx.plugin(CoreStorage)
  await domain.ctx.plugin(await import(LIB.href), { workspace: '/repo' })
  return { ctx: domain.ctx, close: async () => { await domain.dispose(); await tmp.cleanup() } }
}

test('有 loader：orkestCapabilities 服务与 Remote 门面就绪；Remote 线上命名空间为 orkestCapabilities，list 返回目录全部能力', async () => {
  const s = await boot(true)
  try {
    const caps = await waitFor(() => s.ctx.get('orkestCapabilities') as { list(): { capability_id: string; state: string }[] } | undefined)
    assert.ok(caps, 'orkestCapabilities 服务未就绪')
    const remote = await waitFor(() => s.ctx.get('orkestCapabilitiesRemote') as { typertRemote?: { namespace: string }; list(i: Record<string, never>): Promise<{ capability_id: string; state: string }[]> } | undefined)
    assert.ok(remote, 'Remote 门面未注册')
    assert.equal(remote.typertRemote?.namespace, 'orkestCapabilities')
    const listed = await remote.list({})
    assert.deepEqual(listed.map(a => [a.capability_id, a.state]), [['evidence', 'absent'], ['artifact', 'absent']])
  } finally { await s.close() }
})

test('没有 loader：能力服务 pending，Core 其余服务照常装载', async () => {
  const s = await boot(false)
  try {
    assert.ok(await waitFor(() => s.ctx.get('orkestProjection')), 'orkestProjection 应照常就绪')
    assert.equal(await waitFor(() => s.ctx.get('orkestCapabilities'), 20), undefined)
  } finally { await s.close() }
})

test('生成的浏览器 Remote 客户端含 orkestCapabilities/list（且不含 register：登记只在服务端）', () => {
  const dts = readFileSync(REMOTE_DTS, 'utf8')
  assert.match(dts, /'orkestCapabilities\/list'/u)
  assert.doesNotMatch(dts, /'orkestCapabilities\/register'/u)
})
