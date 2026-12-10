/**
 * F005 T018 / FR-003 / FR-012 / AC-003 / NFR-001 — 派工终态时处理成员的建议（design §5「建议与落推荐」、DOC-064 / DOC-070）。
 *
 * - settled + 最后一条合法建议 → 落 proposed 推荐（parent 指回、目标按成员身份规则、缺省指令「（成员建议）<理由>」、排期带 not_before）；
 * - done / 无建议 / 未结算 / 并行组 → 不落；结束时重新校验不通过 → 先把建议改记 lapsed 再往下走；
 * - 情形 ④ 才交给协调者；其余路径零模型调用；
 * - 重跑幂等：已落过的推荐不按届时的事实重新校验、不改记 lapsed；
 * - 执行绑定收到 raw{orkest/host-tools} 即改写 ExecutionRef 的可用性；没有事件时保留交付时写的值。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { hostToolsAvailabilityEvent } from '@qiaozhi/orkest-contracts'
import { defaultMemberIdOf, executionIdOf, numberedMemberIdOf, recommendationDispatchIdOf } from '@qiaozhi/orkest-core-domain'
import type { Dispatch } from '@qiaozhi/orkest-core-domain'

import type { ComboFact } from '../src/logic.ts'
import { CLAUDE, CODEX, DEFAULT_FACTS, at, dispatchHarness } from './support/dispatch-harness.ts'
import { delivered, executionOf, reload } from './support/mode-harness.ts'

type H = Awaited<ReturnType<typeof dispatchHarness>>

const RESET = 1_790_003_600_000
function harness(initial: readonly ComboFact[] = DEFAULT_FACTS) {
  let facts = initial
  const replans: Dispatch[] = []
  const ready = dispatchHarness({ f005: { facts: () => facts, onQuotaReplan: async d => { replans.push(d) } } })
  return ready.then(h => ({ h, replans, setFacts: (next: readonly ComboFact[]) => { facts = next } }))
}
const exhausted = (ref: string): ComboFact => ({ ...DEFAULT_FACTS.find(c => c.comboRef === ref)!, windows: [{ label: '5h', usedPercent: 100, resetsAt: RESET }] })

/**
 * 派工交付后让成员调用 handoff，再以回答结算。F033：用讨论派——讨论节点的出边允许结束与交给任一行为，落推荐机制的用例
 * 不受「实现之后只能检视」的出边限制（出边校验见 core-domain `handoff-rules.test.ts`、本文件末尾的出边用例）。
 */
async function suggestThenSettle(h: H, id: string, calls: readonly unknown[], answer = '好了。'): Promise<Dispatch> {
  const d = await delivered(h, id, 'discuss')
  const exe = executionIdOf(d.dispatch_id)
  let seq = 0
  for (const args of calls) await h.executors.hostToolRegistration!.onCall({ executionId: exe, toolName: 'handoff', callSeq: ++seq, args, via: 'callback' })
  const exec = executionOf(h, d.dispatch_id)!
  h.executors.writeTurn(exec.executor_session_id, exec.execution_id, 'completed', answer)
  await h.emit(exec.executor_session_id, { kind: 'turn_completed', ...at() })
  await h.dispatch.idle()
  return reload(h, d.dispatch_id)
}
const recsOf = (h: H, parent: string) => h.f.store.list('dispatches').filter(d => d.parent_dispatch_id === parent)

test('settled + 合法建议 → 落 proposed 推荐：parent 指回、验证推荐的目标是以推荐为来源的编号成员、指令取建议的 instruction（F033 T041 起成员建议必填）；建议记 proposed_dispatch_id', async () => {
  const { h, replans } = await harness()
  try {
    const d = await suggestThenSettle(h, 'm-1', [{ action: 'next_member', instruction: '给下一位成员的信息', combo_ref: CLAUDE.comboRef, mode: 'verify', reason: '换个组合验证' }])
    const [rec] = recsOf(h, d.dispatch_id)
    assert.ok(rec)
    const suggestion = h.f.store.list('handoff_suggestions')[0]!
    assert.equal(rec.dispatch_id, recommendationDispatchIdOf('member_recommended', suggestion.id))
    assert.deepEqual([rec.state, rec.origin, rec.mode, rec.instruction], ['proposed', 'member_recommended', 'verify', '给下一位成员的信息'])
    assert.equal(rec.target_participant_id, numberedMemberIdOf(h.room.room_id, CLAUDE.comboRef, rec.dispatch_id))
    assert.deepEqual(rec.recommendation, { source: 'member', suggestion_id: suggestion.id, action: 'next_member', rule: 'member_handoff', reason: '换个组合验证' })
    assert.equal(rec.not_before, undefined)
    assert.equal(suggestion.proposed_dispatch_id, rec.dispatch_id)
    assert.equal(replans.length, 0, '零模型调用')
    assert.equal(h.executors.sealedRuns.length, 0)
  } finally { await h.f.close() }
})

