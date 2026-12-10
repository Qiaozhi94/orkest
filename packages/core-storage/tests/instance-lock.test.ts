/**
 * F033 T034（`FR-011`、`AC-011`）— Orkest 级实例锁：同一数据根只允许一个 Orkest 实例动用数据。
 *
 * 锁文件内容 `{ pid, startTime, hostname, token }`；「存活」= pid 在、启动时间与主机名都一致。pid 已死、pid 被复用
 * （启动时间不符）、主机名不符一律按残留锁回收；同进程重载（锁里是本进程签发的 token）直接沿用。
 * 事实（pid / 主机名 / 启动时间 / 存活）可注入，用来在一个测试进程里模拟「另一个进程」。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import * as CoreStorage from '../src/index.ts'
import { createInstanceLock, reclaimStaleMutex, startTimeOfPid } from '../src/instance-lock.ts'
import type { LockFacts } from '../src/instance-lock.ts'
import { bootRealDomain, tempRoot } from './support/real-domain.ts'

async function dir(): Promise<{ root: string; cleanup(): Promise<void> }> {
  const root = await mkdtemp(join(tmpdir(), 'orkest-lock-'))
  return { root, cleanup: () => rm(root, { recursive: true, force: true }) }
}

/** 一个「进程」的事实：pid / 主机名 / 启动时间表 / 存活表，token 登记表各自独立（不同进程互不认得对方的 token）。 */
function proc(pid: number, world: { alive: Set<number>; start: Map<number, string> }, hostname = 'host-a'): LockFacts {
  return { pid, hostname, isAlive: p => world.alive.has(p), startTimeOf: p => world.start.get(p), tokens: new Set<string>() }
}

function world(entries: readonly [number, string][]) {
  return { alive: new Set(entries.map(([p]) => p)), start: new Map(entries) }
}

test('空目录：acquire 成功，锁文件写 pid / 启动时间 / 主机名 / token；release 后文件消失', async () => {
  const d = await dir()
  try {
    const w = world([[100, '5000']])
    const lock = createInstanceLock({ path: join(d.root, 'orkest.lock'), facts: proc(100, w) })
    assert.deepEqual(await lock.acquire(), { ok: true })
    assert.equal(lock.held, true)
    const content = JSON.parse(await readFile(join(d.root, 'orkest.lock'), 'utf8')) as Record<string, unknown>
    assert.deepEqual([content.pid, content.startTime, content.hostname], [100, '5000', 'host-a'])
    assert.equal(typeof content.token, 'string')
    await lock.release()
    assert.equal(lock.held, false)
    assert.equal(existsSync(join(d.root, 'orkest.lock')), false)
  } finally { await d.cleanup() }
})

test('活锁：第二个实例被拒，拒绝带 pid 与锁文件路径，且提示确认对方已退出后可删除；锁文件不被改动', async () => {
  const d = await dir()
  try {
    const w = world([[100, '5000'], [200, '6000']])
    const path = join(d.root, 'orkest.lock')
    const first = createInstanceLock({ path, facts: proc(100, w) })
    assert.deepEqual(await first.acquire(), { ok: true })
    const before = await readFile(path, 'utf8')
    const second = createInstanceLock({ path, facts: proc(200, w) })
    const out = await second.acquire()
    assert.equal(out.ok, false)
    if (out.ok) return
    assert.equal(out.code, 'instance_locked')
    assert.equal(out.pid, 100)
    assert.equal(out.path, path)
    assert.match(out.message, /另一个 Orkest 实例（pid 100，锁文件 .*orkest\.lock）正在使用这份数据；确认它已退出后可删除该锁文件/)
    assert.equal(second.held, false)
    assert.equal(await readFile(path, 'utf8'), before, '被拒的一方不得改写锁文件')
    await second.release()
    assert.equal(existsSync(path), true, '没持有锁的一方 release 不得删掉别人的锁')
  } finally { await d.cleanup() }
})

