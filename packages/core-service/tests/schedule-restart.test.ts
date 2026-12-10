/**
 * F005 T020 / FR-009 / AC-008 / NFR-002 — not_before 定时器（design §5「`not_before` 定时器」）。
 *
 * - 到点检查经 recordScheduleCheck 落回派工：恢复 → recovered；仍不足且有新的真实重置时间 → 顺延（postponed_from / 新 not_before）并重新布置；
 *   读不出 → unreadable，不顺延、不估算；
 * - 启动扫描：已过点的立即检查，未过点的重新布置；超过 24 小时分段布置；
 * - 派生出的排期提醒（scheduleAttentionOf）只看持久字段：重启前后一致，同一 (派工, not_before) 至多一条；
 * - 检查期间推荐已被取消 / 确认 → 不写；cancelSchedule = cancelled + rejected；
 * - 生产启动顺序（startDispatch）：落下的排期推荐自动布置、启动时扫描。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { executionIdOf, scheduleAttentionOf } from '@qiaozhi/orkest-core-domain'
import type { Dispatch } from '@qiaozhi/orkest-core-domain'

import { CoordinatorService, DispatchService, ScheduleTimer, TaskService, startDispatch } from '../src/logic.ts'
import type { ComboFact, Timers } from '../src/logic.ts'
import { coreFixture } from './support/core.ts'
import { CLAUDE, CODEX, DEFAULT_FACTS, at, dispatchHarness } from './support/dispatch-harness.ts'
import { FakeExecutors, ManualTimers } from './support/fake-executors.ts'
import { reload } from './support/mode-harness.ts'
import { fakeScratch } from './support/fake-scratch.ts'

type H = Awaited<ReturnType<typeof dispatchHarness>>
const HOUR = 3_600_000
const claude = (windows: ComboFact['windows'], rateLimits = true): readonly ComboFact[] =>
  [DEFAULT_FACTS[0]!, { ...DEFAULT_FACTS[1]!, rateLimits, ...(windows === undefined ? {} : { windows }) }]

async function harness(initial: readonly ComboFact[]) {
  let facts = initial
  const h = await dispatchHarness({ f005: { facts: () => facts } })
  const comboFacts = async () => facts
  const schedule = new ScheduleTimer({ ...h.f, comboFacts, timers: h.timers }, h.dispatch)
  const coordinator = new CoordinatorService({ ...h.f, comboFacts }, h.dispatch)
  return { h, schedule, coordinator, comboFacts, setFacts: (next: readonly ComboFact[]) => { facts = next } }
}

let n = 0
async function scheduled(h: H, notBefore: number): Promise<Dispatch> {
  const id = `hs-${++n}`
  const r = await h.dispatch.propose({
    roomId: h.room.room_id, origin: 'member_recommended', sourceId: id, comboRef: CLAUDE.comboRef, mode: 'implement', instruction: '额度恢复后接着做',
    recommendation: { source: 'member', suggestion_id: id, action: 'pause_until_quota', rule: 'member_handoff', reason: '额度用完' }, notBefore,
  })
  assert.ok(!('ok' in r))
  return r
}
const nowMs = (h: H) => Date.parse(h.f.now())
async function fire(h: H, schedule: ScheduleTimer): Promise<void> { h.timers.fireAll(); await schedule.idle(); await h.dispatch.idle() }
const attention = (store: H['f']['store'], now: number) =>
  store.list('dispatches').map(d => scheduleAttentionOf(d, now)).filter(a => a !== undefined)

test('到点恢复 → schedule_check = recovered，派生 schedule_due（key 带当次 not_before）；排期期间没有提醒', async () => {
  const { h, schedule, setFacts } = await harness(claude([{ label: '5h', usedPercent: 100, resetsAt: 0 }]))
  try {
    const rec = await scheduled(h, nowMs(h) + HOUR)
    schedule.arm(rec)
    assert.deepEqual(attention(h.f.store, nowMs(h)), [])
    setFacts(claude([{ label: '5h', usedPercent: 5, resetsAt: 0 }]))
    h.f.tick(HOUR)
    await fire(h, schedule)
    const d = reload(h, rec.dispatch_id)
    assert.deepEqual([d.state, d.schedule_check?.result, d.postponed_from], ['proposed', 'recovered', undefined])
    assert.deepEqual(attention(h.f.store, nowMs(h)), [{ code: 'schedule_due', sourceKey: `due:${rec.dispatch_id}:${rec.not_before}` }])
  } finally { await h.f.close() }
})

test('到点仍不足但重置时间已过（读数陈旧）→ unreadable，不顺延、不估算', async () => {
  const { h, schedule } = await harness(claude([{ label: '5h', usedPercent: 100, resetsAt: 0 }]))
  try {
    const rec = await scheduled(h, nowMs(h) + HOUR)
    schedule.arm(rec)
    h.f.tick(HOUR)
    await fire(h, schedule)
    const d = reload(h, rec.dispatch_id)
    assert.deepEqual([d.schedule_check?.result, d.not_before, d.postponed_from], ['unreadable', rec.not_before, undefined])
  } finally { await h.f.close() }
})

test('到点仍不足且有新的真实重置时间 → 顺延：postponed_from = 旧值、not_before = 新值，重新布置；再到点恢复 → 新 key 的 schedule_due', async () => {
  const { h, schedule, setFacts } = await harness(claude([{ label: '5h', usedPercent: 100, resetsAt: 0 }]))
  try {
    const first = nowMs(h) + HOUR
    const rec = await scheduled(h, first)
    schedule.arm(rec)
    const second = first + 2 * HOUR
    setFacts(claude([{ label: '5h', usedPercent: 100, resetsAt: second }]))
    h.f.tick(HOUR)
    await fire(h, schedule)
    const d = reload(h, rec.dispatch_id)
    assert.deepEqual([d.schedule_check?.result, d.postponed_from, d.not_before], ['postponed', new Date(first).toISOString(), new Date(second).toISOString()])
    assert.deepEqual(attention(h.f.store, nowMs(h)), [{ code: 'schedule_postponed', sourceKey: `postponed:${rec.dispatch_id}:${new Date(first).toISOString()}` }])
    assert.equal(h.timers.size, 1, '按新的 not_before 重新布置')
    setFacts(claude([{ label: '5h', usedPercent: 0, resetsAt: second + HOUR }]))
    h.f.tick(2 * HOUR)
    await fire(h, schedule)
    assert.deepEqual(attention(h.f.store, nowMs(h)), [{ code: 'schedule_due', sourceKey: `due:${rec.dispatch_id}:${new Date(second).toISOString()}` }])
  } finally { await h.f.close() }
})

test('额度能力位为 false → unreadable，不顺延', async () => {
  const { h, schedule } = await harness(claude(undefined, false))
  try {
    const rec = await scheduled(h, nowMs(h) + HOUR)
    schedule.arm(rec)
    h.f.tick(HOUR)
    await fire(h, schedule)
    const d = reload(h, rec.dispatch_id)
    assert.deepEqual([d.schedule_check?.result, d.not_before, d.postponed_from], ['unreadable', rec.not_before, undefined])
  } finally { await h.f.close() }
})

test('超过 24 小时分段布置：中间一站不检查、不写，只重新布置', async () => {
  const delays: number[] = []
  const manual = new ManualTimers()
  const recording: Timers = { setTimeout: (fn, ms) => { delays.push(ms); return manual.setTimeout(fn, ms) }, clearTimeout: handle => { manual.clearTimeout(handle as number) } }
  const { h, comboFacts } = await harness(claude([{ label: '5h', usedPercent: 100, resetsAt: 0 }]))
  try {
    const schedule = new ScheduleTimer({ ...h.f, comboFacts, timers: recording }, h.dispatch)
    const rec = await scheduled(h, nowMs(h) + 30 * HOUR)
    schedule.arm(rec)
    assert.deepEqual(delays, [24 * HOUR])
    h.f.tick(24 * HOUR)
    manual.fireAll()
    await schedule.idle()
    assert.deepEqual(delays, [24 * HOUR, 6 * HOUR])
    assert.equal(reload(h, rec.dispatch_id).schedule_check, undefined)
  } finally { await h.f.close() }
})

test('检查期间推荐已被取消（cancelSchedule = cancelled + rejected）→ 定时器到点不写', async () => {
  const { h, schedule, coordinator } = await harness(claude([{ label: '5h', usedPercent: 5, resetsAt: 0 }]))
  try {
    const rec = await scheduled(h, nowMs(h) + HOUR)
    schedule.arm(rec)
    const cancelled = await coordinator.cancelSchedule(rec.dispatch_id)
    assert.ok(!('ok' in cancelled))
    assert.deepEqual([cancelled.state, cancelled.recommendation_outcome], ['cancelled', 'rejected'])
    h.f.tick(HOUR)
    await fire(h, schedule)
    assert.equal(reload(h, rec.dispatch_id).schedule_check, undefined)
  } finally { await h.f.close() }
})

test('重启：已过点但没检查的立即检查，未过点的重新布置；派生提醒重启前后一致、同一 (派工, not_before) 至多一条', async () => {
  const { h, schedule, comboFacts, setFacts } = await harness(claude([{ label: '5h', usedPercent: 100, resetsAt: 0 }]))
  const missed = await scheduled(h, nowMs(h) + HOUR)
  const later = await scheduled(h, nowMs(h) + 5 * HOUR)
  schedule.arm(missed)
  schedule.arm(later)
  setFacts(claude([{ label: '5h', usedPercent: 5, resetsAt: 0 }]))
  h.f.tick(2 * HOUR) // 进程在 missed 到点之前「崩溃」，定时器随之丢失
  schedule.close()
  const r = await h.restart()
  try {
    const again = new ScheduleTimer({ ...r.f, comboFacts, timers: r.timers }, r.dispatch)
    const armedBefore = r.timers.size
    await again.scan()
    assert.equal(r.f.store.get('dispatches', missed.dispatch_id)?.schedule_check?.result, 'recovered', '已过点：启动即检查')
    assert.equal(r.f.store.get('dispatches', later.dispatch_id)?.schedule_check, undefined)
    assert.equal(r.timers.size - armedBefore, 1, '未过点：重新布置（另一个是派工服务自己的 staleness 扫描）')
    const before = attention(r.f.store, Date.parse(r.f.now()))
    assert.deepEqual(before.map(a => a.code), ['schedule_due'])
    await again.scan()
    assert.deepEqual(attention(r.f.store, Date.parse(r.f.now())), before, '再扫一次也不多出一条')
    again.close()
    r.dispatch.close()
    const reopened = await r.f.reopen()
    try {
      assert.deepEqual(attention(reopened.store, Date.parse(reopened.now())), before, '只用持久字段派生：重启前后一致')
    } finally { await reopened.close() }
  } finally { await h.f.close().catch(() => undefined) }
})

test('生产启动顺序（startDispatch）：落下的排期推荐自动布置；重启后的启动扫描立即检查已过点的', async () => {
  const base = await coreFixture()
  const executors = new FakeExecutors()
  const timers = new ManualTimers()
  let facts: readonly ComboFact[] = claude([{ label: '5h', usedPercent: 100, resetsAt: Date.parse(base.now()) + HOUR }])
  const comboFacts = async () => facts
  const COMBOS = new Map([[CODEX.comboRef, CODEX], [CLAUDE.comboRef, CLAUDE]])
  const boot = async (f: typeof base) => {
    const dispatch = new DispatchService({ ...f, executors, timers, fallbackWorkspace: '/repo', scratch: fakeScratch(), resolveCombo: ref => COMBOS.get(ref), resubscribeDelayMs: 1, readSessionEvents: executors.readSessionEvents, runtimes: executors, comboFacts })
    return { dispatch, started: await startDispatch(dispatch, f, { comboFacts, timers }) }
  }
  let { dispatch, started } = await boot(base)
  try {
    const { room } = await new TaskService(base).createTask({ goal: 'g', idempotencyKey: 'k' })
    // F033：讨论派——实现节点只允许交给检视，排期到点再实现的建议在讨论之后才在出边上。
    const sent = await dispatch.send({ roomId: room.room_id, clientMessageId: 'm', body: '@codex', mentions: [{ comboRef: CODEX.comboRef }], mode: 'discuss' })
    assert.ok(sent.ok)
    timers.fireAll(); await dispatch.idle()
    const d = sent.dispatches[0]!
    const exe = executionIdOf(d.dispatch_id)
    await executors.hostToolRegistration!.onCall({ executionId: exe, toolName: 'handoff', callSeq: 1, args: { action: 'pause_until_quota', instruction: '给下一位成员的信息', combo_ref: CLAUDE.comboRef, mode: 'implement', reason: '额度用完' }, via: 'callback' })
    const armedBefore = timers.size
    const session = base.store.get('executions', exe)!.executor_session_id
    executors.writeTurn(session, exe, 'completed', '好了。')
    executors.emit(session, { kind: 'turn_completed', ...at() })
    for (let i = 0; i < 100 && !base.store.list('dispatches').some(x => x.state === 'proposed'); i++) { await new Promise(res => setTimeout(res, 2)); await dispatch.idle() }
    const rec = base.store.list('dispatches').find(x => x.state === 'proposed')!
    assert.ok(rec.not_before)
    assert.equal(timers.size - armedBefore, 1, '落下即布置')
    started.stop(); dispatch.close()
    facts = claude([{ label: '5h', usedPercent: 1, resetsAt: 0 }])
    base.tick(2 * HOUR)
    const reopened = await base.reopen()
    ;({ dispatch, started } = await boot(reopened))
    assert.equal(reopened.store.get('dispatches', rec.dispatch_id)?.schedule_check?.result, 'recovered', '启动扫描立即检查已过点的排期')
    started.stop(); dispatch.close()
    await reopened.close()
  } finally { started.stop(); dispatch.close(); await base.close().catch(() => undefined) }
})

test('recordScheduleCheck 只写仍待确认、not_before 未变的推荐（检查读完到写入之间被确认 / 已顺延的竞态）', async () => {
  const { h, coordinator } = await harness(claude([{ label: '5h', usedPercent: 5, resetsAt: 0 }]))
  try {
    const rec = await scheduled(h, nowMs(h) + HOUR)
    const stale = await h.dispatch.recordScheduleCheck(rec.dispatch_id, { notBefore: new Date(0).toISOString(), at: h.f.now(), result: 'recovered' })
    assert.equal(stale, undefined, 'not_before 已变（顺延过）')
    await coordinator.cancelSchedule(rec.dispatch_id)
    const late = await h.dispatch.recordScheduleCheck(rec.dispatch_id, { notBefore: rec.not_before!, at: h.f.now(), result: 'recovered' })
    assert.equal(late, undefined)
    assert.equal(reload(h, rec.dispatch_id).schedule_check, undefined)
  } finally { await h.f.close() }
})

test('F005-CODE-005：启动扫描里到点检查抛错（额度探测失败）→ 扫描照常结束、其余排期照常布置，不连带装载失败', async () => {
  const { h } = await harness(claude([{ label: '5h', usedPercent: 5, resetsAt: 0 }]))
  try {
    const due = await scheduled(h, nowMs(h) + HOUR)
    const later = await scheduled(h, nowMs(h) + 5 * HOUR)
    h.f.tick(2 * HOUR)
    const schedule = new ScheduleTimer({ ...h.f, comboFacts: async () => { throw new Error('探测失败') }, timers: h.timers }, h.dispatch)
    const armedBefore = h.timers.size
    await schedule.scan()
    assert.equal(reload(h, due.dispatch_id).schedule_check, undefined, '这一条没检查成，下次重启或到点再查')
    assert.equal(h.timers.size - armedBefore, 1, '未过点的那条照常布置')
    void later
    schedule.close()
  } finally { await h.f.close() }
})
