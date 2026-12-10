/**
 * F016 T007（`TR-001`, `NFR-002`, `AC-013`；design §4「Event / Trace Contract」与 T005 核对结论）。
 *
 * - 派工终态（派工服务的终态钩子）→ 先等该执行在途的 handoff 受理 → 至少一条建议带收下的 evidence 且有任务时发
 *   `orkest/evidence-declared`：`{ execution_id, dispatch_id, task_id, suggestion_ids }`（按 call_seq）；没有 evidence 不发。
 * - 对账：`listEvidenceDeclared({ since })` 按记录派生（建议带收下的 evidence ∧ 派工已终态 ∧ 有任务），`since` 按结算时刻过滤；
 *   `declaredEvidenceOf(executionId)` 给插件读各次调用的动作与收下的 evidence（没有收下条目的调用也列，evidence 为空）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { executionIdOf, handoffSuggestionIdOf } from '@qiaozhi/orkest-core-domain'

import { attachEvidenceDeclared, declaredEvidenceOf, listEvidenceDeclared } from '../src/evidence-declared.ts'
import type { EvidenceDeclaredEvent } from '../src/evidence-declared.ts'
import { DispatchService, TaskService, startDispatch } from '../src/logic.ts'
import type { ComboFact } from '../src/logic.ts'
import { coreFixture, until } from './support/core.ts'
import { CLAUDE, CODEX, DEFAULT_FACTS, at, dispatchHarness } from './support/dispatch-harness.ts'
import { FakeExecutors, ManualTimers } from './support/fake-executors.ts'
import { delivered, executionOf } from './support/mode-harness.ts'
import { fakeScratch } from './support/fake-scratch.ts'

type H = Awaited<ReturnType<typeof dispatchHarness>>
const COMBOS = new Map([[CODEX.comboRef, CODEX], [CLAUDE.comboRef, CLAUDE]])

async function run(h: H, id: string, calls: readonly unknown[]) {
  const d = await delivered(h, id, 'implement')
  const exe = executionIdOf(d.dispatch_id)
  let seq = 0
  for (const args of calls) await h.executors.hostToolRegistration!.onCall({ executionId: exe, toolName: 'handoff', callSeq: ++seq, args, via: 'callback' })
  const exec = executionOf(h, d.dispatch_id)!
  h.executors.writeTurn(exec.executor_session_id, exec.execution_id, 'completed', '好了。')
  await h.emit(exec.executor_session_id, { kind: 'turn_completed', ...at() })
  await h.dispatch.idle()
  h.f.tick()
  return { d, exe }
}

const toVerify = (evidence?: unknown) => ({ action: 'next_member', combo_ref: CLAUDE.comboRef, mode: 'verify', instruction: '请检视', reason: '做完了', ...(evidence === undefined ? {} : { evidence }) })

test('终态后发 evidence-declared（建议 id 按 call_seq）；没有 evidence 不发', async () => {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  try {
    const seen: EvidenceDeclaredEvent[] = []
    attachEvidenceDeclared({ dispatch: h.dispatch, store: h.f.store, waitIntake: id => h.intake!.idle(id), emit: e => { seen.push(e) } })
    const ev = { claim_results: [{ claim_id: 'clm_1', rev: 1, result: 'pass' }] }
    const { d, exe } = await run(h, 'm-1', [toVerify(ev), toVerify({ findings: [{ severity: 'bad', body: 'x' }] }), toVerify()])
    assert.deepEqual(seen, [{ execution_id: exe, dispatch_id: d.dispatch_id, task_id: h.task.task_id, suggestion_ids: [handoffSuggestionIdOf(exe, 1)] }], '只列带收下 evidence 的调用')
    await run(h, 'm-2', [toVerify()])
    assert.equal(seen.length, 1)
  } finally { await h.f.close() }
})

test('F016-CODE-045：结算时 handoff 受理仍在途（卡在组合事实上）→ 先等受理落盘再发，事件带上这次调用', async () => {
  // 自建服务并把本监听器注册在 startDispatch 之前（排在落推荐监听器前面）：否则落推荐先等了受理，删掉 waitIntake 也不红。
  const f = await coreFixture()
  const executors = new FakeExecutors()
  const timers = new ManualTimers()
  let release = (): void => undefined
  let gate: Promise<void> | undefined
  const comboFacts = async (): Promise<readonly ComboFact[]> => { await gate; return DEFAULT_FACTS }
  const dispatch = new DispatchService({
    ...f, executors, timers, fallbackWorkspace: '/repo', scratch: fakeScratch(), resolveCombo: ref => COMBOS.get(ref), resubscribeDelayMs: 1,
    readSessionEvents: executors.readSessionEvents, runtimes: executors, comboFacts, adapterWaitMs: 500,
  })
  const seen: EvidenceDeclaredEvent[] = []
  let idle: (id: string) => Promise<void> = async () => {}
  let waitingFor: string | undefined
  const off = attachEvidenceDeclared({ dispatch, store: f.store, waitIntake: id => { waitingFor = id; return idle(id) }, emit: e => { seen.push(e) } })
  const started = await startDispatch(dispatch, f, { comboFacts, timers, executors })
  idle = id => started.intake.idle(id)
  try {
    const { task, room } = await new TaskService(f).createTask({ goal: 'g', idempotencyKey: 'k' })
    const sent = await dispatch.send({ roomId: room.room_id, clientMessageId: 'm', body: '@codex', mentions: [{ comboRef: CODEX.comboRef }], mode: 'implement' })
    assert.ok(sent.ok)
    timers.fireAll()
    await dispatch.idle()
    const d = sent.dispatches[0]!
    const exe = executionIdOf(d.dispatch_id)
    const session = f.store.get('executions', exe)!.executor_session_id
    gate = new Promise<void>(resolve => { release = resolve })
    // 不 await：受理在途时结算（与真实执行器「工具调用回调与轮次结束几乎同时到」同形）。
    const call = executors.hostToolRegistration!.onCall({ executionId: exe, toolName: 'handoff', callSeq: 1, args: toVerify({ claim_results: [{ claim_id: 'clm_1', rev: 1, result: 'pass' }] }), via: 'callback' })
    executors.writeTurn(session, exe, 'completed', '好了。')
    executors.emit(session, { kind: 'turn_completed', ...at() })
    await until(() => waitingFor === exe && f.store.get('dispatches', d.dispatch_id)?.state === 'settled', '派工已结算且证据通知在等受理')
    assert.equal(f.store.get('handoff_suggestions', handoffSuggestionIdOf(exe, 1)), undefined, '受理尚未落盘')
    assert.deepEqual(seen, [], '受理未落盘时未通知证据')
    release()
    await call
    await dispatch.idle()
    assert.deepEqual(seen, [{ execution_id: exe, dispatch_id: d.dispatch_id, task_id: task.task_id, suggestion_ids: [handoffSuggestionIdOf(exe, 1)] }])
  } finally { release(); off(); started.stop(); dispatch.close(); await f.close() }
})

test('对账：listEvidenceDeclared 按记录派生、since 按结算时刻过滤；declaredEvidenceOf 给出各次调用的动作与收下的 evidence（含没有收下条目的调用）', async () => {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  try {
    const first = await run(h, 'm-1', [toVerify({ claim_results: [{ claim_id: 'clm_1', rev: 1, result: 'pass' }] })])
    const settledAt = h.f.store.get('dispatches', first.d.dispatch_id)!.settled_at!
    const second = await run(h, 'm-2', [toVerify({ commands: [{ command: 'x' }] })])
    const all = listEvidenceDeclared(h.f, {})
    assert.deepEqual(all.map(e => e.execution_id), [first.exe], '第二条只有被拒的 commands：没有收下的 evidence')
    assert.deepEqual(listEvidenceDeclared(h.f, { since: new Date(Date.parse(settledAt) + 1).toISOString() }), [])
    const declared = declaredEvidenceOf(h.f, first.exe)
    assert.deepEqual(declared, [{ suggestion_id: handoffSuggestionIdOf(first.exe, 1), call_seq: 1, action: 'next_member', verdict: 'accepted', evidence: { claim_results: [{ claim_id: 'clm_1', rev: 1, result: 'pass' }] } }])
    // 没有收下条目的调用也列出（evidence 为空）：插件要它的动作推成员自述（`done` = 称通过），与命令核对比对分歧（design §5）。
    assert.deepEqual(declaredEvidenceOf(h.f, second.exe).map(c => [c.call_seq, c.action, c.evidence]), [[1, 'next_member', {}]])
  } finally { await h.f.close() }
})