test('残留锁回收：pid 已死 / pid 被复用（启动时间不符）/ 主机名不符 → 回收后本实例持有', async () => {
  const cases: readonly { name: string; owner: Record<string, unknown> }[] = [
    { name: 'pid 已死', owner: { pid: 300, startTime: '7000', hostname: 'host-a', token: 'dead' } },
    { name: 'pid 被复用', owner: { pid: 200, startTime: '1', hostname: 'host-a', token: 'reused' } },
    { name: '主机名不符', owner: { pid: 200, startTime: '6000', hostname: 'host-b', token: 'other-host' } },
  ]
  for (const c of cases) {
    const d = await dir()
    try {
      const path = join(d.root, 'orkest.lock')
      await writeFile(path, JSON.stringify(c.owner))
      const w = world([[100, '5000'], [200, '6000']])
      const lock = createInstanceLock({ path, facts: proc(100, w) })
      assert.deepEqual(await lock.acquire(), { ok: true }, c.name)
      const content = JSON.parse(await readFile(path, 'utf8')) as { pid: number }
      assert.equal(content.pid, 100, `${c.name}：锁换成本实例`)
    } finally { await d.cleanup() }
  }
})

test('锁文件内容坏掉（不是 JSON）→ 按残留回收', async () => {
  const d = await dir()
  try {
    const path = join(d.root, 'orkest.lock')
    await writeFile(path, '{not json')
    const lock = createInstanceLock({ path, facts: proc(100, world([[100, '5000']])) })
    assert.deepEqual(await lock.acquire(), { ok: true })
  } finally { await d.cleanup() }
})

test('同进程重载不自锁：上一次装载的锁还没释放，本进程新装载的锁实例沿用（改写为新 token）；旧装载释放不删新装载的锁（F033-CODE-003）', async () => {
  const d = await dir()
  try {
    const path = join(d.root, 'orkest.lock')
    const w = world([[100, '5000']])
    const facts = proc(100, w)
    const old = createInstanceLock({ path, facts })
    assert.deepEqual(await old.acquire(), { ok: true })
    const oldToken = (JSON.parse(await readFile(path, 'utf8')) as { token: string }).token
    const reloaded = createInstanceLock({ path, facts })
    assert.deepEqual(await reloaded.acquire(), { ok: true }, '锁里是本进程签发的 token → 视为本进程的锁')
    assert.notEqual((JSON.parse(await readFile(path, 'utf8')) as { token: string }).token, oldToken, '改写为新装载的 token')
    await old.release()
    assert.equal(existsSync(path), true, '旧装载释放：token 对不上，新装载的锁文件保留')
    assert.equal(reloaded.held, true)
    await reloaded.release()
    assert.equal(existsSync(path), false, '新装载释放后删除')
  } finally { await d.cleanup() }
})

test('F033-CODE-013（Round 4 回收互斥）：8 个实例同时回收同一残留锁，恰好一个持锁、锁文件属于它（反复 50 轮）', async () => {
  for (let round = 0; round < 50; round++) {
    const d = await dir()
    try {
      const path = join(d.root, 'orkest.lock')
      await writeFile(path, JSON.stringify({ pid: 999, startTime: '1', hostname: 'host-a', token: 'dead' }))
      const pids = [100, 101, 102, 103, 104, 105, 106, 107]
      const w = world(pids.map((p, i) => [p, String(5000 + i)] as [number, string]))
      const locks = pids.map(pid => createInstanceLock({ path, facts: proc(pid, w) }))
      const results = await Promise.all(locks.map(l => l.acquire()))
      assert.equal(results.filter(r => r.ok).length, 1, `第 ${round} 轮：恰好一个持锁 ${JSON.stringify(results.map(r => r.ok))}`)
      const holder = locks.findIndex(l => l.held)
      const content = JSON.parse(await readFile(path, 'utf8')) as { pid: number }
      assert.equal(content.pid, pids[holder], '锁文件属于持锁者')
      const { readdir } = await import('node:fs/promises')
      assert.deepEqual((await readdir(d.root)).sort(), ['orkest.lock'], '没有遗留的互斥 / 临时文件')
    } finally { await d.cleanup() }
  }
})

