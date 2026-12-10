/**
 * F040 T007 / FR-004 / DR-001 / DR-002 / AC-005 / NFR-002 —— 深度缓存：按主版本分开、剔除 `default` 哨兵、`defaultEffort` 不猜、
 * 重启沿用（不重读）、存储打不开退回进程内缓存、读不出的记录按「没缓存」补读；`runtimeInfo.modelEfforts` 只给目录里还在的模型。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { DEFAULT_SENTINEL, EFFORT_UNIT, EffortDirectory, OpencodeProfile, memoryEffortStore, openEffortStore, stripDefault } from '../src/index.ts'
import { FakeRunner } from './support/fake-runner.ts'

/** 两次 open 共用同一份表：模拟重启后读回已落盘的记录。 */
function persistentFacility(): { open(spec: unknown): Promise<unknown>; opened: number } {
  const tables = new Map<string, Map<string, unknown>>()
  const table = (name: string): unknown => {
    const rows = tables.get(name) ?? new Map<string, unknown>()
    tables.set(name, rows)
    return { get: (k: string) => rows.get(k), entries: () => rows.entries(), put: async (k: string, v: unknown) => { rows.set(k, v) }, delete: async (k: string) => rows.delete(k) }
  }
  const facility = { opened: 0, open: async (spec: unknown) => { facility.opened += 1; assert.equal((spec as { name: string }).name, EFFORT_UNIT); return { table } } }
  return facility
}

test('F040 T007：剔除 default 哨兵、保留原值原顺序、去重', () => {
  assert.equal(DEFAULT_SENTINEL, 'default')
  assert.deepEqual(stripDefault(['low', 'medium', 'high', 'max', 'default']), ['low', 'medium', 'high', 'max'])
  assert.deepEqual(stripDefault(['default']), [], '只有哨兵 = 无深度')
})

test('F040 T007：按主版本分开；missing 只认当前主版本；defaultEffort 不猜', async () => {
  const store = memoryEffortStore()
  await store.put(1, 'm', ['low', 'high', 'default'], 'probe')
  await store.put(2, 'm', ['none', 'low', 'high', 'default'], 'probe')
  assert.deepEqual(store.efforts(1), { m: { efforts: ['low', 'high'] } })
  assert.deepEqual(store.efforts(2), { m: { efforts: ['none', 'low', 'high'] } })
  assert.deepEqual(store.missing(2, ['m', 'n']), ['n'])
  assert.equal('defaultEffort' in (store.efforts(2)['m'] ?? {}), false)
})

test('F040 T007：重启沿用——同一份存储重开后不缺、不重读', async () => {
  const facility = persistentFacility()
  const first = await openEffortStore(facility)
  await first.put(2, 'opencode-go/deepseek-v4.1-flash', ['low', 'high', 'default'], 'probe')
  const again = await openEffortStore(facility)
  assert.deepEqual(again.missing(2, ['opencode-go/deepseek-v4.1-flash']), [])
  const directory = new EffortDirectory({ runner: new FakeRunner(), store: Promise.resolve(again), log: () => undefined })
  const launched: unknown[] = []
  const result = await directory.autoRead({ major: 2, models: ['opencode-go/deepseek-v4.1-flash'], launch: async () => { launched.push(1); throw new Error('不该拉起') } })
  assert.equal(result, undefined)
  assert.equal(launched.length, 0)
})

test('F040 T007 / NFR-002：存储打不开 → 退回进程内缓存并告警；读不出的记录（没有 efforts）按「没缓存」补读', async () => {
  const logs: string[] = []
  const store = await openEffortStore({ open: async () => { throw new Error('disk full') } }, m => { logs.push(m) })
  await store.put(2, 'm', ['high'], 'probe')
  assert.deepEqual(store.efforts(2), { m: { efforts: ['high'] } })
  assert.match(logs.join('\n'), /退回进程内缓存.*disk full/u)
  const facility = persistentFacility()
  const broken = await openEffortStore(facility)
  await broken.put(2, 'ok', ['low'], 'probe')
  // 上游 backup-and-skip 跳过的记录读不到；残缺记录（没有 efforts）同样算缺
  const raw = facility as unknown as { open(spec: unknown): Promise<{ table(n: string): { put(k: string, v: unknown): Promise<void> } }> }
  await (await raw.open({ name: EFFORT_UNIT })).table('model_efforts').put('2:half', { read_at: 'x' })
  assert.deepEqual((await openEffortStore(facility)).missing(2, ['ok', 'half']), ['half'])
})

test('F040 T007：runtimeInfo.modelEfforts 取当前主版本缓存、只给目录里还在的模型；没有任何缓存时不出现该字段', async () => {
  const store = memoryEffortStore()
  const runner = new FakeRunner()
  const profile = new OpencodeProfile({ runner, effortStore: Promise.resolve(store) })
  const empty = await profile.runtimeInfo(await profile.probe())
  assert.equal('modelEfforts' in empty, false)
  await store.put(1, 'opencode-go/deepseek-v4.1-flash', ['low', 'high', 'default'], 'probe')
  await store.put(1, 'gone/model', ['x'], 'probe')
  await store.put(2, 'opencode-go/glm-5.3', ['high'], 'probe')
  const info = await profile.runtimeInfo(await profile.probe())
  assert.deepEqual(info.modelEfforts, { 'opencode-go/deepseek-v4.1-flash': { efforts: ['low', 'high'] } })
})
