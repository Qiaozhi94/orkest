/**
 * F005 T017 / FR-002 / AC-002 — `handoff` 宿主工具的登记与受理（design §4「宿主工具契约」规则、§5「建议与落推荐」、DOC-084）。
 *
 * - 服务级登记一次：执行器替身上看到的清单只有 handoff，入参封闭、没有上下文范围字段；
 * - 每次调用都写 HandoffSuggestion：合法回「已记录」且不产生派工；不合法同轮回原因与可选清单，原始入参原样留下；
 * - 同一执行按 call_seq 串行、以最后一次为准，前面的记 superseded（并发与乱序都成立）；
 * - 只受理 Core 发起、仍在执行中的派工：盖章为空 / 派工已终态 / 服务未就绪 / 启动窗口内（还没交出去）→ 「宿主未接收」且不写记录；
 *   W2 交给执行器到 W3 写 ExecutionRef 之间的调用照常受理。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { HostToolCall } from '@qiaozhi/orkest-contracts'
import { executionIdOf, handoffSuggestionIdOf } from '@qiaozhi/orkest-core-domain'

import { HandoffIntake } from '../src/logic.ts'
import { CLAUDE, CODEX, DEFAULT_FACTS, dispatchHarness } from './support/dispatch-harness.ts'
import { answered, delivered } from './support/mode-harness.ts'

type H = Awaited<ReturnType<typeof dispatchHarness>>

const f005 = () => dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
const call = (executionId: string | undefined, callSeq: number, args: unknown, via: HostToolCall['via'] = 'callback'): HostToolCall =>
  ({ ...(executionId === undefined ? {} : { executionId }), toolName: 'handoff', callSeq, args, via })
const next = (reason = '实现完了，交给另一个组合验证') => ({ action: 'next_member', instruction: '给下一位成员的信息', combo_ref: CLAUDE.comboRef, mode: 'verify', reason })
const onCall = (h: H, c: HostToolCall) => h.executors.hostToolRegistration!.onCall(c)
const suggestions = (h: H) => h.f.store.list('handoff_suggestions')

test('服务级登记一次：清单只有 handoff，入参封闭、只含稳定枚举，没有上下文范围字段', async () => {
  const h = await f005()
  try {
    const reg = h.executors.hostToolRegistration
    assert.deepEqual(reg?.specs.map(s => s.name), ['handoff'])
    const schema = reg!.specs[0]!.inputSchema as { properties: Record<string, { enum?: string[] }>; additionalProperties: boolean; required: string[] }
    assert.equal(schema.additionalProperties, false)
    assert.deepEqual(Object.keys(schema.properties).sort(), ['action', 'combo_ref', 'evidence', 'instruction', 'mode', 'outputs', 'reason'], 'F015 追加 outputs、F016 追加 evidence（锁定扩大）')
    assert.equal(schema.properties.combo_ref!.enum, undefined, '组合清单会变，不写进随 thread 固化的 schema')
    assert.deepEqual(schema.required, ['action', 'reason'])
  } finally { await h.f.close() }
})

test('合法调用回「已记录」、写 accepted、不产生派工；不合法调用同轮回原因与可选清单、原始入参原样留下', async () => {
  const h = await f005()
  try {
    const d = await delivered(h, 'm-1', 'implement')
    const exe = executionIdOf(d.dispatch_id)
    const before = h.f.store.list('dispatches').length
    assert.deepEqual(await onCall(h, call(exe, 1, next())), { ok: true, text: '已记录' })
    const bad = await onCall(h, call(exe, 2, { action: 'next_member', instruction: '给下一位成员的信息', combo_ref: 'nope/x/y/z', reason: 'r', extra: 1 }))
    assert.equal(bad.ok, false)
    assert.match(bad.text, /校验未通过/u)
    assert.ok(bad.text.includes(CODEX.comboRef) && bad.text.includes('verify'), '带可选组合与可选模式')
    assert.equal(h.f.store.list('dispatches').length, before, '建议只被记录，不产生派工')
    const [ok, rejected] = [...suggestions(h)].sort((a, b) => a.call_seq - b.call_seq)
    assert.deepEqual([ok?.verdict, ok?.dispatch_id, ok?.observed_via], ['accepted', d.dispatch_id, 'callback'])
    assert.equal(rejected?.verdict, 'rejected')
    assert.deepEqual(rejected?.reasons.map(r => r.code).sort(), ['combo_unknown', 'missing_field'])
    assert.deepEqual(rejected?.args, { action: 'next_member', instruction: '给下一位成员的信息', combo_ref: 'nope/x/y/z', reason: 'r', extra: 1 })
    assert.equal(ok?.verdict, 'accepted', '被拒的调用不取代前一条合法建议')
  } finally { await h.f.close() }
})

test('action 不在枚举 / 入参不是对象：记 rejected（missing_field），不崩', async () => {
  const h = await f005()
  try {
    const d = await delivered(h, 'm-1', 'implement')
    const exe = executionIdOf(d.dispatch_id)
    assert.equal((await onCall(h, call(exe, 1, { action: 'deploy', reason: 'r' }))).ok, false)
    assert.equal((await onCall(h, call(exe, 2, 'just text'))).ok, false)
    assert.deepEqual(suggestions(h).map(s => [s.verdict, s.reasons[0]?.code]), [['rejected', 'missing_field'], ['rejected', 'missing_field']])
    assert.ok(suggestions(h).some(s => s.args.value === 'just text'))
  } finally { await h.f.close() }
})

test('多次合法调用以最后一次为准：并发到达按 call_seq 串行，乱序到达时较早的一条直接记 superseded', async () => {
  const h = await f005()
  try {
    const d = await delivered(h, 'm-1', 'implement')
    const exe = executionIdOf(d.dispatch_id)
    await Promise.all([onCall(h, call(exe, 1, next('一'))), onCall(h, call(exe, 2, next('二')))])
    await onCall(h, call(exe, 4, next('四')))
    await onCall(h, call(exe, 3, next('三（迟到）')))
    const bySeq = Object.fromEntries(suggestions(h).map(s => [s.call_seq, s.verdict]))
    assert.deepEqual(bySeq, { 1: 'superseded', 2: 'superseded', 3: 'superseded', 4: 'accepted' })
  } finally { await h.f.close() }
})

test('同一次调用重放（同 execution、同 call_seq）只记一条，回同样的判定', async () => {
  const h = await f005()
  try {
    const d = await delivered(h, 'm-1', 'implement')
    const exe = executionIdOf(d.dispatch_id)
    const first = await onCall(h, call(exe, 1, { action: 'next_member', instruction: '给下一位成员的信息', reason: 'r' }))
    const again = await onCall(h, call(exe, 1, { action: 'next_member', instruction: '给下一位成员的信息', reason: 'r' }))
    assert.equal(first.ok, false)
    assert.equal(again.ok, false)
    assert.equal(suggestions(h).length, 1)
    assert.ok(h.f.store.get('handoff_suggestions', handoffSuggestionIdOf(exe, 1)))
  } finally { await h.f.close() }
})

test('不受理：盖章为空（dsh Chat / 接管轮）、派工已终态、别的工具名——回「宿主未接收」且不写记录（DOC-084）', async () => {
  const h = await f005()
  try {
    const done = await answered(h, 'm-1', 'implement', '好了。')
    const live = await delivered(h, 'm-2', 'implement', [CLAUDE.comboRef])
    const refused = { ok: false, text: '宿主未接收该工具' }
    assert.deepEqual(await onCall(h, call(undefined, 1, next())), refused)
    assert.deepEqual(await onCall(h, call(executionIdOf(done.dispatch_id), 1, next())), refused, '已结束派工的会话里闲聊，不记到它名下')
    assert.deepEqual(await onCall(h, { ...call(executionIdOf(live.dispatch_id), 1, next()), toolName: 'recommend' }), refused)
    assert.deepEqual(await onCall(h, call('exe_unknown', 1, next())), refused)
    assert.equal(suggestions(h).length, 0)
  } finally { await h.f.close() }
})

test('服务未就绪（启动对账期间）不受理', async () => {
  const h = await f005()
  try {
    const d = await delivered(h, 'm-1', 'implement')
    const notReady = new HandoffIntake({ ...h.f, comboFacts: async () => DEFAULT_FACTS, isReady: () => false })
    assert.deepEqual(await notReady.onCall(call(executionIdOf(d.dispatch_id), 1, next())), { ok: false, text: '宿主未接收该工具' })
    assert.equal(suggestions(h).length, 0)
  } finally { await h.f.close() }
})

test('W2 交给执行器到 W3 写 ExecutionRef 之间的调用照常受理；启动窗口内（还没交出去）不受理', async () => {
  const h = await f005()
  try {
    const sent = await h.send('m-1', '@codex 干活')
    assert.ok(sent.ok)
    const d = sent.dispatches[0]!
    const exe = executionIdOf(d.dispatch_id)
    assert.equal((await onCall(h, call(exe, 1, next()))).ok, false, '启动窗口内：派工还没交出去')
    const release = h.executors.hold('start')
    const before = h.executors.entered.start
    h.timers.fireAll()
    for (let i = 0; i < 200 && h.executors.entered.start === before; i++) await new Promise(res => setTimeout(res, 1))
    assert.equal(h.f.store.get('executions', exe), undefined, '还没有 ExecutionRef')
    assert.deepEqual(await onCall(h, call(exe, 2, next())), { ok: true, text: '已记录' })
    release()
    await h.dispatch.idle()
    assert.deepEqual(suggestions(h).map(s => [s.call_seq, s.verdict]), [[2, 'accepted']])
  } finally { await h.f.close() }
})
