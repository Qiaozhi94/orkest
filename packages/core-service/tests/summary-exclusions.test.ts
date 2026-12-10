/**
 * F014 T025（spec FR-016「不推进作用域、不作为主题」；design §5 两个谓词）——每个消费方一例：
 * 推荐过期（运行期 / 重启补做）、`advancedSince` → 终态补做与 `latestOpenSettled`、采纳判定、提醒消失、Attention 已完成、handoff。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { advanced, advancesScope, executionIdOf, isSubjectCandidate, judgeAdoption } from '@qiaozhi/orkest-core-domain'
import type { AdoptionFacts, CoreSnapshot, Dispatch } from '@qiaozhi/orkest-core-domain'

import { resolveAsk } from '../src/coordinator-ask.ts'
import { adoptionFactsOf } from '../src/adoption.ts'
import { readFileSync } from 'node:fs'
import { advancedSince, expireMissed, terminalsToReplay } from '../src/replay.ts'
import { at, DEFAULT_FACTS, dispatchHarness } from './support/dispatch-harness.ts'
import { answered, executionOf, reload } from './support/mode-harness.ts'
import type { ModeHarness } from './support/mode-harness.ts'

async function harness(): Promise<ModeHarness> {
  const h = await dispatchHarness()
  h.executors.setCapabilities('codex', { resume: true })
  return h
}

async function summaryOf(h: ModeHarness, participantId: string, key = 'rot'): Promise<Dispatch> {
  const r = await h.dispatch.rotateMemberSession({ roomId: h.room.room_id, participantId, idempotencyKey: key }) as { ok: true; dispatch: Dispatch }
  assert.ok(r.ok)
  await h.elapse()
  const exec = executionOf(h, r.dispatch.dispatch_id)!
  h.executors.writeTurn(exec.executor_session_id, exec.execution_id, 'completed', '摘要')
  await h.emit(exec.executor_session_id, { kind: 'turn_completed', ...at() })
  await h.dispatch.idle()
  h.f.tick()
  return reload(h, r.dispatch.dispatch_id)
}

test('谓词：advancesScope / isSubjectCandidate', () => {
  assert.equal(advancesScope({ submitted_at: 't', purpose: undefined }), true)
  assert.equal(advancesScope({ submitted_at: undefined, purpose: undefined }), false)
  assert.equal(advancesScope({ submitted_at: 't', purpose: 'session_summary' }), false)
  assert.equal(isSubjectCandidate({ purpose: undefined }), true)
  assert.equal(isSubjectCandidate({ purpose: 'session_summary' }), false)
})

test('类型层：视图漏 purpose 或把它声明成 optional 都编译不过；完整 Dispatch 走前一支', () => {
  // @ts-expect-error 漏 purpose
  void advancesScope({ submitted_at: 't' })
  const optional: { readonly submitted_at?: string; readonly purpose?: 'session_summary' } = {}
  // @ts-expect-error purpose 不得是 optional 键
  void isSubjectCandidate(optional)
  const full = {} as Dispatch
  void advancesScope(full)
})

test('advancedSince：摘要派工的提交不算推进；别的派工终态照常补做', async () => {
  const h = await harness()
  const first = await answered(h, 'm-1', 'implement', '做完了')
  assert.equal(advancedSince(h.f as never, first, first.settled_at!), false)
  await summaryOf(h, first.target_participant_id)
  assert.equal(advancedSince(h.f as never, reload(h, first.dispatch_id), first.settled_at!), false, '摘要之后仍未推进')
  const replay = terminalsToReplay(h.f as never).map(d => d.dispatch_id)
  assert.ok(replay.includes(first.dispatch_id), '前一条派工终态照常补做')
})

test('terminalsToReplay：摘要派工自己不补做', async () => {
  const h = await harness()
  const first = await answered(h, 'm-1', 'implement', '做完了')
  const summary = await summaryOf(h, first.target_participant_id)
  assert.equal(terminalsToReplay(h.f as never).some(d => d.dispatch_id === summary.dispatch_id), false)
})

test('重启补做过期 expireMissed：摘要派工的提交不让待确认推荐过期', async () => {
  const h = await harness()
  const first = await answered(h, 'm-1', 'implement', '做完了')
  const { submitted_at: _s, settled_at: _t, ...rest } = reload(h, first.dispatch_id)
  await h.f.store.put('dispatches', { ...rest, dispatch_id: 'dsp_rec', idempotency_key: 'dsp_rec', origin: 'member_recommended', state: 'proposed', created_at: h.f.now() })
  h.f.tick()
  await summaryOf(h, first.target_participant_id)
  assert.equal(await expireMissed(h.f as never), 0)
})

test('采纳判定：摘要派工不算前一条派工的下一次提交（真实映射）', async () => {
  const h = await harness()
  const first = await answered(h, 'm-1', 'implement', '做完了')
  const summary = await summaryOf(h, first.target_participant_id)
  const facts = (d: Dispatch): AdoptionFacts => adoptionFactsOf(h.f as never, d)
  assert.equal(facts(summary).purpose, 'session_summary', '映射带 purpose')
  assert.equal(judgeAdoption(facts(reload(h, first.dispatch_id)), [facts(reload(h, first.dispatch_id)), facts(summary)]), 'pending')
})

test('提醒消失 advanced：摘要派工的提交不让「等你决定」消失', () => {
  const room = { room_id: 'r', title: 't', state: 'active', created_at: 'a' }
  const d = (id: string, extra: Partial<Dispatch>): Dispatch => ({ dispatch_id: id, room_id: 'r', origin: 'user', target_participant_id: 'p', combo_snapshot: {}, instruction: 'i', context_sources: [], adoption: 'pending', state: 'settled', idempotency_key: id, created_at: 'a', ...extra })
  const snap = (dispatches: readonly Dispatch[]) => ({ rooms: [room], tasks: [], dispatches }) as unknown as CoreSnapshot
  assert.equal(advanced(snap([d('s', { submitted_at: '2026-11-02T10:00:00.000Z', purpose: 'session_summary' })]), { room_id: 'r' }, '2026-11-02T09:00:00.000Z'), false)
  assert.equal(advanced(snap([d('n', { submitted_at: '2026-11-02T10:00:00.000Z' })]), { room_id: 'r' }, '2026-11-02T09:00:00.000Z'), true)
})

test('handoff：摘要派工里调 handoff 只留痕 purpose_excluded，不产生推荐；普通派工照常受理（对照）', async () => {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  h.executors.setCapabilities('codex', { resume: true })
  try {
    const first = await answered(h, 'm-1', 'implement', '做完了')
    const r = await h.dispatch.rotateMemberSession({ roomId: h.room.room_id, participantId: first.target_participant_id, idempotencyKey: 'rot-h' }) as { ok: true; dispatch: Dispatch }
    assert.ok(r.ok)
    await h.elapse()
    const reg = h.executors.hostToolRegistration
    assert.ok(reg !== undefined && reg !== null, '服务已登记 handoff')
    const verdict = await reg.onCall({ executionId: executionIdOf(r.dispatch.dispatch_id), toolName: 'handoff', callSeq: 1, args: { action: 'done', reason: '想推荐下一步' }, via: 'callback' })
    assert.equal(verdict.ok, false)
    const records = h.f.store.list('handoff_suggestions').filter(x => x.dispatch_id === r.dispatch.dispatch_id)
    assert.equal(records.length, 1)
    assert.equal(records[0]?.verdict, 'rejected')
    assert.equal(records[0]?.reasons?.[0]?.code, 'purpose_excluded')
    assert.equal(h.f.store.list('dispatches').some(d => d.parent_dispatch_id === r.dispatch.dispatch_id), false, '没有推荐派工')
    const control = await reg.onCall({ executionId: executionIdOf(first.dispatch_id), toolName: 'handoff', callSeq: 1, args: { action: 'done', reason: '对照' }, via: 'callback' })
    assert.notEqual(h.f.store.list('handoff_suggestions').find(x => x.dispatch_id === first.dispatch_id)?.reasons?.[0]?.code, 'purpose_excluded', JSON.stringify(control))
  } finally { await h.f.close() }
})

test('协调询问未指明 about：主题跳过摘要派工，落在前一条普通派工上', async () => {
  const h = await harness()
  try {
    const first = await answered(h, 'm-1', 'implement', '做完了')
    const summary = await summaryOf(h, first.target_participant_id)
    assert.equal(summary.state, 'settled')
    assert.ok((summary.settled_at ?? '') >= (reload(h, first.dispatch_id).settled_at ?? ''), '摘要是更晚结算的那条')
    const resolved = resolveAsk(h.f as never, h.room.room_id, { reason: 'user_asked', idempotencyKey: 'ask' } as never) as { subjectDispatchId?: string }
    assert.equal(resolved.subjectDispatchId, first.dispatch_id)
  } finally { await h.f.close() }
})

test('落推荐：摘要派工 land 直接 skipped，不触发协调；组仲裁入口经谓词过滤（结构）', async () => {
  const landing = readFileSync(new URL('../src/recommendation-landing.ts', import.meta.url), 'utf8')
  assert.match(landing, /async land\(d: Dispatch\)[^\n]*\n\s*if \(!isSubjectCandidate\(d\)\) return \{ kind: 'skipped' \}/u)
  const startup = readFileSync(new URL('../src/dispatch-startup.ts', import.meta.url), 'utf8')
  assert.match(startup, /if \(isSubjectCandidate\(d\)\) await groups\.onMemberTerminal\(d\)/u)
})

test('摘要结算后没有协调调用、没有推荐派工（落推荐真实走一遍）', async () => {
  const h = await harness()
  try {
    const first = await answered(h, 'm-1', 'implement', '做完了')
    const calls = h.f.store.list('coordinator_calls').length
    const summary = await summaryOf(h, first.target_participant_id)
    assert.equal(h.f.store.list('coordinator_calls').length, calls)
    assert.equal(h.f.store.list('dispatches').some(d => d.parent_dispatch_id === summary.dispatch_id), false)
  } finally { await h.f.close() }
})