test('多次合法调用以最后一次为准；带指令的实现推荐目标是默认成员', async () => {
  const { h } = await harness()
  try {
    const d = await suggestThenSettle(h, 'm-1', [
      { action: 'next_member', instruction: '给下一位成员的信息', combo_ref: CLAUDE.comboRef, mode: 'verify', reason: '先前的想法' },
      { action: 'next_member', combo_ref: CLAUDE.comboRef, mode: 'implement', instruction: '补 Windows 安装段', reason: '最后的想法' },
    ])
    const recs = recsOf(h, d.dispatch_id)
    assert.equal(recs.length, 1)
    assert.deepEqual([recs[0]!.mode, recs[0]!.instruction, recs[0]!.target_participant_id], ['implement', '补 Windows 安装段', defaultMemberIdOf(h.room.room_id, CLAUDE.comboRef)])
  } finally { await h.f.close() }
})

test('pause_until_quota → 推荐带 not_before = 真实重置时间', async () => {
  const { h } = await harness([DEFAULT_FACTS[0]!, exhausted(CLAUDE.comboRef)])
  try {
    const d = await suggestThenSettle(h, 'm-1', [{ action: 'pause_until_quota', instruction: '给下一位成员的信息', combo_ref: CLAUDE.comboRef, mode: 'implement', reason: '额度用完了' }])
    assert.equal(recsOf(h, d.dispatch_id)[0]?.not_before, new Date(RESET).toISOString())
  } finally { await h.f.close() }
})

test('done / 没有建议 / 派工未结算 → 不落推荐、不调协调者', async () => {
  const { h, replans } = await harness()
  try {
    const done = await suggestThenSettle(h, 'm-1', [{ action: 'done', reason: '无需下一步' }])
    const silent = await suggestThenSettle(h, 'm-2', [])
    assert.deepEqual([recsOf(h, done.dispatch_id).length, recsOf(h, silent.dispatch_id).length], [0, 0])
    assert.deepEqual(await h.landing!.land(done), { kind: 'nothing_next' })
    assert.deepEqual(await h.landing!.land(silent), { kind: 'no_suggestion' })
    const failed = await delivered(h, 'm-3', 'implement')
    await h.executors.hostToolRegistration!.onCall({ executionId: executionIdOf(failed.dispatch_id), toolName: 'handoff', callSeq: 1, args: { action: 'next_member', instruction: '给下一位成员的信息', combo_ref: CLAUDE.comboRef, mode: 'implement', reason: 'r' }, via: 'callback' })
    const exec = executionOf(h, failed.dispatch_id)!
    await h.emit(exec.executor_session_id, { kind: 'error', code: 'protocol', message: 'boom', ...at() })
    await h.dispatch.idle()
    assert.equal(reload(h, failed.dispatch_id).state, 'failed')
    assert.equal(recsOf(h, failed.dispatch_id).length, 0, '失败的派工：建议只留记录')
    assert.equal(replans.length, 0)
  } finally { await h.f.close() }
})

test('结束时重新校验不通过：先把建议改记 lapsed（规则码 + lapsed_at），不落推荐；重跑不复活（DOC-064）', async () => {
  const { h, setFacts } = await harness()
  try {
    const d = await delivered(h, 'm-1', 'discuss')
    const exe = executionIdOf(d.dispatch_id)
    assert.equal((await h.executors.hostToolRegistration!.onCall({ executionId: exe, toolName: 'handoff', callSeq: 1, args: { action: 'next_member', instruction: '给下一位成员的信息', combo_ref: CLAUDE.comboRef, mode: 'implement', reason: 'r' }, via: 'callback' })).ok, true)
    setFacts([DEFAULT_FACTS[0]!, { ...DEFAULT_FACTS[1]!, available: false }])
    const exec = executionOf(h, d.dispatch_id)!
    h.executors.writeTurn(exec.executor_session_id, exe, 'completed', '好了。')
    await h.emit(exec.executor_session_id, { kind: 'turn_completed', ...at() })
    await h.dispatch.idle()
    const s = h.f.store.list('handoff_suggestions')[0]!
    assert.deepEqual([s.verdict, s.reasons.map(r => r.code)], ['lapsed', ['combo_unavailable']])
    assert.ok(s.lapsed_at && s.reasons[0]!.text)
    assert.equal(recsOf(h, d.dispatch_id).length, 0)
    setFacts(DEFAULT_FACTS)
    await h.landing!.land(reload(h, d.dispatch_id))
    assert.equal(h.f.store.list('handoff_suggestions')[0]!.verdict, 'lapsed', '额度恢复后重跑也不把它判活')
    assert.equal(recsOf(h, d.dispatch_id).length, 0)
  } finally { await h.f.close() }
})

