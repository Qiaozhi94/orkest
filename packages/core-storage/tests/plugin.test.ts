/**
 * T042 — core-storage 的 Cordis 插件面：真实 Context 上装载后，`orkestCoreStorage` 在存储打开之后可用，
 * 卸载只关句柄、不删记录（重开仍可读回）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import * as CoreStorage from '../src/index.ts'
import { bootRealDomain, tempRoot } from './support/real-domain.ts'

async function waitFor<T>(get: () => T | undefined): Promise<T> {
  for (let i = 0; i < 200; i++) { const v = get(); if (v !== undefined) return v; await new Promise(r => setTimeout(r, 10)) }
  throw new Error('service never became available')
}

test('装载后提供 orkestCoreStorage：存储已打开，可读写；卸载只关句柄，重开记录仍在', async () => {
  const tmp = await tempRoot()
  try {
    const a = await bootRealDomain(tmp.root)
    await a.ctx.plugin(CoreStorage)
    const svc = await waitFor(() => a.ctx.get('orkestCoreStorage') as CoreStorage.CoreStorageService | undefined)
    await svc.store.put('rooms', { room_id: 'rom_a', title: 'a', state: 'active', created_at: '2026-09-24T00:00:00.000Z' })
    assert.equal(svc.store.get('rooms', 'rom_a')?.title, 'a')
    await svc.operations.begin({ operation_id: 'ops_1', kind: 'send' }, '2026-09-24T00:00:00.000Z')
    assert.equal(svc.operations.listPending().length, 1)
    await a.dispose()
    const b = await bootRealDomain(tmp.root)
    await b.ctx.plugin(CoreStorage)
    const again = await waitFor(() => b.ctx.get('orkestCoreStorage') as CoreStorage.CoreStorageService | undefined)
    assert.equal(again.store.get('rooms', 'rom_a')?.title, 'a', '卸载不删记录')
    await b.dispose()
  } finally { await tmp.cleanup() }
})

test('插件身份：name 与 inject（依赖宿主 storageDomain）', () => {
  assert.equal(CoreStorage.name, '@qiaozhi/orkest-core-storage')
  assert.deepEqual([...CoreStorage.inject], ['storageDomain'])
})