test('Round 4：回收互斥的持有者崩溃（互斥文件留下且已过期）→ 判过期回收，照常取锁；未过期则不碰', async () => {
  const d = await dir()
  try {
    const path = join(d.root, 'orkest.lock')
    await writeFile(path, JSON.stringify({ pid: 999, startTime: '1', hostname: 'host-a', token: 'dead' }))
    await writeFile(`${path}.reclaim`, 'crashed')
    const { utimes } = await import('node:fs/promises')
    const old = new Date(Date.now() - 60_000)
    await utimes(`${path}.reclaim`, old, old)
    const lock = createInstanceLock({ path, facts: proc(100, world([[100, '5000']])) })
    assert.deepEqual(await lock.acquire(), { ok: true })
    assert.equal(existsSync(`${path}.reclaim`), false)
  } finally { await d.cleanup() }
})
test('pid 与本进程相同但 token 不是本进程签发的（上一个同 pid 进程的残留）→ 回收', async () => {
  const d = await dir()
  try {
    const path = join(d.root, 'orkest.lock')
    await writeFile(path, JSON.stringify({ pid: 100, startTime: '5000', hostname: 'host-a', token: 'previous-boot' }))
    const lock = createInstanceLock({ path, facts: proc(100, world([[100, '5000']])) })
    assert.deepEqual(await lock.acquire(), { ok: true })
    const content = JSON.parse(await readFile(path, 'utf8')) as { token: string }
    assert.notEqual(content.token, 'previous-boot')
  } finally { await d.cleanup() }
})

test('acquire 幂等、并发合流：同一锁实例重复 / 并发调用只建一次文件', async () => {
  const d = await dir()
  try {
    const lock = createInstanceLock({ path: join(d.root, 'orkest.lock'), facts: proc(100, world([[100, '5000']])) })
    const results = await Promise.all([lock.acquire(), lock.acquire(), lock.acquire()])
    assert.deepEqual(results, [{ ok: true }, { ok: true }, { ok: true }])
    assert.deepEqual(await lock.acquire(), { ok: true })
  } finally { await d.cleanup() }
})

test('未配置路径（单测 / 旅程，没有 ProfileContext）：不设锁，acquire 直接放行', async () => {
  const lock = createInstanceLock({ path: undefined })
  assert.deepEqual(await lock.acquire(), { ok: true })
  assert.equal(lock.path, undefined)
  await lock.release()
})

test('锁文件不可写：acquire 抛错，写明路径与原因（由调用方结算为启动失败，不静默放行）', { skip: process.getuid?.() === 0 ? 'root 无视权限位' : false }, async () => {
  const d = await dir()
  try {
    const ro = join(d.root, 'ro')
    await mkdir(ro)
    await chmod(ro, 0o500)
    const lock = createInstanceLock({ path: join(ro, 'orkest.lock'), facts: proc(100, world([[100, '5000']])) })
    await assert.rejects(lock.acquire(), (e: Error) => e.message.includes(join(ro, 'orkest.lock')) && /EACCES|permission/i.test(e.message))
    await chmod(ro, 0o700)
  } finally { await d.cleanup() }
})

test('真实进程事实：本进程的启动时间可读（Linux 取 /proc/<pid>/stat 第 22 列），不存在的 pid 读不到', () => {
  if (process.platform !== 'linux') return
  const mine = startTimeOfPid(process.pid)
  assert.match(mine ?? '', /^\d+$/)
  assert.equal(startTimeOfPid(2 ** 22 + 12345), undefined)
})

