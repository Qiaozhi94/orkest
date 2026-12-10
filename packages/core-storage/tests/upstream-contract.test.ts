/**
 * T014 — `ctx.storageDomain` 的上游契约测试（spec NFR-005；design §7「兼容」；ADR-0004 兼容性防线）。
 *
 * 纪律同 F002：**缺失即红，不得 skip 成绿**。每条断言都直接对着上游真包（精确 0.2.1-alpha.1，F035 起），
 * 锁住 core-storage 依赖的行为；dsh 升级改了其中任何一条，这里先红。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'

import { CORE_DOMAIN_SPEC } from '../src/index.ts'
import { bootRealDomain, tempRoot } from './support/real-domain.ts'

interface TableLike {
  get(key: string): unknown
  entries(): IterableIterator<[string, unknown]>
  put(key: string, value: unknown): Promise<void>
}
interface HandleLike { table(name: string): TableLike; close(): Promise<void> }

const room = (id: string) => ({ room_id: id, title: id, state: 'active', created_at: '2026-09-23T10:00:00.000Z' })

async function withDomain(fn: (h: HandleLike, root: string, events: unknown[]) => Promise<void>): Promise<void> {
  const tmp = await tempRoot()
  const d = await bootRealDomain(tmp.root)
  const events: unknown[] = []
  d.ctx.on('domain/changed', (change: unknown) => { events.push(change) })
  const h = await d.facility.open(CORE_DOMAIN_SPEC) as HandleLike
  try {
    await fn(h, tmp.root, events)
  } finally {
    await h.close()
    await d.dispose()
    await tmp.cleanup()
  }
}

test('defineDomain：单元名含连字符在模块加载期即抛错（所以落盘名必须是 orkest_core）', () => {
  const tables = { rooms: domainTable(z.object({ room_id: z.string() })) }
  assert.throws(() => defineDomain({ name: 'orkest-core', version: 1, tables }))
  assert.doesNotThrow(() => defineDomain({ name: 'orkest_core', version: 1, tables }))
})

test('读是同步的：get / entries 直接返回值而不是 Promise', async () => {
  await withDomain(async h => {
    await h.table('rooms').put('rom_a', room('rom_a'))
    const got = h.table('rooms').get('rom_a')
    assert.equal(got instanceof Promise, false)
    assert.deepEqual(got, room('rom_a'))
    assert.deepEqual([...h.table('rooms').entries()].map(([k]) => k), ['rom_a'])
  })
})

test('写在 resolve 前持久化：put resolve 后盘上已有 {version, record} 文件', async () => {
  await withDomain(async (h, root) => {
    await h.table('rooms').put('rom_a', room('rom_a'))
    const doc = JSON.parse(await readFile(join(root, 'orkest_core', 'rooms', 'rom_a.json'), 'utf8')) as unknown
    assert.deepEqual(doc, { version: 1, record: room('rom_a') })
  })
})

test('domain/changed：每次写发一次、在持久化之后、按写入顺序，带 domain / table / key / put / value', async () => {
  await withDomain(async (h, _root, events) => {
    await h.table('rooms').put('rom_a', room('rom_a'))
    await h.table('rooms').put('rom_b', room('rom_b'))
    await h.table('rooms').put('rom_a', { ...room('rom_a'), title: 'x' })
    assert.deepEqual(events, [
      { domain: 'orkest_core', table: 'rooms', key: 'rom_a', operation: 'put', value: room('rom_a') },
      { domain: 'orkest_core', table: 'rooms', key: 'rom_b', operation: 'put', value: room('rom_b') },
      { domain: 'orkest_core', table: 'rooms', key: 'rom_a', operation: 'put', value: { ...room('rom_a'), title: 'x' } },
    ])
  })
})

test('上游写入时**不**校验 schema：坏值照样落盘、本进程读得到，重启后才被挪成 .bak（所以 CoreStore 必须先校验）', async () => {
  const tmp = await tempRoot()
  try {
    const bad = { ...room('rom_a'), state: 'deleted' }
    const a = await bootRealDomain(tmp.root)
    const h1 = await a.facility.open(CORE_DOMAIN_SPEC) as HandleLike
    await h1.table('rooms').put('rom_a', bad)
    assert.deepEqual(h1.table('rooms').get('rom_a'), bad, '本进程内照常返回坏值')
    await h1.close()
    await a.dispose()
    const b = await bootRealDomain(tmp.root)
    const h2 = await b.facility.open(CORE_DOMAIN_SPEC) as HandleLike
    assert.equal(h2.table('rooms').get('rom_a'), undefined, '重启后静默消失')
    assert.ok((await readdir(join(tmp.root, 'orkest_core', 'rooms'))).some(f => f.startsWith('rom_a.json.bak')))
    await h2.close()
    await b.dispose()
  } finally {
    await tmp.cleanup()
  }
})

test('上游拒绝不 path-safe 的 key（`:` `/` `.`，T003）', async () => {
  await withDomain(async h => {
    for (const key of ['claude-code:exec-1', 'a/b', 'a.b']) await assert.rejects(h.table('rooms').put(key, room(key)), key)
  })
})

test('backup-and-skip：JSON 合法但 schema 不符的记录重开后读成不存在并改名为 .bak（T003 ①）', async () => {
  const tmp = await tempRoot()
  try {
    const a = await bootRealDomain(tmp.root)
    const h1 = await a.facility.open(CORE_DOMAIN_SPEC) as HandleLike
    await h1.table('rooms').put('rom_a', room('rom_a'))
    await h1.table('rooms').put('rom_b', room('rom_b'))
    await h1.close()
    await a.dispose()
    const path = join(tmp.root, 'orkest_core', 'rooms', 'rom_a.json')
    await writeFile(path, JSON.stringify({ version: 1, record: { ...room('rom_a'), state: 'deleted' } }), 'utf8')
    const b = await bootRealDomain(tmp.root)
    const h2 = await b.facility.open(CORE_DOMAIN_SPEC) as HandleLike
    assert.equal(h2.table('rooms').get('rom_a'), undefined)
    assert.ok(h2.table('rooms').get('rom_b'))
    const files = await readdir(join(tmp.root, 'orkest_core', 'rooms'))
    assert.ok(files.some(f => f.startsWith('rom_a.json.bak')), files.join(','))
    await h2.close()
    await b.dispose()
  } finally {
    await tmp.cleanup()
  }
})
