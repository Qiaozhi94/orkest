/**
 * F050 验收轨（Phase 0，按 spec / design §8 立红灯）。
 * 验收轨补充假设（实现轨照此实现）：
 * 1. trackedSpawn(spawn,{removedMessage?}) 增加 close()；close 幂等且先于 disposeProcesses 终止进程。
 * 2. close 后 spawn 同步抛 code=not_ready，message 含 agy 账号 work 已移除；所有在途路径最终经此 seam。
 * 被测模块仅在用例内动态加载；转绿只移除 todo，不改断言。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { load, deferred } from '../../../tests/support/f050-harness.ts'
import type { TrackedApi } from '../../../tests/support/f050-api.ts'
import type { AcpProcessLike } from '@qiaozhi/orkest-executor-acp'


async function harness() {
  const { trackedSpawn } = await load<TrackedApi>('packages/executor-acp/src/plugin-wiring.ts', ['trackedSpawn'])
  let spawns = 0; let ends = 0
  const gate = deferred<{code: number | null}>()
  const handle = trackedSpawn(() => { spawns++; return { exit: gate.promise, terminate: async () => { ends++; gate.resolve({ code: null }) } } as AcpProcessLike }, { removedMessage: 'agy 账号 work 已移除' })
  return { handle, counts: () => [spawns, ends] }
}
const spec = { argv: ['agy', 'acp'], cwd: '/tmp/验收' }
const removed = (e: { code?: string; message?: string }) => { assert.equal(e.code, 'not_ready'); assert.match(e.message ?? '', /agy 账号 work 已移除/u); return true }
test('AC-005：开闸可拉起，仅 close 后拒绝且不调用底层 spawn', async () => {
  const h = await harness(); h.handle.spawn(spec); assert.deepEqual(h.counts(), [1, 0])
  h.handle.close(); h.handle.close()
  assert.throws(() => h.handle.spawn(spec), removed)
  assert.deepEqual(h.counts(), [1, 0]); await h.handle.disposeProcesses()
})
for (const path of ['prepareLaunch', '只读探测']) test(`AC-005：${path} 挂起 → 删除关闸 → 放行，不得晚起进程`, async () => {
  const h = await harness(); const gate = deferred(); const entered = deferred()
  const inFlight = (async () => { entered.resolve(); await gate.promise; return h.handle.spawn(spec) })()
  const refused = assert.rejects(inFlight, removed)
  await entered.promise; h.handle.close(); gate.resolve(); await refused
  assert.deepEqual(h.counts(), [0, 0])
})
test('AC-005：disposeProcesses 开始即关闸，先关闸再终止现存进程', async () => {
  const h = await harness(); h.handle.spawn(spec)
  const done = h.handle.disposeProcesses()
  assert.throws(() => h.handle.spawn(spec), removed)
  await done; assert.deepEqual(h.counts(), [1, 1])
})
