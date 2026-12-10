/**
 * F052 T034（`FR-011`, `AC-008`；design §4「严格档拒绝点」第 2、3 条、§7「新增：严格档入口漏判」）—— 目标执行器不支持作用域当前
 * 审批档（执行器描述 `unsupported_tiers`）时，#40 入口清单上的每个派工入口提前以 `tier_unsupported` 拒绝（零写入），交付前段以同名
 * Core 自有码经 `endBeforeHandoff` 结算（#13，不调执行器、不进 handing_off）。每个入口的断言都选在「去掉该入口的判定、只剩交付前段
 * 兜底」时会变的那一处（例如零写入 / 推荐仍是 proposed / 调用失败原因），去掉任一入口的判定即红。
 * 替身执行器里 dsh 原生声明 `unsupported_tiers: ['strict']`（与真实适配器一致）；Codex 不声明——同档下照常，证明只按描述判。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { dispatchStartOperationIdOf, executionIdOf } from '@qiaozhi/orkest-core-domain'
import type { ApprovalTier, Dispatch } from '@qiaozhi/orkest-core-domain'

import { confirmBySend } from '../src/confirm-by-send.ts'
import { CoordinatorService, nativeRefOf } from '../src/logic.ts'
import type { ComboFact, NativeCarrier, Rejection } from '../src/logic.ts'
import { CODEX, DEFAULT_FACTS, NATIVE_FACTS, NATIVE_MEMBER, at, dispatchHarness } from './support/dispatch-harness.ts'
import { SCOPE_GATE_ENTRIES, TIER_GATE_ENTRIES, bodyOf } from './support/dispatch-entries.ts'
import { DSH_NATIVE_STRICT_REASON } from './support/fake-executors.ts'
import { lifecycleHarness } from './support/lifecycle-harness.ts'
import { answered, executionOf, reload } from './support/mode-harness.ts'

type H = Awaited<ReturnType<typeof dispatchHarness>>
const FACTS: readonly ComboFact[] = [...DEFAULT_FACTS, ...NATIVE_FACTS]
const MESSAGE = `dsh不支持严格档：${DSH_NATIVE_STRICT_REASON}`
const ROUTE = { provider: 'deepseek', model: 'deepseek-v4' }

async function harness() {
  const h = await dispatchHarness({ f005: { facts: () => FACTS } })
  h.executors.register('dsh-native')
  return h
}

async function setTier(h: H, tier: ApprovalTier): Promise<void> {
  const task = h.f.store.get('tasks', h.task.task_id)!
  await h.f.store.put('tasks', { ...task, approval_tier: tier })
}

const code = (r: unknown): string | undefined => (typeof r === 'object' && r !== null && 'code' in r ? (r as Rejection).code : undefined)
const tierRejected = (r: unknown, label: string): void => {
  assert.equal(code(r), 'tier_unsupported', `${label}：${JSON.stringify(r)}`)
  assert.equal((r as Rejection).message, MESSAGE, `${label}：原因由执行器给，Core 写执行器名与档名`)
}
const sendTo = (h: H, id: string, comboRef = NATIVE_MEMBER.comboRef) => h.dispatch.send({ roomId: h.room.room_id, clientMessageId: id, body: '干活', mentions: [{ comboRef }], mode: 'implement' })

async function propose(h: H, sourceId: string, notBefore?: number): Promise<Dispatch | Rejection> {
  return h.dispatch.propose({
    roomId: h.room.room_id, origin: 'member_recommended', sourceId, comboRef: NATIVE_MEMBER.comboRef, mode: 'implement', instruction: '接着做',
    recommendation: { source: 'member', suggestion_id: sourceId, action: notBefore === undefined ? 'next_member' : 'pause_until_quota', rule: 'member_handoff', reason: 'r' },
    ...(notBefore === undefined ? {} : { notBefore }),
  })
}

test('普通发送（sendInQueue）：严格档 @ dsh 原生 → tier_unsupported，消息与派工都不写；同档 @ Codex 照常；标准档 @ dsh 原生照常', async () => {
  const h = await harness()
  try {
    await setTier(h, 'strict')
    const before = [h.f.store.list('messages').length, h.f.store.list('dispatches').length]
    tierRejected(await sendTo(h, 'm-1'), 'send')
    assert.deepEqual([h.f.store.list('messages').length, h.f.store.list('dispatches').length], before, '零写入（去掉入口判定时消息与派工已写、到交付才失败）')
    assert.ok((await sendTo(h, 'm-2', CODEX.comboRef)).ok, '不声明的执行器同档照常')
    await setTier(h, 'standard')
    assert.ok((await sendTo(h, 'm-3')).ok)
  } finally { await h.f.close() }
})

test('交付前段（deliver）：入口之后才改成严格档 → 以 tier_unsupported 结算（原因进 failure_detail），不进 handing_off、不调执行器', async () => {
  const h = await harness()
  try {
    const sent = await sendTo(h, 'm-1')
    assert.ok(sent.ok, JSON.stringify(sent))
    const d = sent.dispatches[0]!
    await setTier(h, 'strict')
    await h.elapse()
    const done = reload(h, d.dispatch_id)
    assert.deepEqual([done.state, done.failure_code, done.failure_detail], ['failed', 'tier_unsupported', MESSAGE])
    assert.notEqual(h.f.store.get('operations', dispatchStartOperationIdOf(d.dispatch_id))?.phase, 'handing_off')
    assert.equal(h.executors.calls.start.length, 0, '不按标准档拉起')
  } finally { await h.f.close() }
})

test('落推荐（proposeRecommendation，含排期推荐）：严格档下目标是 dsh 原生 → tier_unsupported，不落推荐', async () => {
  const h = await harness()
  try {
    await setTier(h, 'strict')
    tierRejected(await propose(h, 'hs-1'), 'propose')
    tierRejected(await propose(h, 'hs-2', Date.UTC(2026, 9, 12, 12)), 'propose(not_before)')
    assert.equal(h.f.store.list('dispatches').length, 0)
  } finally { await h.f.close() }
})

test('推荐确认（startProposed）：标准档落下的推荐、改成严格档后原样确认 / 修改后确认 → tier_unsupported，推荐仍是 proposed、不开交付 operation', async () => {
  const h = await harness()
  const coordinator = new CoordinatorService({ ...h.f, comboFacts: async () => FACTS, executors: h.executors }, h.dispatch)
  coordinator.attach()
  try {
    const rec = await propose(h, 'hs-1') as Dispatch
    await setTier(h, 'strict')
    tierRejected(await coordinator.confirm(rec.dispatch_id, { idempotencyKey: 'c-1' }), 'confirm')
    tierRejected(await coordinator.confirmModified(rec.dispatch_id, { idempotencyKey: 'c-2', instruction: '改一下' }), 'confirmModified')
    assert.equal(reload(h, rec.dispatch_id).state, 'proposed', '去掉入口判定时推荐已进 pending_start、到交付才失败')
    assert.equal(h.f.store.get('operations', dispatchStartOperationIdOf(rec.dispatch_id)), undefined)
    // 修改后确认换成 Codex：按最终组合判，照常确认。
    const switched = await coordinator.confirmModified(rec.dispatch_id, { idempotencyKey: 'c-3', comboRef: CODEX.comboRef })
    assert.equal(code(switched), undefined, JSON.stringify(switched))
  } finally { await h.f.close() }
})

test('按推荐发送（confirmBySend）：严格档 @ dsh 原生 → tier_unsupported，确认之前就拒（不调修改后确认、不写确认消息）', async () => {
  const h = await harness()
  try {
    const rec = await propose(h, 'hs-1') as Dispatch
    await setTier(h, 'strict')
    let confirmCalls = 0
    const out = await confirmBySend({ ...h.f, executors: h.executors }, async () => { confirmCalls += 1; return rec }, {
      roomId: h.room.room_id, clientMessageId: 'c-1', body: '按推荐', mentions: [{ comboRef: NATIVE_MEMBER.comboRef }], recommendationId: rec.dispatch_id,
    })
    tierRejected(out, 'confirmBySend')
    assert.equal(confirmCalls, 0, '去掉入口判定时会交给修改后确认')
  } finally { await h.f.close() }
})

test('排期到点检查（recordScheduleCheck）：严格档下目标是 dsh 原生 → 不落检查结果；标准档照常落', async () => {
  const h = await harness()
  try {
    const notBefore = Date.UTC(2026, 9, 12, 12)
    const sched = await propose(h, 'hs-1', notBefore) as Dispatch
    const check = { notBefore: sched.not_before!, at: h.f.now(), result: 'recovered' as const }
    await setTier(h, 'strict')
    assert.equal(await h.dispatch.recordScheduleCheck(sched.dispatch_id, check), undefined)
    assert.equal(reload(h, sched.dispatch_id).schedule_check, undefined, '不催用户确认一条注定被拒的推荐')
    await setTier(h, 'standard')
    assert.ok(await h.dispatch.recordScheduleCheck(sched.dispatch_id, check))
    assert.equal(reload(h, sched.dispatch_id).schedule_check?.result, 'recovered')
  } finally { await h.f.close() }
})

test('换会话（rotateInQueue）：标准档派过的 dsh 原生成员、改成严格档后换会话 → tier_unsupported，不建摘要派工', async () => {
  const h = await harness()
  try {
    const d = await answered(h, 'm-1', 'implement', '做完了', [NATIVE_MEMBER.comboRef])
    assert.ok(executionOf(h, d.dispatch_id))
    await setTier(h, 'strict')
    const before = h.f.store.list('dispatches').length
    tierRejected(await h.dispatch.rotateMemberSession({ roomId: h.room.room_id, participantId: d.target_participant_id, idempotencyKey: 'r-1' }), 'rotate')
    assert.equal(h.f.store.list('dispatches').length, before, '去掉入口判定时摘要派工已建、到交付才失败')
  } finally { await h.f.close() }
})

test('协调调用（runCoordinatorCall / askCoordinator）：严格档下 dsh 原生在候选里判为不可用——协调者推荐它即 invalid_recommendation，不落推荐；标准档照常推荐', async () => {
  const h = await harness()
  let script: unknown
  const llm: NativeCarrier = { routes: async () => ({ routes: [ROUTE], unlisted: [] }), defaultRoute: async () => ROUTE, recommend: async () => ({ toolArgs: script }) }
  const coordinator = new CoordinatorService({ ...h.f, comboFacts: async () => FACTS, executors: h.executors, llm, defaultCarrier: () => nativeRefOf(ROUTE) }, h.dispatch)
  coordinator.attach()
  try {
    const subject = await answered(h, 'm-1', 'implement', '安装段写好了')
    script = { action: 'next_member', instruction: '接着做', combo_ref: NATIVE_MEMBER.comboRef, mode: 'implement', reason: '换个组合' }
    await setTier(h, 'strict')
    const strict = await coordinator.askCoordinator(h.room.room_id, { reason: 'user_asked', about: subject.dispatch_id, idempotencyKey: 'ask-1' } as never)
    assert.equal(code(strict), undefined, JSON.stringify(strict))
    const call = strict as { outcome: string; failure_reason?: string }
    assert.equal(call.outcome, 'failed')
    assert.match(call.failure_reason ?? '', /^invalid_recommendation: /u, '候选里已判为不可用（去掉入口判定时落推荐才被拒：propose_rejected: tier_unsupported）')
    assert.equal(h.f.store.list('dispatches').filter(d => d.state === 'proposed').length, 0)
    await setTier(h, 'standard')
    const standard = await coordinator.askCoordinator(h.room.room_id, { reason: 'user_asked', about: subject.dispatch_id, idempotencyKey: 'ask-2' } as never) as { outcome: string; failure_reason?: string }
    assert.equal(standard.outcome, 'recommended', standard.failure_reason)
  } finally { await h.f.close() }
})

test('新会话（startRoom）：严格档独立会话 / 严格档任务里新建会话 @ dsh 原生 → tier_unsupported，不建 Room（零写入）；标准档照常', async () => {
  const x = await lifecycleHarness()
  x.h.executors.register('dsh-native')
  const counts = () => ['rooms', 'participants', 'messages', 'dispatches', 'idempotency'].map(t => x.h.f.store.list(t as 'rooms').length)
  const start = (key: string, over: Record<string, unknown>) => x.lifecycle.startRoom({ body: '帮我看看', mentions: [{ comboRef: NATIVE_MEMBER.comboRef }], mode: 'discuss', clientMessageId: key, idempotencyKey: key, ...over } as never)
  try {
    const before = counts()
    tierRejected(await start('k-1', { approvalTier: 'strict' }), 'startRoom(独立)')
    const task = x.h.f.store.get('tasks', x.h.task.task_id)!
    await x.h.f.store.put('tasks', { ...task, approval_tier: 'strict' })
    tierRejected(await start('k-2', { taskId: x.h.task.task_id }), 'startRoom(任务内)')
    assert.deepEqual(counts(), before, '去掉入口判定时 Room、消息与派工已写')
    const ok = await start('k-3', { approvalTier: 'standard' })
    assert.equal(code(ok), undefined, JSON.stringify(ok))
  } finally { await x.h.f.close() }
})

test('结构：严格档入口表与 #40 作用域闸入口表逐一相同；每个入口的函数体调用它登记的闸（或经登记的另一入口判）', () => {
  const scopeKeys = SCOPE_GATE_ENTRIES.map(([file, name]) => `${file} ${name}`).sort()
  assert.deepEqual(Object.keys(TIER_GATE_ENTRIES).sort(), scopeKeys, '新增派工入口须同时登记作用域闸与严格档闸')
  for (const [key, rule] of Object.entries(TIER_GATE_ENTRIES)) {
    const [file, name] = key.split(' ') as [string, string]
    const body = bodyOf(readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8'), name)
    if ('gate' in rule) assert.ok(body.includes(rule.gate), `${key} 没有调用 ${rule.gate}`)
    else {
      assert.ok(TIER_GATE_ENTRIES[rule.via] !== undefined && 'gate' in TIER_GATE_ENTRIES[rule.via]!, `${key} 所经的 ${rule.via} 须登记了闸`)
      assert.ok(body.includes(rule.call), `${key} 没有经 ${rule.call} 走到 ${rule.via}`)
    }
  }
})

test('交付前段按本次冻结的档判（#27）：执行 id 未写、状态机走 assembly_failed（不借 start_rejected）', async () => {
  const h = await harness()
  try {
    await setTier(h, 'standard')
    const sent = await sendTo(h, 'm-1')
    assert.ok(sent.ok)
    await setTier(h, 'strict')
    await h.elapse()
    const d = reload(h, sent.dispatches[0]!.dispatch_id)
    assert.equal(h.f.store.get('executions', executionIdOf(d.dispatch_id)), undefined)
    assert.equal(d.failure_code, 'tier_unsupported')
    void at
  } finally { await h.f.close() }
})
