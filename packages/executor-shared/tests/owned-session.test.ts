/**
 * T010 / DR-001 / DR-003 —— `orkest-executor` 存储域与 `OwnedSession` 记录。
 *
 * 本文件锁三件事：
 * 1. **记录字段就是 design §3 的六个 + `schemaVersion`**（外加**可选**的 `cliSessionId`，
 *    接管时 resume CLI 会话的唯一依据），键集合里不得出现 `combo_snapshot`（DQ-002）。
 * 2. **持久化布局是契约**：域名、单元名、表名、schema 版本一旦改名，已落盘记录读不到
 *    且**不报错**（读到空 = 历史消失），因此这里用字面量锁死。
 * 3. **DR-003**：`close()` 只关域句柄，不删数据；卸载插件不等于删历史。
 *
 * 负例（tasks.md 的负例门）：未知会话 `markState`、跨 runtime `upsert`、畸形记录、
 * 未 `open()` 就读写，都必须结构化失败而不是静默通过。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  OWNED_SESSION_DOMAIN,
  OWNED_SESSION_UNIT,
  createOwnedSessionStore,
  newOwnedSession,
} from '../src/owned-session.ts'
import type { DomainFacilityLike, OwnedSessionRecord, OwnedSessionStore } from '../src/owned-session.ts'

/** 最小 domain 表替身：行为与 dsh `KvTable` 一致（读同步、写异步、update 原子）。 */
class FakeTable {
  readonly rows = new Map<string, unknown>()
  readonly deleteCalls: string[] = []
  get(key: string): unknown { return this.rows.get(key) }
  entries(): IterableIterator<[string, unknown]> { return this.rows.entries() }
  async put(key: string, value: unknown): Promise<void> { this.rows.set(key, structuredClone(value)) }
  async update(key: string, fn: (current: unknown) => unknown): Promise<unknown> {
    const current = this.rows.get(key)
    if (current === undefined) throw new Error(`missing-key: ${key}`)
    const next = fn(current)
    this.rows.set(key, structuredClone(next))
    return next
  }
  async delete(key: string): Promise<boolean> { this.deleteCalls.push(key); return this.rows.delete(key) }
}

/** 最小 domain 句柄替身：`open()` 的返回物。 */
class FakeDomain {
  readonly tables = new Map<string, FakeTable>([['owned_sessions', new FakeTable()]])
  closeCalls = 0
  table(name: string): unknown { return this.tables.get(name) }
  async close(): Promise<void> { this.closeCalls += 1 }
}

class FakeFacility implements DomainFacilityLike {
  readonly specs: unknown[] = []
  readonly domain: FakeDomain
  readonly opened: unknown
  constructor(domain: FakeDomain, opened?: unknown) {
    this.domain = domain
    this.opened = opened ?? domain
  }
  async open(spec: unknown): Promise<unknown> { this.specs.push(spec); return this.opened }
}

interface SpecShape {
  readonly name: string
  readonly version: number
  readonly tables: Record<string, { readonly valueSchema: { safeParse(value: unknown): { success: boolean } } }>
}

/** 取出 `facility.open()` 收到的 spec 并做形状断言（拿不到就是失败，不是跳过）。 */
function specOf(facility: FakeFacility): SpecShape {
  const spec = facility.specs[0]
  assert.ok(spec !== null && typeof spec === 'object', 'facility.open 必须收到 domain spec')
  return spec as SpecShape
}

async function openedStore(runtimeId = 'local'): Promise<{
  store: OwnedSessionStore
  facility: FakeFacility
  domain: FakeDomain
  table: FakeTable
}> {
  const domain = new FakeDomain()
  const facility = new FakeFacility(domain)
  const store = createOwnedSessionStore(facility, runtimeId)
  await store.open()
  const table = domain.tables.get('owned_sessions')
  assert.ok(table !== undefined, '域中必须有 owned_sessions 表')
  return { store, facility, domain, table }
}