test('插件：Config.lockPath 优先；缺省取 ProfileContext.dir 下的 orkest.lock；两者都没有不设锁', async () => {
  const tmp = await tempRoot()
  try {
    const configured = join(tmp.root, 'data', 'orkest.lock')
    await mkdir(join(tmp.root, 'data'), { recursive: true })
    const profileDir = join(tmp.root, 'profile')
    await mkdir(profileDir)
    for (const [label, config, profile, expected] of [
      ['配置优先', { lockPath: configured }, { dir: profileDir }, configured],
      ['缺省取 profile 目录', {}, { dir: profileDir }, join(profileDir, 'orkest.lock')],
      ['都没有', {}, undefined, undefined],
    ] as const) {
      const domain = await bootRealDomain(join(tmp.root, `storages-${label}`))
      if (profile !== undefined) domain.ctx.provide('profileContext', profile)
      await domain.ctx.plugin(CoreStorage, config)
      let svc: { path: string | undefined; acquire(): Promise<{ ok: boolean }> } | undefined
      for (let i = 0; i < 200 && svc === undefined; i++) {
        svc = domain.ctx.get('orkestInstanceLock') as typeof svc
        if (svc === undefined) await new Promise(r => setTimeout(r, 10))
      }
      assert.ok(svc, `${label}：orkestInstanceLock 已提供`)
      assert.equal(svc.path, expected, label)
      assert.deepEqual(await svc.acquire(), { ok: true })
      if (expected !== undefined) assert.equal(existsSync(expected), true, `${label}：锁文件已建`)
      await domain.dispose()
      if (expected !== undefined) assert.equal(existsSync(expected), false, `${label}：卸载释放锁`)
    }
  } finally { await tmp.cleanup() }
})

test('插件卸载：先关存储再释放锁（释放可等待：卸载完成时锁文件已删）', async () => {
  const tmp = await tempRoot()
  try {
    const path = join(tmp.root, 'orkest.lock')
    const domain = await bootRealDomain(join(tmp.root, 'storages'))
    await domain.ctx.plugin(CoreStorage, { lockPath: path })
    let svc: { acquire(): Promise<{ ok: boolean }> } | undefined
    for (let i = 0; i < 200 && svc === undefined; i++) {
      svc = domain.ctx.get('orkestInstanceLock') as typeof svc
      if (svc === undefined) await new Promise(r => setTimeout(r, 10))
    }
    await svc!.acquire()
    assert.equal(existsSync(path), true)
    await domain.dispose()
    assert.equal(existsSync(path), false)
  } finally { await tmp.cleanup() }
})

test('F033-CODE-002：锁被另一个活着的实例持有 → 存储不打开（不碰数据根），锁服务的 acquire 照样回 instance_locked', async () => {
  if (process.platform !== 'linux') return
  const tmp = await tempRoot()
  try {
    const path = join(tmp.root, 'orkest.lock')
    // 「另一个实例」：pid 1 恒存活，启动时间与主机名取真实值——按存活判定，不能回收。
    const { hostname } = await import('node:os')
    await writeFile(path, JSON.stringify({ pid: 1, hostname: hostname(), token: 'other', startTime: startTimeOfPid(1) }))
    const domain = await bootRealDomain(join(tmp.root, 'storages'))
    await domain.ctx.plugin(CoreStorage, { lockPath: path })
    let storage: CoreStorage.CoreStorageService | undefined
    for (let i = 0; i < 200 && storage === undefined; i++) {
      storage = domain.ctx.get('orkestCoreStorage') as typeof storage
      if (storage === undefined) await new Promise(r => setTimeout(r, 10))
    }
    assert.ok(storage, '服务照常提供（拒绝由 core-service 以结构化拒绝呈现）')
    assert.throws(() => storage!.store.get('rooms', 'rom_x'), /store is not open/u, '被拒的实例没有打开存储域')
    const lock = domain.ctx.get('orkestInstanceLock') as { acquire(): Promise<{ ok: boolean; code?: string }> }
    assert.equal((await lock.acquire()).code, 'instance_locked')
    await domain.dispose()
    assert.equal(JSON.parse(await readFile(path, 'utf8')).token, 'other', '别人的锁原样保留')
  } finally { await tmp.cleanup() }
})

