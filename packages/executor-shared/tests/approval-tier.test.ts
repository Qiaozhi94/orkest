/**
 * F018 T015（IR-004 / FR-010 / AC-008）——审批档在 executor-shared 里逐段传递。
 *
 * 档位是任务属性，交付时读一次，同一个值带进 takeover / start / continue（design §4「档位的端到端传递」）。
 * 任何一段丢了都不报错：Claude 的严格档注入随进程启动，复活或跨实例接管时用错档位，成员就按旧策略跑完整个进程寿命。
 * 这里锁住四件事：幂等指纹含档位；首次 open 与 followup 带档位；两条接管分支（同实例复活、跨实例接管）都透传
 * `opts.approvalTier` 并写 `launch_approval_tier`；不带 opts 的对账接管按记录里的启动档（缺省 standard）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { TakeoverOptions } from '@qiaozhi/orkest-contracts'

import { guardTakeoverWithLock } from '../src/startup-claim.ts'
import { createTakeoverRunner } from '../src/takeover-runner.ts'
import { newOwnedSession } from '../src/owned-session.ts'
import type { ExecutorRegistry } from '../src/registry.ts'
import { fakeAdapter, fakePersistence, fakeSession, makeRegistry } from './support/registry-harness.ts'

const START = { executorId: 'codex', workspace: '/tmp/ws', prompt: '跑一轮' }
const tick = () => new Promise<void>(resolve => { setTimeout(resolve, 10) })

/** 每次 open 给一个新的假会话，并记下 open 入参（第一次是 start，之后是复活 / 接管；`gate` 只挡复活）。 */
function recordingAdapter(gate?: Promise<void>) {
  const sessions = [fakeSession(), fakeSession(), fakeSession()]
  const base = fakeAdapter({ session: sessions[0] })
  const opened: { approvalTier?: string; resumeSessionId?: string }[] = []
  const adapter = {
    ...base,
    async open(input: { approvalTier?: string; resumeSessionId?: string }) {
      opened.push(input)
      if (gate !== undefined && opened.length > 1) await gate
      const next = sessions[opened.length - 1]
      if (next === undefined) throw new Error('open 次数超出用例预期')
      return next
    },
  }
  return { adapter: adapter as unknown as typeof base, sessions, opened }
}

/** 起一次执行、补记 CLI 会话 id、再让进程退出：之后的 takeover 走同实例原地复活。 */
async function startedThenExited(approvalTier?: 'strict' | 'standard' | 'auto', gate?: Promise<void>) {
  const rec = recordingAdapter(gate)
  const h = makeRegistry(rec.adapter, fakePersistence())
  await h.registry.start({ ...START, sessionId: 's1', ...(approvalTier === undefined ? {} : { approvalTier }) })
  rec.sessions[0]!.emit({ kind: 'status', state: 'running', sessionId: 'cli-1', at: 1, elapsedMs: 0 } as never)
  rec.sessions[0]!.emit({ kind: 'status', state: 'exited', at: 1, elapsedMs: 0 } as never)
  await tick()
  return { ...h, ...rec }
}

test('T015：同一幂等键配不同档位是调用方错误——start 与 continue 都当场拒绝，不返回旧回执', async () => {
  const { registry, adapter } = makeRegistry()
  await registry.start({ ...START, idempotencyKey: 'k1', approvalTier: 'strict' })
  await assert.rejects(registry.start({ ...START, idempotencyKey: 'k1', approvalTier: 'auto' }), { code: 'not_deliverable' })
  assert.equal(adapter.opened.length, 1, '拒绝发生在拉起进程之前')

  const accepted = await registry.start({ ...START, sessionId: 's2', idempotencyKey: 'k2' })
  assert.deepEqual(await registry.start({ ...START, sessionId: 's2', idempotencyKey: 'k2', approvalTier: 'standard' }), accepted, '缺省即 standard：同一档位照常合并')

  await registry.continue({ sessionId: 's2', prompt: '续', idempotencyKey: 'c1', approvalTier: 'standard' })
  await assert.rejects(registry.continue({ sessionId: 's2', prompt: '续', idempotencyKey: 'c1', approvalTier: 'strict' }), { code: 'not_deliverable' })
})

test('T015：首次 open 与每次续派都把档位带给适配器；拉起时写 launch_approval_tier（缺省 standard）', async () => {
  const { registry, adapter, store } = makeRegistry()
  await registry.start({ ...START, sessionId: 's1', approvalTier: 'strict' })
  assert.equal((adapter.opened[0] as { approvalTier?: string }).approvalTier, 'strict')
  assert.equal(store.records.get('s1')?.launch_approval_tier, 'strict')

  await registry.continue({ sessionId: 's1', prompt: '续一', approvalTier: 'auto' })
  await registry.continue({ sessionId: 's1', prompt: '续二' })
  assert.deepEqual(adapter.session.overrides, [{ approvalTier: 'auto' }, { approvalTier: 'standard' }], '逐轮覆盖项带档位；缺省按 standard')
  assert.equal(store.records.get('s1')?.launch_approval_tier, 'strict', '续派不改启动档：进程没有重新拉起')

  await registry.start({ ...START, sessionId: 's2' })
  assert.equal((adapter.opened[1] as { approvalTier?: string }).approvalTier, 'standard')
  assert.equal(store.records.get('s2')?.launch_approval_tier, 'standard')
})

