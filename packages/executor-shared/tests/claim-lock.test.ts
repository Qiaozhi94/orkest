/**
 * F033 T034（`FR-011`、`AC-011`）— 执行器的启动接管以 Orkest 实例锁为前提：拿不到锁就不 claim、不接管。
 *
 * 锁服务（core-storage 的 `orkestInstanceLock`）经 cordis 可选注入：在时以它为准；不在（未装 core-storage）时维持现状。
 * 被拒时不碰所有权存储、不开写句柄，并留一行可读日志（带 pid 与锁文件路径的原文）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { afterAppReady, claimUnderLock, guardTakeoverWithLock, scheduleStartupClaim } from '../src/startup-claim.ts'
import type { InstanceLockLike } from '../src/startup-claim.ts'

const LOCKED: InstanceLockLike = {
  acquire: async () => ({ ok: false, message: '另一个 Orkest 实例（pid 42，锁文件 /d/orkest.lock）正在使用这份数据；确认它已退出后可删除该锁文件' }),
}
const FREE: InstanceLockLike = { acquire: async () => ({ ok: true }) }

test('拿不到锁：启动 claim 不执行，日志写明拒绝原因（pid 与锁文件路径）', async () => {
  const logs: string[] = []
  let claimed = 0
  const out = await claimUnderLock({ lock: () => LOCKED, claim: async () => { claimed++; return [] }, log: m => { logs.push(m) } })
  assert.equal(out.kind, 'locked')
  assert.equal(claimed, 0, '不得 claim 任何会话')
  assert.ok(logs.some(l => l.includes('pid 42') && l.includes('/d/orkest.lock') && l.includes('不接管')), logs.join('\n'))
})

test('持有锁：照常 claim 并返回结果', async () => {
  const out = await claimUnderLock({ lock: () => FREE, claim: async () => [{ sessionId: 's1', state: 'claimed' }], log: () => {} })
  assert.deepEqual(out, { kind: 'claimed', outcomes: [{ sessionId: 's1', state: 'claimed' }] })
})

test('锁服务不在（未装 core-storage）：维持现状，照常 claim', async () => {
  let claimed = 0
  const out = await claimUnderLock({ lock: () => undefined, claim: async () => { claimed++; return [] }, log: () => {} })
  assert.equal(out.kind, 'claimed')
  assert.equal(claimed, 1)
})

test('取锁抛错（锁文件不可写等）：不 claim，结算为失败并写明原因', async () => {
  const logs: string[] = []
  let claimed = 0
  const broken: InstanceLockLike = { acquire: async () => { throw new Error('无法创建实例锁 /ro/orkest.lock：EACCES') } }
  const out = await claimUnderLock({ lock: () => broken, claim: async () => { claimed++; return [] }, log: m => { logs.push(m) } })
  assert.equal(out.kind, 'failed')
  assert.equal(claimed, 0)
  assert.ok(logs.some(l => l.includes('/ro/orkest.lock')))
})

test('显式接管同样受锁约束：拿不到锁即拒绝，不调用底层接管（不拉起 CLI）', async () => {
  const calls: string[] = []
  const takeover = guardTakeoverWithLock(async id => { calls.push(id) }, () => LOCKED)
  await assert.rejects(takeover('ses_1'), /pid 42/)
  assert.equal(calls.length, 0, '不拉起 CLI')
  const free = guardTakeoverWithLock(async id => { calls.push(id) }, () => FREE)
  await free('ses_2')
  const absent = guardTakeoverWithLock(async id => { calls.push(id) }, () => undefined)
  await absent('ses_3')
  assert.deepEqual(calls, ['ses_2', 'ses_3'])
})

test('F033 T032：启动 claim 推迟到宿主就绪（appReady）之后；就绪前卸载则退订、此后不再 claim；没有 appReady 立即执行', () => {
  const listeners = new Set<() => void>()
  const appReady = { onReady(l: () => void) { listeners.add(l); return () => { listeners.delete(l) } } }
  const ran: string[] = []
  const off = afterAppReady(appReady, () => { ran.push('a') })
  assert.equal(ran.length, 0, '就绪前不执行')
  for (const l of listeners) l()
  assert.deepEqual(ran, ['a'], '就绪即执行')
  off()
  const off2 = afterAppReady(appReady, () => { ran.push('b') })
  off2()
  for (const l of listeners) l()
  assert.deepEqual(ran, ['a'], '就绪前已退订（宿主启动失败后卸载）→ 不执行')
  afterAppReady(undefined, () => { ran.push('c') })
  assert.deepEqual(ran, ['a', 'c'], '宿主没有 appReady（单测）→ 立即执行')
})

test('F033-CODE-004：锁服务一可用就 claim、不等 appReady（Web 服务在 appReady 之前就已监听）；就绪时不再 claim 第二次', () => {
  const ran: string[] = []
  const ready = new Set<() => void>()
  const appReady = { onReady(l: () => void) { ready.add(l); return () => { ready.delete(l) } } }
  let lockListener: (() => void) | undefined
  const off = scheduleStartupClaim({
    onLockService: run => { lockListener = run; return () => { lockListener = undefined } },
    hasLockService: () => lockListener !== undefined,
    appReady,
    run: () => { ran.push('claim') },
  })
  assert.deepEqual(ran, [], '锁服务还没装上：不 claim')
  lockListener!()
  assert.deepEqual(ran, ['claim'], '锁服务可用 → 立即 claim（appReady 尚未提交）')
  for (const l of ready) l()
  assert.deepEqual(ran, ['claim'], '宿主就绪：不重复 claim')
  off()
})

test('F033-CODE-004：没有锁服务（未装 core-storage）→ 宿主就绪后不带锁 claim；就绪前卸载 → 不 claim', () => {
  const ran: string[] = []
  const ready = new Set<() => void>()
  const appReady = { onReady(l: () => void) { ready.add(l); return () => { ready.delete(l) } } }
  const off = scheduleStartupClaim({ onLockService: () => () => {}, hasLockService: () => false, appReady, run: () => { ran.push('claim') } })
  assert.deepEqual(ran, [])
  for (const l of ready) l()
  assert.deepEqual(ran, ['claim'])
  off()
  const ran2: string[] = []
  const ready2 = new Set<() => void>()
  const off2 = scheduleStartupClaim({ onLockService: () => () => {}, hasLockService: () => false, appReady: { onReady(l: () => void) { ready2.add(l); return () => { ready2.delete(l) } } }, run: () => { ran2.push('claim') } })
  off2()
  for (const l of ready2) l()
  assert.deepEqual(ran2, [], '就绪前卸载即退订')
})

test('重叠重启：启动 claim 被锁拒后经 acquireWithin 等到锁 → 照常 claim；等满仍被拒 → 跳过', async () => {
  const claims: string[] = []
  const later = { acquire: async () => ({ ok: false as const, message: '另一个 Orkest 实例（pid 1）' }), acquireWithin: async () => ({ ok: true as const }) }
  const got = await claimUnderLock({ lock: () => later, claim: async () => { claims.push('claim'); return [] }, log: () => {} })
  assert.equal(got.kind, 'claimed')
  assert.deepEqual(claims, ['claim'])
  const never = { acquire: later.acquire, acquireWithin: later.acquire }
  assert.equal((await claimUnderLock({ lock: () => never, claim: async () => { claims.push('x'); return [] }, log: () => {} })).kind, 'locked')
  assert.deepEqual(claims, ['claim'], '等满仍被拒：不 claim')
})
