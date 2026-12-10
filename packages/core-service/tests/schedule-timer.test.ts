/**
 * F033 T052 / FR-016 / AC-016 —— 排期到点遇探测未知（design §2「E 组：校验」表「排期到点」行）。
 *
 * - 重验时组合可用性未知 → 不落「额度不可读」，60 秒后重新布置；重布 3 次后仍未知才落 `unreadable`，并在
 *   `schedule_check.reason` 写明「探测未知」；
 * - 中途探测恢复且额度已恢复 → 照常 recovered，计数清零；
 * - 已验证的组合额度读不出（确定性）→ 照旧立即 unreadable、不带 reason。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { Dispatch } from '@qiaozhi/orkest-core-domain'

import { ScheduleTimer } from '../src/logic.ts'
import type { ComboFact, ComboFactsRead, ExecutorFact } from '../src/logic.ts'
import { CLAUDE, DEFAULT_FACTS, dispatchHarness } from './support/dispatch-harness.ts'
import { reload } from './support/mode-harness.ts'

type H = Awaited<ReturnType<typeof dispatchHarness>>
const HOUR = 3_600_000

const online = (id: string): ExecutorFact => ({ executorId: id, state: 'online', catalog: 'verified', effortsKnown: [] })
const recovered: ComboFactsRead = {
  combos: [DEFAULT_FACTS[0]!, { ...DEFAULT_FACTS[1]!, availability: 'available', windows: [{ label: '5h', usedPercent: 5, resetsAt: 0 }] }],
  executors: [online('codex'), online('claude-code')], waited: true,
}
/** claude 状态未知且从未验证过：清单里没有它的组合。 */
const claudeUnknown: ComboFactsRead = {
  combos: [DEFAULT_FACTS[0]!], executors: [online('codex'), { executorId: 'claude-code', state: 'unknown', catalog: 'unknown', reason: '状态未知：探测超时（20000ms）' }], waited: true,
}
/** claude 已验证但额度读不出（确定性）。 */
const claudeNoQuota: ComboFactsRead = {
  combos: [DEFAULT_FACTS[0]!, { ...DEFAULT_FACTS[1]!, availability: 'available', rateLimits: false } satisfies ComboFact], executors: [online('codex'), online('claude-code')], waited: true,
}

async function harness(initial: ComboFactsRead) {
  let read = initial
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  const schedule = new ScheduleTimer({ ...h.f, comboFacts: async () => DEFAULT_FACTS, readComboFacts: async () => read, timers: h.timers }, h.dispatch)
  return { h, schedule, set: (next: ComboFactsRead) => { read = next } }
}

async function scheduled(h: H, notBefore: number): Promise<Dispatch> {
  const r = await h.dispatch.propose({
    roomId: h.room.room_id, origin: 'member_recommended', sourceId: 'sch', comboRef: CLAUDE.comboRef, mode: 'implement', instruction: '额度恢复后接着做',
    recommendation: { source: 'member', suggestion_id: 'sch', action: 'pause_until_quota', rule: 'member_handoff', reason: '额度用完' }, notBefore,
  })
  assert.ok(!('ok' in r))
  return r
}
async function fire(h: H, schedule: ScheduleTimer): Promise<void> { h.timers.fireAll(); await schedule.idle(); await h.dispatch.idle() }

test('T052：到点遇探测未知 → 不落 unreadable、60 秒后重布；重布 3 次后仍未知才落 unreadable 并写明「探测未知」', async () => {
  const { h, schedule } = await harness(claudeUnknown)
  try {
    const rec = await scheduled(h, Date.parse(h.f.now()) + HOUR)
    schedule.arm(rec)
    h.f.tick(HOUR)
    for (let i = 1; i <= 3; i++) {
      await fire(h, schedule)
      assert.equal(reload(h, rec.dispatch_id).schedule_check, undefined, `第 ${String(i)} 次未知：不落检查结果`)
      assert.deepEqual(h.timers.delays(), [60_000], `第 ${String(i)} 次未知：60 秒后重布`)
    }
    await fire(h, schedule)
    const d = reload(h, rec.dispatch_id)
    assert.equal(d.schedule_check?.result, 'unreadable')
    assert.match(d.schedule_check?.reason ?? '', /探测未知.*探测超时/u)
    assert.equal(d.state, 'proposed')
    assert.equal(h.timers.size, 0, '落了结论就不再重布')
  } finally { schedule.close(); await h.f.close() }
})

test('T052：重布期间探测恢复且额度已恢复 → recovered（不带 reason）', async () => {
  const { h, schedule, set } = await harness(claudeUnknown)
  try {
    const rec = await scheduled(h, Date.parse(h.f.now()) + HOUR)
    schedule.arm(rec)
    h.f.tick(HOUR)
    await fire(h, schedule)
    set(recovered)
    await fire(h, schedule)
    const d = reload(h, rec.dispatch_id)
    assert.deepEqual([d.schedule_check?.result, d.schedule_check?.reason], ['recovered', undefined])
  } finally { schedule.close(); await h.f.close() }
})

test('T052：已验证组合的额度读不出（确定性）→ 照旧立即 unreadable，不重布、不带 reason', async () => {
  const { h, schedule } = await harness(claudeNoQuota)
  try {
    const rec = await scheduled(h, Date.parse(h.f.now()) + HOUR)
    schedule.arm(rec)
    h.f.tick(HOUR)
    await fire(h, schedule)
    const d = reload(h, rec.dispatch_id)
    assert.deepEqual([d.schedule_check?.result, d.schedule_check?.reason], ['unreadable', undefined])
    assert.equal(h.timers.size, 0)
  } finally { schedule.close(); await h.f.close() }
})
