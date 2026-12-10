/**
 * F038 T008（`IR-004` / `AC-004`；design §4；T001 探针结论）—— 只读投影 `nativeCreatedAt`：
 * 经注入的只读读取器取 dsh 原生会话创建时间（生产：`sessionPersistence`，只读打开取日志头，不占写句柄）；
 * 按会话 id 进程内缓存（创建时间不变、命中不重读）；并发上限 4；读不到返回缺值、不抛错、不重试风暴；
 * 缺值只短期缓存（TTL 内不重读，过期后重读，F038-CODE-033）——成员会话的持久会话比派工晚出现是常态，要能观察到「先缺值、会话建出后有值」的推移。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { ProjectionService } from '../src/logic.ts'
import { NATIVE_CREATED_AT_MISS_TTL_MS } from '../src/projection.ts'

const EMPTY_SNAPSHOT = { tasks: [], rooms: [], participants: [], messages: [], dispatches: [], executions: [], operations: [], handoffSuggestions: [], comboTiers: [], coordinatorCalls: [] }
const readonlyStore = () => ({ get: () => undefined, list: () => [], snapshot: () => EMPTY_SNAPSHOT })
const projection = (readNativeCreatedAt?: (id: string) => Promise<number | undefined>, now?: () => number) => new ProjectionService({
  store: readonlyStore() as never, readSessionEvents: async () => [], ...(readNativeCreatedAt === undefined ? {} : { readNativeCreatedAt }), ...(now === undefined ? {} : { now }),
})

test('nativeCreatedAt：按 id 取、缓存命中不重读、缺值只短期缓存、会话建出后有值', async () => {
  const calls: string[] = []
  let live = false
  let clock = 1_000_000
  const service = projection(async id => {
    calls.push(id)
    if (id === 'missing') return undefined
    if (id === 'later') return live ? 111 : undefined
    return id.length
  }, () => clock)

  const ids = ['a', 'bb', 'ccc', 'dddd', 'eeeee', 'ffffff']
  const out = await service.nativeCreatedAt(ids)
  assert.deepEqual(out.map(o => o.sessionId), ids, '保持入参顺序')
  assert.equal(out.find(o => o.sessionId === 'ccc')?.createdAt, 3)

  calls.length = 0
  await service.nativeCreatedAt(['a', 'bb'])
  assert.deepEqual(calls, [], '已缓存的 id 不重读')

  calls.length = 0
  await service.nativeCreatedAt(['missing'])
  await service.nativeCreatedAt(['missing'])
  assert.deepEqual(calls, ['missing'], 'TTL 内同一缺值 id 不重复读盘（CODE-033）')
  clock += NATIVE_CREATED_AT_MISS_TTL_MS
  await service.nativeCreatedAt(['missing'])
  assert.deepEqual(calls, ['missing', 'missing'], '过期后重读')

  assert.equal((await service.nativeCreatedAt(['later']))[0]?.createdAt, undefined)
  live = true
  assert.equal((await service.nativeCreatedAt(['later']))[0]?.createdAt, undefined, 'TTL 内仍按缺值')
  clock += NATIVE_CREATED_AT_MISS_TTL_MS
  assert.equal((await service.nativeCreatedAt(['later']))[0]?.createdAt, 111, '过期后会话建出，取得创建时间')
})

test('nativeCreatedAt：并发上限 4', async () => {
  let active = 0
  let peak = 0
  const service = projection(async id => {
    active += 1
    peak = Math.max(peak, active)
    await new Promise(r => setTimeout(r, 5))
    active -= 1
    return id.length
  })
  await service.nativeCreatedAt(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'])
  assert.ok(peak <= 4 && peak > 1, `并发应在 2..4，实测峰值 ${peak}`)
})

test('nativeCreatedAt：读取器抛错按缺值、不抛给调用方；没有读取器时全部缺值', async () => {
  const boom = projection(async () => { throw new Error('boom') })
  assert.equal((await boom.nativeCreatedAt(['x']))[0]?.createdAt, undefined)
  const none = projection()
  assert.deepEqual(await none.nativeCreatedAt(['x']), [{ sessionId: 'x' }])
})