test('DR-001：域 / 单元 / 表名与 schema 版本是持久化布局，由字面量锁死', async () => {
  const { facility } = await openedStore()
  assert.equal(OWNED_SESSION_DOMAIN, 'orkest-executor')
  assert.equal(OWNED_SESSION_UNIT, 'orkest_executor', 'dsh UNIT_NAME_RE 不允许连字符，持久化单元名派生一次并锁死')
  const spec = specOf(facility)
  assert.equal(spec.name, 'orkest_executor', 'defineDomain 的 unit name 就是落盘标识，改名等于历史读不到')
  assert.equal(spec.version, 1, '首个 schema，无 migration')
  assert.deepEqual(Object.keys(spec.tables), ['owned_sessions'])
})

test('DR-001 / DQ-002：记录键集合是六个字段 + schemaVersion（+ 可选 cliSessionId），无组合快照', () => {
  const record = newOwnedSession('session-1', 'codex', 'local', 1_700_000_000_000)
  assert.deepEqual(Object.keys(record).sort(), [
    'createdAt',
    'executorId',
    'lastObservedAt',
    'runtimeId',
    'schemaVersion',
    'sessionId',
    'state',
  ], '未提供 cliSessionId 时不带这个键（与旧记录同形）')
  assert.equal(record.state, 'claimed', '进程启动取得写所有权后即为 claimed')
  assert.equal(record.schemaVersion, 1)
  assert.equal(record.createdAt, 1_700_000_000_000)
  assert.equal(record.lastObservedAt, 1_700_000_000_000)
  const withCli = newOwnedSession('session-1', 'codex', 'local', 1_700_000_000_000, 'thread-abc')
  assert.deepEqual(Object.keys(withCli).sort(), [
    'cliSessionId',
    'createdAt',
    'executorId',
    'lastObservedAt',
    'runtimeId',
    'schemaVersion',
    'sessionId',
    'state',
  ])
  assert.equal(withCli.cliSessionId, 'thread-abc', 'CLI 侧会话 id 是接管时 resume 的唯一依据')
  for (const key of Object.keys(withCli)) {
    assert.doesNotMatch(key, /combo/iu, `DQ-002：不得出现组合快照字段（${key}）`)
  }
})

test('cliSessionId 可选出现在的记录：往返不丢，旧记录（无该字段）照常可读', async () => {
  const { store } = await openedStore()
  await store.upsert(newOwnedSession('session-1', 'codex', 'local', 1000, 'thread-abc'))
  await store.upsert(newOwnedSession('session-2', 'claude-code', 'local', 2000))
  assert.equal((await store.get('session-1'))?.cliSessionId, 'thread-abc')
  assert.equal((await store.get('session-2'))?.cliSessionId, undefined)
  assert.deepEqual((await store.list()).map(item => item.cliSessionId), ['thread-abc', undefined])
})

test('upsert → get → list 往返，记录原样可读', async () => {
  const { store } = await openedStore()
  const record = newOwnedSession('session-1', 'codex', 'local', 1000)
  await store.upsert(record)
  await store.upsert(newOwnedSession('session-2', 'claude-code', 'local', 2000))
  assert.deepEqual(await store.get('session-1'), record)
  assert.equal(await store.get('session-3'), undefined)
  assert.deepEqual((await store.list()).map(item => item.sessionId).sort(), ['session-1', 'session-2'])
})

test('markState 只改 state 与 lastObservedAt，createdAt 不得被重写', async () => {
  const { store } = await openedStore()
  await store.upsert(newOwnedSession('session-1', 'codex', 'local', 1000))
  await store.markState('session-1', 'registered', 5000)
  const record = await store.get('session-1')
  assert.equal(record?.state, 'registered')
  assert.equal(record?.lastObservedAt, 5000)
  assert.equal(record?.createdAt, 1000, '创建时间是历史事实，不随后续观测改变')
  assert.deepEqual((await store.get('session-1'))?.executorId, 'codex')
})