test('F033-CODE-026：初始化时被拒、之后对方退出 → 经锁服务拿锁成功时先补开存储（不再报 store is not open）', async () => {
  if (process.platform !== 'linux') return
  const tmp = await tempRoot()
  try {
    const path = join(tmp.root, 'orkest.lock')
    const { hostname } = await import('node:os')
    await writeFile(path, JSON.stringify({ pid: 1, hostname: hostname(), token: 'other', startTime: startTimeOfPid(1) }))
    const domain = await bootRealDomain(join(tmp.root, 'storages'))
    await domain.ctx.plugin(CoreStorage, { lockPath: path })
    let storage: CoreStorage.CoreStorageService | undefined
    for (let i = 0; i < 200 && storage === undefined; i++) {
      storage = domain.ctx.get('orkestCoreStorage') as typeof storage
      if (storage === undefined) await new Promise(r => setTimeout(r, 10))
    }
    assert.throws(() => storage!.store.get('rooms', 'rom_x'), /store is not open/u, '被拒：存储未打开')
    // 对方退出（残留锁：pid 已不在）。
    await writeFile(path, JSON.stringify({ pid: 2 ** 22 + 12345, hostname: hostname(), token: 'gone', startTime: '1' }))
    const lock = domain.ctx.get('orkestInstanceLock') as { acquire(): Promise<{ ok: boolean }> }
    assert.deepEqual(await lock.acquire(), { ok: true })
    assert.equal(storage!.store.get('rooms', 'rom_x'), undefined, '拿锁成功即已补开存储')
    await storage!.store.put('rooms', { room_id: 'rom_late', title: 't', state: 'active', created_at: '2026-10-05T00:00:00.000Z' })
    await domain.dispose()
    assert.equal(existsSync(path), false, '卸载：关存储后放锁')
  } finally { await tmp.cleanup() }
})

test('F033-CODE-031：release 时锁文件已是别人的（同进程新装载改写过）→ 原样保留，不留临时文件', async () => {
  const d = await dir()
  try {
    const path = join(d.root, 'orkest.lock')
    const facts = proc(100, world([[100, '5000']]))
    const old = createInstanceLock({ path, facts })
    await old.acquire()
    const reloaded = createInstanceLock({ path, facts })
    await reloaded.acquire()
    const before = await readFile(path, 'utf8')
    await old.release()
    assert.equal(await readFile(path, 'utf8'), before, '新装载的锁内容不变')
    const { readdir } = await import('node:fs/promises')
    assert.deepEqual(await readdir(d.root), ['orkest.lock'], '没有遗留的 .release 临时文件')
    await reloaded.release()
    assert.deepEqual(await readdir(d.root), [])
  } finally { await d.cleanup() }
})

test('数据根还不存在（全新 profile 第一次启动）→ 取锁时自己建目录，不抛 ENOENT', async () => {
  const d = await dir()
  try {
    const path = join(d.root, 'not-yet', 'data', 'orkest.lock')
    const lock = createInstanceLock({ path, facts: proc(100, world([[100, '5000']])) })
    assert.deepEqual(await lock.acquire(), { ok: true })
    assert.equal(existsSync(path), true)
    const { statSync } = await import('node:fs')
    assert.equal(statSync(join(d.root, 'not-yet', 'data')).mode & 0o777, 0o700, 'F033-CODE-039：新建的锁目录是 0700')
    await lock.release()
  } finally { await d.cleanup() }
})