test('T015：同实例复活按 opts 档位拉起，并把实际档位写进 launch_approval_tier', async () => {
  const { registry, opened, store } = await startedThenExited('standard')
  await registry.takeover('s1', { approvalTier: 'strict' })
  assert.deepEqual([opened[1]?.resumeSessionId, opened[1]?.approvalTier], ['cli-1', 'strict'])
  assert.equal(store.records.get('s1')?.launch_approval_tier, 'strict')
})

test('T015：对账接管（不带 opts）按所有权记录的启动档；旧记录没有该字段按 standard', async () => {
  const strict = await startedThenExited('strict')
  await strict.registry.takeover('s1')
  assert.equal(strict.opened[1]?.approvalTier, 'strict', '沿用上次拉起时的档位，不悄悄降回 standard')

  const legacy = await startedThenExited('auto')
  const { launch_approval_tier: _dropped, ...old } = legacy.store.records.get('s1')!
  legacy.store.records.set('s1', old)
  await legacy.registry.takeover('s1')
  assert.equal(legacy.opened[1]?.approvalTier, 'standard')
  assert.equal(legacy.store.records.get('s1')?.launch_approval_tier, 'standard', '拉起后补写实际档位')
})

test('T015：并发复活合流成一次拉起，档位以先到者为准', async () => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const h = await startedThenExited('standard', gate)
  const first = h.registry.takeover('s1', { approvalTier: 'strict' })
  const second = h.registry.takeover('s1', { approvalTier: 'auto' })
  await tick()
  release()
  await Promise.all([first, second])
  assert.equal(h.opened.length, 2, '只拉起一次')
  assert.equal(h.opened[1]?.approvalTier, 'strict')
  assert.equal(h.store.records.get('s1')?.launch_approval_tier, 'strict')
})

/**
 * 跨实例分支：按 index.ts 的同一组合装上（锁闸 → 接管编排 → 注册表 openForTakeover），注册表里没有该会话的 agent。
 * @returns 注册表、适配器与存储。
 */
function crossInstance(seedTier?: 'strict' | 'standard' | 'auto') {
  const adapter = fakeAdapter()
  let registry: ExecutorRegistry | undefined
  const attached: string[] = []
  const runner = guardTakeoverWithLock(createTakeoverRunner({
    record: sessionId => h.store.get(sessionId),
    alreadyTakenOver: () => false,
    open: (record, opts?: TakeoverOptions) => registry!.openForTakeover(record, opts),
    attach: async sessionId => { attached.push(sessionId) },
  }), () => undefined)
  const h = makeRegistry(adapter, fakePersistence(), {}, { takeover: runner })
  registry = h.registry
  h.store.records.set('s9', { ...newOwnedSession('s9', 'codex', 'local', 1, 'cli-9', '/w'), ...(seedTier === undefined ? {} : { launch_approval_tier: seedTier }) })
  return { ...h, attached }
}

test('T015：跨实例接管分支同样透传 opts 档位，并写 launch_approval_tier', async () => {
  const h = crossInstance('auto')
  await h.registry.takeover('s9', { approvalTier: 'strict' })
  assert.deepEqual(h.attached, ['s9'])
  assert.equal((h.adapter.opened[0] as { approvalTier?: string }).approvalTier, 'strict')
  assert.equal(h.store.records.get('s9')?.launch_approval_tier, 'strict')
})

test('T015：跨实例对账接管（不带 opts）按记录的启动档', async () => {
  const h = crossInstance('auto')
  await h.registry.takeover('s9')
  assert.equal((h.adapter.opened[0] as { approvalTier?: string }).approvalTier, 'auto')
  const legacy = crossInstance()
  await legacy.registry.takeover('s9')
  assert.equal((legacy.adapter.opened[0] as { approvalTier?: string }).approvalTier, 'standard')
})

test('F018 design §5.5：sessionLaunchTier 只读报当前存活进程的启动档——续派不改；旧记录缺省 standard；进程退出或未知会话 → undefined', async () => {
  const { registry, store } = makeRegistry()
  await registry.start({ ...START, sessionId: 's1', approvalTier: 'strict' })
  assert.equal(await registry.sessionLaunchTier('s1'), 'strict')
  await registry.continue({ sessionId: 's1', prompt: '续', approvalTier: 'standard' })
  assert.equal(await registry.sessionLaunchTier('s1'), 'strict', '续派没有重新拉起进程：仍是启动档')
  const rec = store.records.get('s1')!
  const { launch_approval_tier: _drop, ...older } = rec
  store.records.set('s1', older as typeof rec)
  assert.equal(await registry.sessionLaunchTier('s1'), 'standard', 'F018 之前的记录没有启动档：按缺省 standard')
  assert.equal(await registry.sessionLaunchTier('nope'), undefined, '未知会话')

  const exited = await startedThenExited('strict')
  assert.equal(await exited.registry.sessionLaunchTier('s1'), undefined, '进程已退出：下次拉起按当时的档，不报旧档')
})
