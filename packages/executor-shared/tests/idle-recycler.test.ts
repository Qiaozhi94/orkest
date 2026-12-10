/**
 * F014 T012（spec FR-014 / TR-001；design §5「空闲回收」第一、二条）——空闲回收器。
 *
 * 锁：
 * - 空闲判定：进程存活 ∧ agent 空闲 ∧ 当前进程没有待答的审批 / 提问 ∧ 生效 `resume` 为 true ∧ 适配器有回收动词；任一不满足即清空计时；
 * - 连续空闲达到阈值才回收（按扫描观测计时）；阈值 0 = 关闭回收；
 * - 回收失败（进程拒绝退出）保留计时，下一次扫描重试；回收成功后清掉计时；
 * - 每次回收写一行日志（会话、执行器、空闲分钟数、结论）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { IdleRecycler, DEFAULT_IDLE_RECYCLE_MINUTES, type IdleRecyclerDeps } from '../src/idle-recycler.ts'
import type { RecycleResult } from '../src/recycle.ts'

interface FakeMember { alive: boolean; status: 'idle' | 'running'; pending: boolean; resume: boolean | undefined; recyclable: boolean }

function harness(members: Record<string, FakeMember>, options: { thresholdMinutes?: number; result?: RecycleResult } = {}) {
  let now = 0
  const recycled: string[] = []
  const logs: string[] = []
  const deps: IdleRecyclerDeps = {
    sessionIds: () => Object.keys(members),
    member: id => {
      const m = members[id]
      return m === undefined ? undefined : { alive: m.alive, idle: m.status === 'idle', hasPending: m.pending, resume: m.resume, recyclable: m.recyclable, executorId: 'claude-code' }
    },
    recycle: async id => { recycled.push(id); const r = options.result ?? 'recycled'; if (r === 'recycled') members[id]!.alive = false; return r },
    now: () => now,
    thresholdMinutes: options.thresholdMinutes ?? 15,
    log: line => logs.push(line),
  }
  return { recycler: new IdleRecycler(deps), advance: (minutes: number) => { now += minutes * 60_000 }, recycled, logs }
}

const IDLE: FakeMember = { alive: true, status: 'idle', pending: false, resume: true, recyclable: true }

test('缺省阈值 15 分钟', () => {
  assert.equal(DEFAULT_IDLE_RECYCLE_MINUTES, 15)
})

test('连续空闲达到阈值才回收；回收后写一行日志并清掉计时', async () => {
  const h = harness({ s1: { ...IDLE } })
  await h.recycler.scan()
  h.advance(14)
  await h.recycler.scan()
  assert.deepEqual(h.recycled, [], '14 分钟不回收')
  h.advance(1)
  await h.recycler.scan()
  assert.deepEqual(h.recycled, ['s1'])
  assert.equal(h.logs.length, 1)
  assert.match(h.logs[0] ?? '', /s1 · claude-code · 空闲 15 分钟 → 已回收/)
  await h.recycler.scan()
  assert.deepEqual(h.recycled, ['s1'], '已回收的不再回收')
})

test('中途有一轮在跑 / 有待答请求 → 计时清零，重新起算', async () => {
  const m = { ...IDLE }
  const h = harness({ s1: m })
  await h.recycler.scan()
  h.advance(10)
  m.status = 'running'
  await h.recycler.scan()
  m.status = 'idle'
  await h.recycler.scan()
  h.advance(10)
  m.pending = true
  await h.recycler.scan()
  m.pending = false
  await h.recycler.scan()
  h.advance(14)
  await h.recycler.scan()
  assert.deepEqual(h.recycled, [], '每次被打断都重新起算')
  h.advance(1)
  await h.recycler.scan()
  assert.deepEqual(h.recycled, ['s1'])
})

test('resume 为 false / 未知、没有回收动词、进程已不在 → 从不回收', async () => {
  const h = harness({
    zcode: { ...IDLE, resume: false },
    unknown: { ...IDLE, resume: undefined },
    novub: { ...IDLE, recyclable: false },
    dead: { ...IDLE, alive: false },
  })
  await h.recycler.scan()
  h.advance(60)
  await h.recycler.scan()
  assert.deepEqual(h.recycled, [])
})

test('阈值 0 = 关闭回收', async () => {
  const h = harness({ s1: { ...IDLE } }, { thresholdMinutes: 0 })
  await h.recycler.scan()
  h.advance(600)
  await h.recycler.scan()
  assert.deepEqual(h.recycled, [])
})

test('回收失败（进程拒绝退出）保留计时，下一次扫描重试', async () => {
  const h = harness({ s1: { ...IDLE } }, { result: 'failed' })
  await h.recycler.scan()
  h.advance(15)
  await h.recycler.scan()
  await h.recycler.scan()
  assert.deepEqual(h.recycled, ['s1', 's1'], '失败后下一次扫描立刻重试（计时没清）')
  assert.match(h.logs[0] ?? '', /→ 回收失败/)
})

test('注册表接线：idleFacts 只把当前进程的待答请求算进来；进程退出复活后，旧进程遗留的请求不再挡回收', async () => {
  const { fakeAdapter, fakePersistence, fakeSession, makeRegistry } = await import('./support/registry-harness.ts')
  const sessions = [fakeSession(), fakeSession()]
  for (const s of sessions) Object.assign(s, { recycle: async () => undefined })
  const base = fakeAdapter({ session: sessions[0] })
  let opens = 0
  const adapter = { ...base, async open() { opens += 1; return sessions[opens - 1] } } as unknown as typeof base
  const { registry } = makeRegistry(adapter, fakePersistence())
  const tick = () => new Promise<void>(resolve => { setTimeout(resolve, 10) })
  await registry.start({ executorId: 'codex', workspace: '/tmp/ws', prompt: 'x', sessionId: 's1' })
  sessions[0]!.emit({ kind: 'status', state: 'running', sessionId: 'cli-1', at: 1, elapsedMs: 0 } as never)
  sessions[0]!.emit({ kind: 'approval_request', requestId: 'r1', approvalKind: 'command', title: 't', at: 1, elapsedMs: 0 } as never)
  await tick()
  assert.equal(registry.idleFacts('s1')?.hasPending, true, '当前进程有待答审批')
  assert.equal(registry.idleFacts('s1')?.recyclable, true)
  assert.deepEqual(registry.memberSessionIds(), ['s1'])
  sessions[0]!.emit({ kind: 'status', state: 'exited', at: 2, elapsedMs: 0 } as never)
  await tick()
  await registry.takeover('s1')
  assert.equal(registry.idleFacts('s1')?.hasPending, false, '复活后旧进程遗留的待答请求不算')
  assert.equal(registry.idleFacts('nope'), undefined)
})

test('成员进程状态：运行中 / 空闲（带起点）/ 回收中 / 已回收；崩溃退出（非回收）不列；复活后回到运行中或空闲', async () => {
  const members: Record<string, FakeMember> = { s1: { ...IDLE }, s2: { ...IDLE, status: 'running' }, s3: { ...IDLE, alive: false } }
  const h = harness(members)
  const facts = (id: string) => ({ alive: members[id]!.alive, idle: members[id]!.status === 'idle', hasPending: false, resume: true, recyclable: true, executorId: 'claude-code' })
  await h.recycler.scan()
  assert.equal(h.recycler.stateOf('s1', facts('s1')), 'idle')
  assert.equal(h.recycler.idleSinceOf('s1'), 0)
  assert.equal(h.recycler.stateOf('s2', facts('s2')), 'running')
  assert.equal(h.recycler.stateOf('s3', facts('s3')), undefined, '崩溃退出不是回收，没有进程可列')
  h.advance(15)
  await h.recycler.scan()
  assert.equal(h.recycler.stateOf('s1', facts('s1')), 'recycled')
  members.s1!.alive = true
  assert.equal(h.recycler.stateOf('s1', facts('s1')), 'idle', '复活后回到空闲')
})

test('回收进行中报 recycling', async () => {
  const members: Record<string, FakeMember> = { s1: { ...IDLE } }
  let release!: () => void
  let now = 0
  const recycler = new IdleRecycler({
    sessionIds: () => ['s1'], now: () => now, thresholdMinutes: 1,
    member: () => ({ alive: members.s1!.alive, idle: true, hasPending: false, resume: true, recyclable: true, executorId: 'claude-code' }),
    recycle: async () => { await new Promise<void>(resolve => { release = resolve }); members.s1!.alive = false; return 'recycled' },
  })
  await recycler.scan()
  now += 60_000
  const scanning = recycler.scan()
  await new Promise(r => setTimeout(r, 5))
  assert.equal(recycler.stateOf('s1', { alive: true, idle: true, hasPending: false, resume: true, recyclable: true, executorId: 'claude-code' }), 'recycling')
  release()
  await scanning
  assert.equal(recycler.stateOf('s1', { alive: false, idle: true, hasPending: false, resume: true, recyclable: true, executorId: 'claude-code' }), 'recycled')
})

test('F014-CODE-003：两次扫描之间跑完一轮要重新起算，刚结束的成员不回收', async () => {
  const members: Record<string, FakeMember & { lastActivityAt?: number }> = { a: { ...IDLE } }
  let now = 0
  const recycled: string[] = []
  const recycler = new IdleRecycler({
    sessionIds: () => Object.keys(members),
    member: id => { const m = members[id]!; return { alive: m.alive, idle: true, hasPending: false, resume: true, recyclable: true, executorId: 'c', ...(m.lastActivityAt === undefined ? {} : { lastActivityAt: m.lastActivityAt }) } },
    recycle: async id => { recycled.push(id); return 'recycled' },
    now: () => now, thresholdMinutes: 15,
  })
  await recycler.scan()
  now = 14.5 * 60_000
  members['a']!.lastActivityAt = now // 这一轮在两次扫描之间跑完
  now = 15 * 60_000
  await recycler.scan()
  assert.deepEqual(recycled, [], '刚结束 30 秒，不回收')
  now = 29.6 * 60_000
  await recycler.scan()
  assert.deepEqual(recycled, ['a'], '从最近活动起算满阈值才回收')
})

test('F014-CODE-017 / 025：动词还没结束——扫描跳过不再调回收、行显示回收中；迟到退出后显示已回收', async () => {
  let recycling = false
  let alive = true
  let calls = 0
  const facts = () => ({ alive, idle: true, hasPending: false, resume: true, recyclable: true, executorId: 'c', ...(recycling ? { recycling: true } : {}) })
  let now = 0
  const recycler = new IdleRecycler({
    sessionIds: () => ['a'], member: () => facts(),
    recycle: async () => { calls += 1; recycling = true; return 'failed' },
    now: () => now, thresholdMinutes: 15,
  })
  await recycler.scan()
  now = 16 * 60_000
  await recycler.scan()
  assert.equal(calls, 1)
  assert.equal(recycler.stateOf('a', facts()), 'recycling', '行状态看标记')
  now = 40 * 60_000
  await recycler.scan()
  assert.equal(calls, 1, '动词没结束不再调')
  recycling = false
  alive = false
  assert.equal(recycler.stateOf('a', facts()), 'recycled', '迟到退出后显示已回收')
})
