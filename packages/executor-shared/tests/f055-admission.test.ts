/**
 * F055 T005 [TEST]（AC-003 / AC-004 / AC-005；F055-DOC-002）：
 * 执行器共享层统一准入红灯——验证 dsh 直接 followup / steer / inject、冷热 takeover 续派、
 * Core 已授予占位的 operationId 复用，以及无 Core 独立 profile 的向后兼容。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import { isAdmissionRejectionError } from '@qiaozhi/orkest-contracts'
import type { ActiveAdmissionLease, AdmissionDecision, AdmissionRejectionCode, AdmissionTarget, OrkestAdmissionService } from '@qiaozhi/orkest-contracts'

import type { ExecutorAgent } from '../src/agent.ts'
import { newOwnedSession } from '../src/owned-session.ts'
import { descriptor, fakeAdapter, fakePersistence, fakeSession, makeRegistry } from './support/registry-harness.ts'

const EXECUTOR = 'codex-work'
const SESSION = 'f055-direct-room'
const THREAD = 'f055-thread-1'

class FakeAdmission implements OrkestAdmissionService {
  readonly calls: AdmissionTarget[] = []
  readonly active = new Map<string, ActiveAdmissionLease>()
  denyCode: AdmissionRejectionCode | undefined
  denyReason = '家族正在退役，暂停新轮次'
  private seq = 0

  async acquire(target: AdmissionTarget): Promise<AdmissionDecision> {
    this.calls.push(target)
    if (target.kind === 'reconcile_readonly') {
      return { ok: true, lease: { leaseId: `ro_${++this.seq}`, executorId: target.executorId, familyId: 'codex', accountId: 'work', reused: true, release() {} } }
    }
    if (target.operationId !== undefined && [...this.active.values()].some(l => l.operationId === target.operationId)) {
      return { ok: true, lease: { leaseId: `reuse_${++this.seq}`, executorId: target.executorId, familyId: 'codex', accountId: 'work', operationId: target.operationId, reused: true, release() {} } }
    }
    if (this.denyCode !== undefined) return { ok: false, code: this.denyCode, reason: this.denyReason }
    const leaseId = `lease_${++this.seq}`
    this.active.set(leaseId, { leaseId, executorId: target.executorId, familyId: 'codex', accountId: 'work', sessionId: target.sessionId, executionId: target.executionId, kind: target.kind, operationId: target.operationId, acquiredAt: '2026-12-20T00:00:00Z' })
    return {
      ok: true,
      lease: {
        leaseId, executorId: target.executorId, familyId: 'codex', accountId: 'work', operationId: target.operationId, reused: false,
        release: () => { this.active.delete(leaseId) },
      },
    }
  }

  checkSync(_executorId: string) {
    return this.denyCode === undefined ? { allowed: true } : { allowed: false, code: this.denyCode, reason: this.denyReason }
  }

  activeLeasesOf(familyId: string): readonly ActiveAdmissionLease[] {
    return [...this.active.values()].filter(l => l.familyId === familyId)
  }
}

async function until(predicate: () => boolean): Promise<void> {
  for (let i = 0; i < 80 && !predicate(); i++) await delay(5)
  assert.ok(predicate(), '等待异步事件或日志超时')
}

function attachAdmission(registry: { setAdmission(s: OrkestAdmissionService | undefined): void }, admission: OrkestAdmissionService): void {
  assert.equal(typeof registry.setAdmission, 'function', 'ExecutorRegistry 必须暴露 setAdmission 接线点供 Core 准入服务挂载')
  registry.setAdmission(admission)
}

test('F055 T005：家族停用/退役时，dsh 直接 followup、steer 与 inject 全部被准入闸拦截，不得送进 CLI', async t => {
  const session = fakeSession(EXECUTOR)
  const adapter = fakeAdapter({ descriptor: descriptor({ id: EXECUTOR }), session })
  const h = makeRegistry(adapter, fakePersistence())
  const admission = new FakeAdmission()
  attachAdmission(h.registry, admission)
  t.after(() => session.dispose())

  await h.registry.start({ executorId: EXECUTOR, sessionId: SESSION, workspace: '/repo', prompt: '首轮' })
  session.emit({ kind: 'status', state: 'running', sessionId: THREAD, at: 1, elapsedMs: 0 })
  await until(() => h.store.records.get(SESSION)?.cliSessionId === THREAD)

  admission.denyCode = 'family_draining'
  const agent = h.registered[0] as ExecutorAgent

  // 运行中直接 steer / inject 必须被准入闸拒绝（修复 F055-DOC-002 绕过缺口）
  await assert.rejects(() => agent.steerAndWait({ source: { kind: 'user', rpcId: 'st-1' }, content: [{ type: 'text', text: '越权引导' }] }), isAdmissionRejectionError)
  agent.inject({ source: { kind: 'user', rpcId: 'inj-1' }, content: [{ type: 'text', text: '越权注入' }] })
  assert.deepEqual(session.steers, [], '退役期间直接 steer / inject 不得送到会话')

  // 空闲后直接 followup 也必须被拒绝
  session.emit({ kind: 'status', state: 'idle', at: 2, elapsedMs: 0 })
  await until(() => h.registry.idleFacts(SESSION)?.idle === true)
  agent.followup({ source: { kind: 'user', rpcId: 'fu-1' }, content: [{ type: 'text', text: '越权续派' }] })
  await until(() => admission.calls.some(c => c.kind === 'direct_followup'))
  assert.deepEqual(session.prompts, [], '退役期间直接 followup 不得送到 CLI')
})

test('F055 T005：冷热 takeover 续派均过准入闸；Core 已授予的 admissionOperationId 复用占位不重复记账', async t => {
  const session = fakeSession(EXECUTOR)
  const adapter = fakeAdapter({ descriptor: descriptor({ id: EXECUTOR }), session })
  let takeovers = 0
  const h = makeRegistry(adapter, fakePersistence(), {}, { takeover: async () => { takeovers++ } })
  const admission = new FakeAdmission()
  attachAdmission(h.registry, admission)
  t.after(() => session.dispose())

  // 冷接管：家族待重登时拒绝非只读续派接管，但放行对账只读接管
  await h.store.upsert(newOwnedSession(SESSION, EXECUTOR, 'local', 1, THREAD, '/repo'))
  admission.denyCode = 'account_reauth_required'
  await assert.rejects(() => h.registry.takeover(SESSION), isAdmissionRejectionError)
  assert.equal(takeovers, 0)
  await h.registry.takeover(SESSION, { readonlyForReconcile: true })
  assert.equal(takeovers, 1)
  assert.ok(admission.calls.some(c => c.kind === 'reconcile_readonly'))

  // Core 预先取得占位后带 admissionOperationId 调用 start/continue，复用同一占位不重复新增
  admission.denyCode = undefined
  const pre = await admission.acquire({ executorId: EXECUTOR, sessionId: 's-reuse', kind: 'dispatch', operationId: 'op-core-1' })
  assert.ok(pre.ok)
  assert.equal(admission.active.size, 1)
  await h.registry.start({ executorId: EXECUTOR, sessionId: 's-reuse', workspace: '/repo', prompt: '复用占位', admissionOperationId: 'op-core-1' })
  assert.equal(admission.active.size, 1, '带 Core operationId 的 start 不得重复记账第二条占位')
  pre.lease.release()
  assert.equal(admission.active.size, 0)
})

test('F055-CODE-007：dsh 直接续派在适配器受理后、轮次进入终态前持续留在活跃占位清单中，终态后释放', async t => {
  const session = fakeSession('codex')
  const adapter = fakeAdapter({ descriptor: descriptor({ id: 'codex' }), session })
  const h = makeRegistry(adapter, fakePersistence())
  const admission = new FakeAdmission()
  attachAdmission(h.registry, admission)
  t.after(() => session.dispose())

  await h.registry.start({ executorId: 'codex', sessionId: SESSION, workspace: '/repo', prompt: '首轮' })
  session.emit({ kind: 'status', state: 'idle', sessionId: THREAD, at: 1, elapsedMs: 0 })
  await until(() => h.registry.idleFacts(SESSION)?.idle === true)

  const agent = h.registered[0] as ExecutorAgent
  agent.followup({ source: { kind: 'user', rpcId: 'fu-hold' }, content: [{ type: 'text', text: '直接续派保持占位' }] })
  await until(() => session.prompts.length === 1)

  // 关键断言：适配器已受理（followupAndWait 已返回），但轮次尚未进入终态 idle，占位绝不可提前释放！
  await delay(20)
  assert.equal(admission.activeLeasesOf('codex').length, 1, '直接续派在终态到达前必须留在退役等待清单中')
  assert.equal(admission.activeLeasesOf('codex')[0]?.kind, 'direct_followup')

  // 轮次进入终态空闲后，占位才释放
  session.emit({ kind: 'status', state: 'idle', at: 2, elapsedMs: 10 })
  await until(() => admission.activeLeasesOf('codex').length === 0)
})

test('F055-CODE-007：直接续派与 takeover 向准入服务传递历史会话的 lifecycle_generation 供代次校验', async t => {
  const session = fakeSession('codex')
  const adapter = fakeAdapter({ descriptor: descriptor({ id: 'codex' }), session })
  const h = makeRegistry(adapter, fakePersistence())
  const admission = new FakeAdmission()
  const origAcquire = admission.acquire.bind(admission)
  admission.acquire = async target => {
    const res = await origAcquire(target)
    if (!res.ok) return res
    return { ok: true, lease: { ...res.lease, generation: 1 } }
  }
  attachAdmission(h.registry, admission)
  t.after(() => session.dispose())

  await h.registry.start({ executorId: 'codex', sessionId: SESSION, workspace: '/repo', prompt: '首轮' })
  session.emit({ kind: 'status', state: 'idle', sessionId: THREAD, at: 1, elapsedMs: 0 })
  await until(() => h.registry.idleFacts(SESSION)?.idle === true)
  assert.equal(h.store.records.get(SESSION)?.lifecycle_generation, 1, 'start 应把当前家族代次落盘到 owned_sessions')

  // 直接续派应把历史会话的 lifecycle_generation=1 传给 admission.acquire
  const agent = h.registered[0] as ExecutorAgent
  agent.followup({ source: { kind: 'user', rpcId: 'fu-gen' }, content: [{ type: 'text', text: '带代次续派' }] })
  await until(() => admission.calls.some(c => c.kind === 'direct_followup'))
  const directCall = admission.calls.find(c => c.kind === 'direct_followup')
  assert.equal(directCall?.generation, 1, '直接续派必须传递历史会话代次供 Core 校验')

  session.emit({ kind: 'status', state: 'idle', at: 2, elapsedMs: 10 })
  await until(() => admission.activeLeasesOf('codex').length === 0)

  // takeover 也必须传递历史会话代次
  await h.registry.takeover(SESSION)
  const takeoverCall = admission.calls.find(c => c.kind === 'takeover_resume')
  assert.equal(takeoverCall?.generation, 1, 'takeover 必须传递历史会话代次供 Core 校验')
})