test('重叠重启：acquireWithin 被拒后退避重试，旧实例放锁即拿到；中止即返回当前结论', async () => {
  if (process.platform !== 'linux') return
  const tmp = await tempRoot()
  try {
    const path = join(tmp.root, 'orkest.lock')
    const { hostname } = await import('node:os')
    const held = JSON.stringify({ pid: 1, hostname: hostname(), token: 'old', startTime: startTimeOfPid(1) })
    await writeFile(path, held)
    const domain = await bootRealDomain(join(tmp.root, 'storages'))
    await domain.ctx.plugin(CoreStorage, { lockPath: path })
    let lock: { acquireWithin(o: { signal?: AbortSignal; delaysMs?: readonly number[] }): Promise<{ ok: boolean }> } | undefined
    for (let i = 0; i < 200 && lock === undefined; i++) {
      lock = domain.ctx.get('orkestInstanceLock') as typeof lock
      if (lock === undefined) await new Promise(r => setTimeout(r, 10))
    }
    // 旧实例 60ms 后退出（锁变成残留）。
    setTimeout(() => { void writeFile(path, JSON.stringify({ pid: 2 ** 22 + 12345, hostname: hostname(), token: 'gone', startTime: '1' })) }, 60)
    assert.deepEqual(await lock!.acquireWithin({ delaysMs: [30, 30, 30, 200] }), { ok: true })
    await domain.dispose()
    // 中止：另一个实例一直活着，abort 后立即返回拒绝。
    await writeFile(path, held)
    const d2 = await bootRealDomain(join(tmp.root, 'storages2'))
    await d2.ctx.plugin(CoreStorage, { lockPath: path })
    let lock2: typeof lock
    for (let i = 0; i < 200 && lock2 === undefined; i++) {
      lock2 = d2.ctx.get('orkestInstanceLock') as typeof lock
      if (lock2 === undefined) await new Promise(r => setTimeout(r, 10))
    }
    const ac = new AbortController()
    setTimeout(() => { ac.abort() }, 50)
    const started = Date.now()
    assert.equal((await lock2!.acquireWithin({ signal: ac.signal, delaysMs: [10_000] })).ok, false)
    assert.ok(Date.now() - started < 2000, '中止即返回')
    await d2.dispose()
  } finally { await tmp.cleanup() }
})

test('F033-CODE-038：acquireWithin 已中止即放弃——入口中止不取锁；拿到锁时已中止也按放弃结算', async () => {
  const tmp = await tempRoot()
  try {
    const path = join(tmp.root, 'orkest.lock')
    const domain = await bootRealDomain(join(tmp.root, 'storages'))
    await domain.ctx.plugin(CoreStorage, { lockPath: path })
    let lock: { acquireWithin(o: { signal?: AbortSignal; delaysMs?: readonly number[] }): Promise<{ ok: boolean }> } | undefined
    for (let i = 0; i < 200 && lock === undefined; i++) {
      lock = domain.ctx.get('orkestInstanceLock') as typeof lock
      if (lock === undefined) await new Promise(r => setTimeout(r, 10))
    }
    const ac = new AbortController()
    ac.abort()
    assert.equal((await lock!.acquireWithin({ signal: ac.signal })).ok, false, '已中止：放弃（即便锁是空闲的）')
    await domain.dispose()
  } finally { await tmp.cleanup() }
})

test('Round 4：别人持有回收互斥时不删残留锁（确定性守住「改动已存在的锁文件只在互斥里做」）；互斥释放后才回收', async () => {
  const d = await dir()
  try {
    const path = join(d.root, 'orkest.lock')
    const stale = JSON.stringify({ pid: 999, startTime: '1', hostname: 'host-a', token: 'dead' })
    await writeFile(path, stale)
    await writeFile(`${path}.reclaim`, 'someone-else') // 新鲜的互斥：另一个实例正在回收
    const lock = createInstanceLock({ path, facts: proc(100, world([[100, '5000']])) })
    const pending = lock.acquire()
    await new Promise(r => setTimeout(r, 80))
    assert.equal(await readFile(path, 'utf8'), stale, '互斥被别人持有：残留锁原样不动')
    await rm(`${path}.reclaim`)
    assert.deepEqual(await pending, { ok: true })
    assert.equal((JSON.parse(await readFile(path, 'utf8')) as { pid: number }).pid, 100)
  } finally { await d.cleanup() }
})