test('情形 ④：被拒建议每一条都带额度不可用码 → 交给协调者一次；重跑幂等靠协调调用的确定性 id（T021）', async () => {
  const { h, replans } = await harness([DEFAULT_FACTS[0]!, exhausted(CLAUDE.comboRef)])
  try {
    const d = await suggestThenSettle(h, 'm-1', [{ action: 'next_member', instruction: '给下一位成员的信息', combo_ref: CLAUDE.comboRef, mode: 'implement', reason: '交给 Claude' }])
    assert.deepEqual(h.f.store.list('handoff_suggestions').map(s => [s.verdict, s.reasons.map(r => r.code)]), [['rejected', ['quota_exhausted']]])
    assert.deepEqual(replans.map(x => x.dispatch_id), [d.dispatch_id])
    assert.equal(recsOf(h, d.dispatch_id).length, 0)
  } finally { await h.f.close() }
})

test('并行组（同一条消息的两个派工）：各自结算时不落推荐（汇合后仲裁，T022）', async () => {
  const { h } = await harness()
  try {
    const r = await h.send('m-1', '@两位 调研', [CODEX.comboRef, CLAUDE.comboRef])
    assert.ok(r.ok)
    await h.elapse()
    for (const d of r.dispatches) {
      await h.executors.hostToolRegistration!.onCall({ executionId: executionIdOf(d.dispatch_id), toolName: 'handoff', callSeq: 1, args: { action: 'next_member', instruction: '给下一位成员的信息', combo_ref: CLAUDE.comboRef, mode: 'implement', reason: 'r' }, via: 'callback' })
      const exec = executionOf(h, d.dispatch_id)!
      h.executors.writeTurn(exec.executor_session_id, exec.execution_id, 'completed', '好了。')
      await h.emit(exec.executor_session_id, { kind: 'turn_completed', ...at() })
    }
    await h.dispatch.idle()
    assert.deepEqual(r.dispatches.map(d => reload(h, d.dispatch_id).state), ['settled', 'settled'])
    assert.equal(h.f.store.list('dispatches').filter(d => d.state === 'proposed').length, 0)
    assert.deepEqual(await h.landing!.land(reload(h, r.dispatches[0]!.dispatch_id)), { kind: 'group' })
  } finally { await h.f.close() }
})

test('重跑幂等：已落过推荐的建议直接跳过——事实变了也不改记 lapsed、不重复落', async () => {
  const { h, setFacts } = await harness()
  try {
    const d = await suggestThenSettle(h, 'm-1', [{ action: 'next_member', instruction: '给下一位成员的信息', combo_ref: CLAUDE.comboRef, mode: 'implement', reason: 'r' }])
    setFacts([DEFAULT_FACTS[0]!, { ...DEFAULT_FACTS[1]!, available: false }])
    assert.deepEqual(await h.landing!.land(d), { kind: 'skipped' })
    assert.equal(recsOf(h, d.dispatch_id).length, 1)
    assert.equal(h.f.store.list('handoff_suggestions')[0]!.verdict, 'accepted')
  } finally { await h.f.close() }
})