test('静默失效清单 2：多余字段被剥离而不是让整条记录解析失败', async () => {
  const { store, table } = await openedStore()
  await store.upsert(newOwnedSession('session-1', 'codex', 'local', 1000))
  // 模拟「新版本写了新字段、旧代码读」：旧代码必须仍能认出这条记录（否则历史消失）。
  const stored = table.rows.get('session-1') as Record<string, unknown>
  table.rows.set('session-1', { ...stored, futureField: 'ignored' })
  const record = await store.get('session-1')
  assert.equal(record?.sessionId, 'session-1')
  assert.equal(Object.hasOwn(record as object, 'futureField'), false)
})

test('负例：markState 未知会话必须抛错，且不得凭空造记录', async () => {
  const { store, table } = await openedStore()
  await assert.rejects(store.markState('ghost', 'registered', 1000), /ghost/u)
  assert.equal(table.rows.size, 0, '未知会话不得被静默创建')
})

test('负例：upsert 不属于本 runtime 的记录必须被拒绝，且不落盘', async () => {
  const { store, table } = await openedStore('local')
  await assert.rejects(
    store.upsert({ ...newOwnedSession('session-1', 'codex', 'other-host', 1000) }),
    /runtime/u,
  )
  assert.equal(table.rows.size, 0)
})

test('负例：畸形记录（非法 state / 缺字段）在写入与读取两侧都 fail loud', async () => {
  const { store, table } = await openedStore()
  const malformed = { ...newOwnedSession('session-1', 'codex', 'local', 1000), state: 'bogus' } as unknown as OwnedSessionRecord
  await assert.rejects(store.upsert(malformed), /schema/u)
  assert.equal(table.rows.size, 0)
  table.rows.set('session-2', { sessionId: 'session-2' })
  await assert.rejects(store.get('session-2'), /session-2/u)
})

test('负例：未 open 或已 close 的 store 不得静默返回空结果', async () => {
  const domain = new FakeDomain()
  const facility = new FakeFacility(domain)
  const store = createOwnedSessionStore(facility, 'local')
  await assert.rejects(store.get('session-1'), /not open/u)
  await assert.rejects(store.list(), /not open/u)
  await store.open()
  await store.upsert(newOwnedSession('session-1', 'codex', 'local', 1000))
  await store.close()
  await assert.rejects(store.get('session-1'), /not open/u)
})

test('open 幂等：重复调用只向 facility 开一次域', async () => {
  const { store, facility } = await openedStore()
  await store.open()
  assert.equal(facility.specs.length, 1)
})

test('负例：facility 返回的不是域句柄（缺 table / 缺表）必须 fail loud', async () => {
  const missingHandle = createOwnedSessionStore(new FakeFacility(new FakeDomain(), {}), 'local')
  await assert.rejects(missingHandle.open(), /table/u)
  const emptyDomain = new FakeDomain()
  emptyDomain.tables.clear()
  const missingTable = createOwnedSessionStore(new FakeFacility(emptyDomain), 'local')
  await assert.rejects(missingTable.open(), /owned_sessions/u)
})

test('DR-003：close() 只关闭域句柄，绝不删除历史记录', async () => {
  const { store, domain, table } = await openedStore()
  await store.upsert(newOwnedSession('session-1', 'codex', 'local', 1000))
  await store.close()
  assert.equal(domain.closeCalls, 1, 'close 必须释放域句柄')
  assert.deepEqual(table.deleteCalls, [], '卸载插件不得删除任何记录')
  assert.equal(table.rows.size, 1, '历史记录仍在存储中')
})

test('F007 DR-001：F002 时代的真实记录形状（无 workspace）照常读出，字段不被补写；新记录带 workspace 可写可读', async () => {
  const { store } = await openedStore()
  const legacy = { sessionId: 'session-legacy', executorId: 'claude-code', runtimeId: 'local', cliSessionId: '0b7d', state: 'registered' as const, schemaVersion: 1, createdAt: 1000, lastObservedAt: 2000 }
  await store.upsert(legacy)
  assert.deepEqual(await store.get('session-legacy'), legacy)
  assert.equal('workspace' in ((await store.get('session-legacy')) ?? {}), false)
  await store.upsert(newOwnedSession('session-new', 'opencode', 'local', 3000, 'ses_1', '/proj'))
  assert.equal((await store.get('session-new'))?.workspace, '/proj')
})