test('F033-CODE-049：互斥已过期但别人正持有第二级互斥（.gc，正在复核回收）→ 不删互斥、不动残留锁；gc 释放后才回收并取锁', async () => {
  const d = await dir()
  try {
    const path = join(d.root, 'orkest.lock')
    const stale = JSON.stringify({ pid: 999, startTime: '1', hostname: 'host-a', token: 'dead' })
    await writeFile(path, stale)
    await writeFile(`${path}.reclaim`, 'crashed')
    const { utimes } = await import('node:fs/promises')
    const old = new Date(Date.now() - 60_000)
    await utimes(`${path}.reclaim`, old, old)
    await writeFile(`${path}.reclaim.gc`, '') // 新鲜的 gc：另一个等待者正在复核
    const lock = createInstanceLock({ path, facts: proc(100, world([[100, '5000']])) })
    const pending = lock.acquire()
    // 占住 300ms：等待循环若不间隔（BUG-20261006005 补修前），4 轮 × 100 次重试在这段时间里早已空转耗尽、以「被占用」失败
    await new Promise(r => setTimeout(r, 300))
    assert.equal(existsSync(`${path}.reclaim`), true, 'gc 被别人持有：过期互斥原样不动（不各删各的）')
    assert.equal(await readFile(path, 'utf8'), stale)
    await rm(`${path}.reclaim.gc`)
    assert.deepEqual(await pending, { ok: true })
    assert.equal(existsSync(`${path}.reclaim`), false)
    assert.equal(existsSync(`${path}.reclaim.gc`), false)
  } finally { await d.cleanup() }
})

test('F033-CODE-049：reclaimStaleMutex 持 gc 时复核——互斥在判过期之后被别人重建（新鲜）就不删；仍过期才删；gc 持有者崩溃留下的过期 gc 被回收', async () => {
  const d = await dir()
  try {
    const mutex = join(d.root, 'orkest.lock.reclaim')
    const { utimes } = await import('node:fs/promises')
    const old = new Date(Date.now() - 60_000)
    await writeFile(mutex, 'fresh-owner') // 等待者判过期之后、复核之前，先到者已建出新互斥
    assert.equal(await reclaimStaleMutex(mutex, 10_000), false, '没删：返回 false，调用方要等一等再试')
    assert.equal(await readFile(mutex, 'utf8'), 'fresh-owner', '新鲜的互斥不被删（ABA）')
    await utimes(mutex, old, old)
    assert.equal(await reclaimStaleMutex(mutex, 10_000), true)
    assert.equal(existsSync(mutex), false, '复核仍过期：删')
    await writeFile(mutex, 'crashed')
    await utimes(mutex, old, old)
    await writeFile(`${mutex}.gc`, '')
    await utimes(`${mutex}.gc`, old, old)
    await reclaimStaleMutex(mutex, 10_000)
    assert.equal(existsSync(`${mutex}.gc`), false, '过期 gc 被回收')
    assert.equal(existsSync(mutex), true, '这一轮只回收 gc，互斥留到下一轮复核')
    await reclaimStaleMutex(mutex, 10_000)
    assert.equal(existsSync(mutex), false)
  } finally { await d.cleanup() }
})

test('F033-CODE-038 残余：acquire() 进行中开始卸载 → 拿到锁也不再补开存储', async () => {
  if (process.platform !== 'linux') return
  const tmp = await tempRoot()
  try {
    const path = join(tmp.root, 'orkest.lock')
    const { hostname } = await import('node:os')
    await writeFile(path, JSON.stringify({ pid: 1, hostname: hostname(), token: 'other', startTime: startTimeOfPid(1) }))
    const domain = await bootRealDomain(join(tmp.root, 'storages'))
    await domain.ctx.plugin(CoreStorage, { lockPath: path })
    let storage: CoreStorage.CoreStorageService | undefined
    let lock: { acquire(): Promise<{ ok: boolean }> } | undefined
    for (let i = 0; i < 200 && (storage === undefined || lock === undefined); i++) {
      storage = domain.ctx.get('orkestCoreStorage') as typeof storage
      lock = domain.ctx.get('orkestInstanceLock') as typeof lock
      if (storage === undefined || lock === undefined) await new Promise(r => setTimeout(r, 10))
    }
    await writeFile(path, JSON.stringify({ pid: 2 ** 22 + 12345, hostname: hostname(), token: 'gone', startTime: '1' }))
    const inFlight = lock!.acquire()
    const disposing = domain.dispose()
    await Promise.allSettled([inFlight, disposing])
    assert.throws(() => storage!.store.get('rooms', 'rom_x'), /store is not open/u, '卸载开始后没有补开存储')
  } finally { await tmp.cleanup() }
})