test('执行绑定收到 raw{orkest/host-tools} → 改写 ExecutionRef 的可用性；之后无建议时结论注明原因；没有事件时保留交付时写的值', async () => {
  const { h } = await harness()
  try {
    const first = await delivered(h, 'm-1', 'implement')
    const exec = executionOf(h, first.dispatch_id)!
    assert.deepEqual(exec.host_tools_available, ['handoff'], '交付时写的期望值')
    await h.emit(exec.executor_session_id, { ...hostToolsAvailabilityEvent({ available: [], reason: 'cli_rejected' }), ...at() })
    assert.deepEqual([executionOf(h, first.dispatch_id)?.host_tools_available, executionOf(h, first.dispatch_id)?.host_tools_unavailable_reason], [[], 'cli_rejected'])
    h.executors.writeTurn(exec.executor_session_id, exec.execution_id, 'completed', '好了。')
    await h.emit(exec.executor_session_id, { kind: 'turn_completed', ...at() })
    assert.deepEqual(await h.landing!.land(reload(h, first.dispatch_id)), { kind: 'no_suggestion', unavailable: 'cli_rejected' })

    // 确认值覆盖：之后再报可用，原因清掉
    const second = await delivered(h, 'm-2', 'discuss', [CLAUDE.comboRef])
    const e2 = executionOf(h, second.dispatch_id)!
    await h.emit(e2.executor_session_id, { ...hostToolsAvailabilityEvent({ available: [], reason: 'cli_rejected' }), ...at() })
    await h.emit(e2.executor_session_id, { ...hostToolsAvailabilityEvent({ available: ['handoff'] }), ...at() })
    assert.deepEqual([executionOf(h, second.dispatch_id)?.host_tools_available, executionOf(h, second.dispatch_id)?.host_tools_unavailable_reason], [['handoff'], undefined])

    // Codex 续接（hostToolsOf 为空、没有事件）：保留继承值
    const resumed = await delivered(h, 'm-3', 'implement')
    assert.equal(executionOf(h, resumed.dispatch_id)?.executor_session_id, exec.executor_session_id)
    assert.deepEqual([executionOf(h, resumed.dispatch_id)?.host_tools_available, executionOf(h, resumed.dispatch_id)?.host_tools_unavailable_reason], [[], 'cli_rejected'])
  } finally { await h.f.close() }
})

test('写新建议与改记旧建议之间崩溃（存储里两条 accepted）：取 call_seq 最大的落推荐；重跑以它判断「已落过」', async () => {
  const { h, setFacts } = await harness()
  try {
    const d = await delivered(h, 'm-1', 'discuss')
    const exe = executionIdOf(d.dispatch_id)
    const onCall = (seq: number, mode: string) => h.executors.hostToolRegistration!.onCall({ executionId: exe, toolName: 'handoff', callSeq: seq, args: { action: 'next_member', instruction: '给下一位成员的信息', combo_ref: CLAUDE.comboRef, mode, reason: 'r' }, via: 'callback' })
    await onCall(1, 'verify')
    await onCall(2, 'implement')
    const older = h.f.store.list('handoff_suggestions').find(s => s.call_seq === 1)!
    await h.f.store.put('handoff_suggestions', { ...older, verdict: 'accepted' })
    const exec = executionOf(h, d.dispatch_id)!
    h.executors.writeTurn(exec.executor_session_id, exe, 'completed', '好了。')
    await h.emit(exec.executor_session_id, { kind: 'turn_completed', ...at() })
    await h.dispatch.idle()
    assert.deepEqual(recsOf(h, d.dispatch_id).map(r => r.mode), ['implement'])
    setFacts([DEFAULT_FACTS[0]!, { ...DEFAULT_FACTS[1]!, available: false }])
    assert.deepEqual(await h.landing!.land(reload(h, d.dispatch_id)), { kind: 'skipped' })
    assert.equal(h.f.store.list('handoff_suggestions').find(s => s.call_seq === 2)?.verdict, 'accepted', '已落过推荐的那条不被改记 lapsed')
  } finally { await h.f.close() }
})

test('F005-CODE-008：旁路（observed）调用还在等额度探测时派工就结算了 → 落推荐先等这次受理处理完，建议照常落成推荐', async () => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  let armed = false
  const h = await dispatchHarness({ f005: { facts: async () => { if (armed) { armed = false; await gate } return DEFAULT_FACTS } } })
  try {
    const d = await delivered(h, 'm-1', 'implement')
    const exe = executionIdOf(d.dispatch_id)
    armed = true // 只卡住受理这一次探测
    const intake = h.executors.hostToolRegistration!.onCall({ executionId: exe, toolName: 'handoff', callSeq: 1, args: { action: 'next_member', instruction: '给下一位成员的信息', combo_ref: CLAUDE.comboRef, mode: 'verify', reason: 'r' }, via: 'observed' })
    const exec = executionOf(h, d.dispatch_id)!
    h.executors.writeTurn(exec.executor_session_id, exe, 'completed', '好了。')
    h.executors.emit(exec.executor_session_id, { kind: 'turn_completed', ...at() })
    // 按时限等，不按次数：CI 负载下 50 × 2ms 不够结算（远端 CI 42446617274 实测），本机一直够。
    for (const until = Date.now() + 5_000; Date.now() < until && reload(h, d.dispatch_id).state !== 'settled';) await new Promise(res => setTimeout(res, 5))
    assert.equal(reload(h, d.dispatch_id).state, 'settled', '受理还卡在探测上，派工已经结算')
    release()
    await intake
    await h.dispatch.idle()
    assert.equal(h.f.store.list('handoff_suggestions')[0]?.verdict, 'accepted')
    assert.equal(recsOf(h, d.dispatch_id).length, 1, '推荐照常落下，不用等重启补发')
  } finally { await h.f.close() }
})

test('F033 T038：出边只校验成员建议——开发实例停在「实现」时建议直接结束 / 再实现被拒（原因写明只能检视），不落推荐；交给检视照常落下', async () => {
  const { h } = await harness()
  try {
    const d = await delivered(h, 'm-1', 'implement')
    const exe = executionIdOf(d.dispatch_id)
    const done = await h.executors.hostToolRegistration!.onCall({ executionId: exe, toolName: 'handoff', callSeq: 1, args: { action: 'done', reason: '做完了' }, via: 'callback' })
    assert.equal(done.ok, false)
    assert.match(done.text, /只能：交给检视/u)
    const again = await h.executors.hostToolRegistration!.onCall({ executionId: exe, toolName: 'handoff', callSeq: 2, args: { action: 'next_member', instruction: '给下一位成员的信息', combo_ref: CLAUDE.comboRef, mode: 'implement', reason: 'r' }, via: 'callback' })
    assert.equal(again.ok, false)
    assert.deepEqual(h.f.store.list('handoff_suggestions').map(s => [s.verdict, s.reasons.map(r => r.code)]), [['rejected', ['edge_not_allowed']], ['rejected', ['edge_not_allowed']]])
    const ok = await h.executors.hostToolRegistration!.onCall({ executionId: exe, toolName: 'handoff', callSeq: 3, args: { action: 'next_member', instruction: '给下一位成员的信息', combo_ref: CLAUDE.comboRef, mode: 'verify', reason: '请检视' }, via: 'callback' })
    assert.equal(ok.ok, true, ok.text)
    const exec = executionOf(h, d.dispatch_id)!
    h.executors.writeTurn(exec.executor_session_id, exe, 'completed', '好了。')
    await h.emit(exec.executor_session_id, { kind: 'turn_completed', ...at() })
    await h.dispatch.idle()
    assert.deepEqual(recsOf(h, d.dispatch_id).map(r => [r.state, r.mode]), [['proposed', 'verify']])
  } finally { await h.f.close() }
})

test('F033 T038：旧会话建议旧值（rework）映射为实现，落下的推荐只写新行为；建议记录留原始入参', async () => {
  const { h } = await harness()
  try {
    const d = await suggestThenSettle(h, 'm-1', [{ action: 'next_member', combo_ref: CLAUDE.comboRef, mode: 'rework', instruction: '按意见改', reason: 'r' }])
    assert.deepEqual(recsOf(h, d.dispatch_id).map(r => r.mode), ['implement'])
    assert.equal(h.f.store.list('handoff_suggestions')[0]?.args.mode, 'rework')
  } finally { await h.f.close() }
})

test('F033 T041：成员建议非 done 时没写 instruction → 受理即拒（instruction_missing），回给成员的原因写明要给下一位成员、能独立读懂的信息', async () => {
  const { h } = await harness()
  try {
    const d = await delivered(h, 'm-1', 'discuss')
    const verdict = await h.executors.hostToolRegistration!.onCall({ executionId: executionIdOf(d.dispatch_id), toolName: 'handoff', callSeq: 1, args: { action: 'next_member', combo_ref: CLAUDE.comboRef, mode: 'implement', reason: 'r' }, via: 'callback' })
    assert.equal(verdict.ok, false)
    assert.match(verdict.text, /instruction 必填：写给下一位成员的一两句话/u)
    assert.deepEqual(h.f.store.list('handoff_suggestions').map(s => [s.verdict, s.reasons.map(r => r.code)]), [['rejected', ['instruction_missing']]])
  } finally { await h.f.close() }
})
