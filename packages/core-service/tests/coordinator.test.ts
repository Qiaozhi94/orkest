/**
 * F005 T021 / FR-006 / FR-007 / IR-005 / TR-002 / AC-006 — 协调调用（design §5「协调调用」表、§4 recommend 工具与载体清单）。
 *
 * - 触发：④ 自动（落推荐时）/ ③ / ② / 用户 ④；② 与用户 ④ 缺 about → about_required，about 不是 settled 或推荐 → about_invalid；
 *   about 是推荐 → subject 取其父派工；③ 的 about 可以是失败的成员；subject / 送出的建议按表写，推荐的 parent_dispatch_id 取 subject；
 * - 载体：Room → Config.defaultCarrier → dsh 原生；setRoomCarrier 以协调载体清单校验并经 RoomWriter 写；
 *   dsh 原生缺失 → failed(llm_unavailable)；CLI 载体经 runSealed，封闭失败 → failed、不降级；
 * - 先写 pending；done → no_next_step；无调用 / 校验不通过 → failed、不重试；原生成员执行器不可用时 dsh 原生不能作推荐目标
 *   （F041：可用时原生组合在派工目标清单里、可被推荐；载体解析不变，原生引用作载体仍走 ctx.llm）；
 * - 确定性 id（同键重放不再调用）、input_fields ⊆ 封闭集、输入不含消息正文与回答、不写 RoomParticipant。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { COORDINATOR_INPUT_FIELDS, coordinatorCallIdOf, executionIdOf } from '@qiaozhi/orkest-core-domain'
import type { CoordinatorCall, Dispatch } from '@qiaozhi/orkest-core-domain'

import { CoordinatorService, RECOMMEND_TOOL, nativeRefOf } from '../src/logic.ts'
import type { ComboFact, NativeCarrier, NativeRoute, Rejection } from '../src/logic.ts'
import { CLAUDE, CODEX, DEFAULT_FACTS, NATIVE_FACTS, NATIVE_MEMBER_HIGH, at, dispatchHarness } from './support/dispatch-harness.ts'
import { ManualTimers } from './support/fake-executors.ts'
import { answered, delivered, executionOf, reload } from './support/mode-harness.ts'

type H = Awaited<ReturnType<typeof dispatchHarness>>
const ROUTE: NativeRoute = { provider: 'deepseek', model: 'deepseek-v4' }
const NATIVE = nativeRefOf(ROUTE)

function llmDouble(h: () => H) {
  const calls: { prompt: string; pendingSeen: boolean }[] = []
  let next: unknown
  const carrier: NativeCarrier = {
    routes: async () => ({ routes: [ROUTE], unlisted: [] }),
    defaultRoute: async () => ROUTE,
    recommend: async input => {
      calls.push({ prompt: input.prompt, pendingSeen: h().f.store.list('coordinator_calls').some(c => c.outcome === 'pending') })
      const args = next
      next = undefined
      return args === undefined ? {} : { toolArgs: args }
    },
  }
  return { calls, carrier, script: (args: unknown) => { next = args } }
}

async function harness(opts: { llm?: boolean; defaultCarrier?: string; facts?: readonly ComboFact[] } = {}) {
  let coordinator: CoordinatorService | undefined
  const facts = opts.facts ?? DEFAULT_FACTS
  const h = await dispatchHarness({ f005: { facts: () => facts, onQuotaReplan: async d => { await coordinator!.quotaReplan(d) } } })
  const llm = llmDouble(() => h)
  coordinator = new CoordinatorService({
    ...h.f, comboFacts: async () => facts, executors: h.executors, ...(opts.llm === false ? {} : { llm: llm.carrier }),
    ...(opts.defaultCarrier === undefined ? {} : { defaultCarrier: () => opts.defaultCarrier }),
  }, h.dispatch)
  return { h, llm, coordinator }
}

const ok = <T>(r: T | Rejection): T => { assert.ok(!(typeof r === 'object' && r !== null && 'ok' in r), JSON.stringify(r)); return r as T }
const refused = (r: unknown): Rejection => { assert.ok(typeof r === 'object' && r !== null && 'ok' in r, JSON.stringify(r)); return r as Rejection }
const next = (combo = CLAUDE.comboRef, mode = 'verify') => ({ action: 'next_member', instruction: '给下一位成员的信息', combo_ref: combo, mode, reason: '换个组合验证' })

/** 派工、让成员调一次 handoff，再以回答结算。 */
async function settledWith(h: H, id: string, args: unknown | undefined, answer = '安装段写好了（回答正文）。'): Promise<Dispatch> {
  const d = await delivered(h, id, 'implement')
  if (args !== undefined) await h.executors.hostToolRegistration!.onCall({ executionId: executionIdOf(d.dispatch_id), toolName: 'handoff', callSeq: 1, args, via: 'callback' })
  const exec = executionOf(h, d.dispatch_id)!
  h.executors.writeTurn(exec.executor_session_id, exec.execution_id, 'completed', answer)
  await h.emit(exec.executor_session_id, { kind: 'turn_completed', ...at() })
  await h.dispatch.idle()
  return reload(h, d.dispatch_id)
}

test('③ user_asked：先写 pending 再调用；推荐落 coordinator_recommended、parent = subject；input_fields ⊆ 封闭集；输入不含回答正文；不写成员', async () => {
  const { h, llm, coordinator } = await harness()
  try {
    const d = await settledWith(h, 'm-1', next())
    const participants = h.f.store.list('participants').length
    llm.script({ action: 'next_member', instruction: '给下一位成员的信息', combo_ref: CLAUDE.comboRef, mode: 'verify', reason: '独立验证', candidates: [CLAUDE.comboRef], excluded: [{ combo_ref: CODEX.comboRef, reason: '是实现者' }] })
    const call = ok(await coordinator.askCoordinator(h.room.room_id, { reason: 'user_asked', idempotencyKey: 'ask-1' }))
    assert.deepEqual([call.id, call.trigger, call.initiated_by, call.outcome, call.subject_dispatch_id], [coordinatorCallIdOf(h.room.room_id, 'user:ask-1'), 'user_asked', 'user', 'recommended', d.dispatch_id])
    assert.equal(llm.calls[0]?.pendingSeen, true, '调用载体之前已写 pending')
    assert.equal(call.suggestion_ids.length, 1)
    assert.ok(call.input_fields.every(f => (COORDINATOR_INPUT_FIELDS as readonly string[]).includes(f)))
    assert.equal(llm.calls[0]!.prompt.includes('回答正文'), false, '不含回答正文')
    assert.equal(llm.calls[0]!.prompt.includes('@成员'), false, '不含消息正文')
    const rec = reload(h, call.recommended_dispatch_id!)
    assert.deepEqual([rec.state, rec.origin, rec.parent_dispatch_id, rec.recommendation?.coordinator_call_id, rec.recommendation?.rule], ['proposed', 'coordinator_recommended', d.dispatch_id, call.id, 'coordinator'])
    assert.deepEqual(rec.recommendation?.excluded, [{ combo_ref: CODEX.comboRef, reason: '是实现者' }])
    assert.equal(h.f.store.list('participants').length, participants, '协调调用不写 RoomParticipant')
    assert.ok(call.carrier_combo_ref === NATIVE && call.collab_meta_snapshot_id && call.duration_ms !== undefined)
  } finally { await h.f.close() }
})

test('同一触发键重放：返回同一条调用，不再调载体；done → no_next_step（不算失败）', async () => {
  const { h, llm, coordinator } = await harness()
  try {
    await settledWith(h, 'm-1', undefined)
    llm.script({ action: 'done', reason: '已经完成' })
    const first = ok(await coordinator.askCoordinator(h.room.room_id, { reason: 'user_asked', idempotencyKey: 'k' }))
    const again = ok(await coordinator.askCoordinator(h.room.room_id, { reason: 'user_asked', idempotencyKey: 'k' }))
    assert.equal(first.outcome, 'no_next_step')
    assert.deepEqual(again, first)
    assert.equal(llm.calls.length, 1)
  } finally { await h.f.close() }
})

test('失败即退化、不重试：无工具调用 → no_tool_call；入参带未知字段 → invalid_args；原生成员执行器不可用时推荐 dsh 原生 → combo_unknown', async () => {
  const { h, llm, coordinator } = await harness()
  try {
    await settledWith(h, 'm-1', undefined)
    const ask = async (key: string, args: unknown): Promise<CoordinatorCall> => { llm.script(args); return ok(await coordinator.askCoordinator(h.room.room_id, { reason: 'user_asked', idempotencyKey: key })) }
    const none = await ask('a', undefined)
    assert.deepEqual([none.outcome, none.failure_reason], ['failed', 'no_tool_call'])
    const extra = await ask('b', { ...next(), context: 'all' })
    assert.equal(extra.outcome, 'failed')
    assert.match(extra.failure_reason ?? '', /^invalid_args/u)
    const nested = await ask('c', { ...next(), excluded: [{ combo_ref: 'x', reason: 'y', why: 'z' }] })
    assert.match(nested.failure_reason ?? '', /^invalid_args/u, '元素同样是封闭对象')
    const native = await ask('d', { action: 'next_member', instruction: '给下一位成员的信息', combo_ref: NATIVE, mode: 'implement', reason: 'r' })
    assert.match(native.failure_reason ?? '', /combo_unknown/u)
    assert.equal(llm.calls.length, 4, '每次失败只调一次')
    assert.equal(h.f.store.list('dispatches').filter(d => d.origin === 'coordinator_recommended').length, 0)
  } finally { await h.f.close() }
})

test('F041 T009：原生成员执行器可用时原生组合在派工目标清单里——协调者推荐它被接受（落 coordinator_recommended，组合快照是原生成员组合）', async () => {
  const { h, llm, coordinator } = await harness({ facts: [...DEFAULT_FACTS, ...NATIVE_FACTS] })
  try {
    const d = await settledWith(h, 'm-1', undefined)
    llm.script({ action: 'next_member', instruction: '给下一位成员的信息', combo_ref: NATIVE_MEMBER_HIGH.comboRef, mode: 'verify', reason: '换一家模型独立验证' })
    const call = ok(await coordinator.askCoordinator(h.room.room_id, { reason: 'user_asked', idempotencyKey: 'native-target', about: d.dispatch_id }))
    assert.equal(call.outcome, 'recommended', JSON.stringify(call))
    const rec = reload(h, call.recommended_dispatch_id!)
    assert.deepEqual([rec.origin, rec.state, rec.combo_snapshot['combo_ref'], rec.combo_snapshot['executor_id']], ['coordinator_recommended', 'proposed', NATIVE_MEMBER_HIGH.comboRef, 'dsh-native'])
    assert.ok((await coordinator.carriers()).includes(NATIVE), '载体清单照旧含原生路由')
    assert.equal((await coordinator.carriers()).filter(r => r === NATIVE).length, 1, '原生成员组合（不可封闭）不另进载体清单，不与原生路由重复')
  } finally { await h.f.close() }
})

test('F041 T009：载体解析不变——原生成员组合可用时，原生引用作 Room 覆盖仍经 ctx.llm 调用，不拉起成员进程、不写派工', async () => {
  const { h, llm, coordinator } = await harness({ facts: [...DEFAULT_FACTS, ...NATIVE_FACTS] })
  try {
    await settledWith(h, 'm-1', undefined)
    ok(await coordinator.setRoomCarrier(h.room.room_id, NATIVE))
    const dispatches = h.f.store.list('dispatches').length
    llm.script({ action: 'done', reason: '完成' })
    const call = ok(await coordinator.askCoordinator(h.room.room_id, { reason: 'user_asked', idempotencyKey: 'native-carrier' }))
    assert.deepEqual([call.outcome, call.carrier_combo_ref], ['no_next_step', NATIVE])
    assert.equal(llm.calls.length, 1, '经 ctx.llm 调用')
    assert.equal(h.f.store.list('dispatches').length, dispatches, '协调不是派工')
  } finally { await h.f.close() }
})

test('④ 自动：派工结束时被拒建议全带额度不可用码 → 系统调用一次（subject = 该派工、送出它的 rejected 建议）；dsh 原生缺失 → failed(llm_unavailable)', async () => {
  const exhausted: readonly ComboFact[] = [DEFAULT_FACTS[0]!, { ...DEFAULT_FACTS[1]!, windows: [{ label: '5h', usedPercent: 100, resetsAt: 1 }] }]
  const { h, coordinator } = await harness({ llm: false, facts: exhausted })
  try {
    const d = await settledWith(h, 'm-1', next(CLAUDE.comboRef, 'implement'))
    const [call] = h.f.store.list('coordinator_calls')
    assert.ok(call)
    assert.deepEqual([call.trigger, call.initiated_by, call.subject_dispatch_id, call.outcome, call.failure_reason], ['quota_replan', 'system', d.dispatch_id, 'failed', 'llm_unavailable'])
    assert.deepEqual(call.suggestion_ids, h.f.store.list('handoff_suggestions').map(s => s.id))
    assert.equal(call.id, coordinatorCallIdOf(h.room.room_id, `quota_replan:${d.dispatch_id}`))
    h.f.tick()
    await coordinator.quotaReplan(d)
    assert.deepEqual(h.f.store.list('coordinator_calls'), [call], '重跑命中同一条、原样返回，不再调一次载体')
  } finally { await h.f.close() }
})

test('② / 用户 ④ 缺 about → about_required；about 不是 settled 或推荐 → about_invalid；about 是推荐 → subject 取其父派工；③ 的 about 可以是失败的成员', async () => {
  const { h, llm, coordinator } = await harness()
  try {
    const room = h.room.room_id
    assert.equal(refused(await coordinator.askCoordinator(room, { reason: 'no_suggestion', idempotencyKey: 'a' })).rule, 'about_required')
    assert.equal(refused(await coordinator.askCoordinator(room, { reason: 'quota_replan', idempotencyKey: 'b' })).rule, 'about_required')
    const parent = await settledWith(h, 'm-1', next())
    const rec = h.f.store.list('dispatches').find(d => d.parent_dispatch_id === parent.dispatch_id)!
    const running = await delivered(h, 'm-2', 'discuss', [CLAUDE.comboRef])
    assert.equal(refused(await coordinator.askCoordinator(room, { reason: 'no_suggestion', about: running.dispatch_id, idempotencyKey: 'c' })).rule, 'about_invalid')
    assert.equal(refused(await coordinator.askCoordinator(room, { reason: 'no_suggestion', about: 'dsp_nope', idempotencyKey: 'd' })).rule, 'about_invalid')
    llm.script({ action: 'done', reason: 'r' })
    const viaRec = ok(await coordinator.askCoordinator(room, { reason: 'no_suggestion', about: rec.dispatch_id, idempotencyKey: 'e' }))
    assert.deepEqual([viaRec.subject_dispatch_id, viaRec.suggestion_ids], [parent.dispatch_id, []], '② 不送建议')
    const exec = executionOf(h, running.dispatch_id)!
    await h.emit(exec.executor_session_id, { kind: 'error', code: 'protocol', message: 'boom', ...at() })
    assert.equal(reload(h, running.dispatch_id).state, 'failed')
    llm.script({ action: 'done', reason: 'r' })
    const onFailed = ok(await coordinator.askCoordinator(room, { reason: 'user_asked', about: running.dispatch_id, idempotencyKey: 'f' }))
    assert.equal(onFailed.subject_dispatch_id, running.dispatch_id, '③ 可以就失败的成员发起')
  } finally { await h.f.close() }
})

test('载体：Room 覆盖 → Config 缺省 → dsh 原生；setRoomCarrier 以协调载体清单校验（unknown_carrier）、null 清除；CLI 载体经 runSealed，封闭失败不降级', async () => {
  const { h, llm, coordinator } = await harness({ defaultCarrier: CODEX.comboRef })
  try {
    await answered(h, 'm-1', 'implement', '好了。')
    const room = h.room.room_id
    assert.equal(refused(await coordinator.setRoomCarrier(room, 'nope/x/y/z')).code, 'unknown_carrier')
    assert.deepEqual([...await coordinator.carriers()].sort(), [CODEX.comboRef, CLAUDE.comboRef, NATIVE].sort())

    h.executors.sealedScript = async () => ({ ended: 'sealed_failed', reason: 'init 帧里有别的工具' })
    const byDefault = ok(await coordinator.askCoordinator(room, { reason: 'user_asked', idempotencyKey: 'a' }))
    assert.deepEqual([byDefault.carrier_combo_ref, byDefault.outcome, byDefault.failure_reason], [CODEX.comboRef, 'failed', 'sealed_failed'])
    assert.equal(llm.calls.length, 0, '封闭失败不降级到别的载体')
    const sealed = h.executors.sealedRuns[0]!
    assert.deepEqual([sealed.executorId, sealed.hostTools.map(t => t.name)], ['codex', ['recommend']])

    ok(await coordinator.setRoomCarrier(room, CLAUDE.comboRef))
    assert.equal(h.f.store.get('rooms', room)?.coordinator_combo_ref, CLAUDE.comboRef)
    h.executors.sealedScript = async request => {
      await request.onHostToolCall({ toolName: 'recommend', callSeq: 1, args: { action: 'done', reason: '够了' }, via: 'callback' })
      return { ended: 'completed', cliSessionRef: 'cli-ses-1' }
    }
    const byRoom = ok(await coordinator.askCoordinator(room, { reason: 'user_asked', idempotencyKey: 'b' }))
    assert.deepEqual([byRoom.carrier_combo_ref, byRoom.outcome, byRoom.sealed_session_ref], [CLAUDE.comboRef, 'no_next_step', 'cli-ses-1'])

    const cleared = ok(await coordinator.setRoomCarrier(room, null))
    assert.equal(cleared.coordinator_combo_ref, undefined)
  } finally { await h.f.close() }
})

test('没有 Room 覆盖也没有 Config 缺省 → dsh 原生缺省路由', async () => {
  const { h, llm, coordinator } = await harness()
  try {
    await answered(h, 'm-1', 'implement', '好了。')
    llm.script({ action: 'done', reason: 'r' })
    const call = ok(await coordinator.askCoordinator(h.room.room_id, { reason: 'user_asked', idempotencyKey: 'a' }))
    assert.equal(call.carrier_combo_ref, NATIVE)
    assert.equal(h.executors.sealedRuns.length, 0)
  } finally { await h.f.close() }
})

test('recommend 的入参 schema：外层与每个元素都封闭（穷尽断言）', () => {
  const schema = RECOMMEND_TOOL.inputSchema as { properties: Record<string, { items?: { properties: Record<string, unknown>; additionalProperties: boolean } }>; additionalProperties: boolean; required: string[] }
  assert.equal(schema.additionalProperties, false)
  assert.deepEqual(Object.keys(schema.properties).sort(), ['action', 'candidates', 'combo_ref', 'excluded', 'instruction', 'mode', 'reason', 'tiers'])
  assert.deepEqual(schema.required, ['action', 'reason'])
  assert.deepEqual(Object.keys(schema.properties.excluded!.items!.properties).sort(), ['combo_ref', 'reason'])
  assert.deepEqual(Object.keys(schema.properties.tiers!.items!.properties).sort(), ['basis', 'combo_ref', 'tier'])
  assert.equal(schema.properties.excluded!.items!.additionalProperties, false)
  assert.equal(schema.properties.tiers!.items!.additionalProperties, false)
})

test('重启残留的 pending 调用 → failed(interrupted)', async () => {
  const { h, coordinator } = await harness()
  try {
    await answered(h, 'm-1', 'implement', '好了。')
    const now = h.f.now()
    await h.f.store.put('coordinator_calls', {
      id: 'cc_left', room_id: h.room.room_id, trigger: 'user_asked', initiated_by: 'user', carrier_combo_ref: NATIVE, collab_meta_snapshot_id: 'cms_x',
      suggestion_ids: [], input_fields: ['system_prompt'], outcome: 'pending', created_at: now,
    })
    assert.equal(await coordinator.failInterrupted(), 1)
    assert.deepEqual([h.f.store.get('coordinator_calls', 'cc_left')?.outcome, h.f.store.get('coordinator_calls', 'cc_left')?.failure_reason], ['failed', 'interrupted'])
  } finally { await h.f.close() }
})

test('F005-CODE-001：写入 pending 之后任何异常都落 failed(internal_error)，不永久停在 pending（runSealed 抛错 / propose 抛错）', async () => {
  const { h, llm, coordinator } = await harness({ defaultCarrier: CODEX.comboRef })
  try {
    await answered(h, 'm-1', 'implement', '好了。')
    const room = h.room.room_id
    h.executors.sealedScript = async () => { throw new Error('进程拉不起来') }
    const sealed = ok(await coordinator.askCoordinator(room, { reason: 'user_asked', idempotencyKey: 'a' }))
    assert.deepEqual([sealed.outcome, sealed.failure_reason?.startsWith('internal_error')], ['failed', true])
    assert.match(sealed.failure_reason ?? '', /进程拉不起来/u)

    ok(await coordinator.setRoomCarrier(room, NATIVE))
    const propose = h.dispatch.propose.bind(h.dispatch)
    h.dispatch.propose = async () => { throw new Error('存储写失败') }
    llm.script(next())
    const proposing = ok(await coordinator.askCoordinator(room, { reason: 'user_asked', idempotencyKey: 'b' }))
    assert.deepEqual([proposing.outcome, proposing.failure_reason?.startsWith('internal_error')], ['failed', true])
    h.dispatch.propose = propose
    assert.equal(h.f.store.list('coordinator_calls').some(c => c.outcome === 'pending'), false, '没有任何一条停在 pending')
  } finally { await h.f.close() }
})

test('F005-CODE-009：同一触发键并发（用户双击 / 运行期通知与补发扫描重叠）→ 载体只调一次，两次返回同一条调用', async () => {
  const { h, llm, coordinator } = await harness()
  try {
    await answered(h, 'm-1', 'implement', '好了。')
    llm.script({ action: 'done', reason: 'r' })
    const [a, b] = await Promise.all([
      coordinator.askCoordinator(h.room.room_id, { reason: 'user_asked', idempotencyKey: 'dbl' }),
      coordinator.askCoordinator(h.room.room_id, { reason: 'user_asked', idempotencyKey: 'dbl' }),
    ])
    assert.equal(llm.calls.length, 1)
    assert.deepEqual(ok(a), ok(b))
    assert.equal(ok(a).outcome, 'no_next_step')
  } finally { await h.f.close() }
})

test('F005-CODE-028：系统入口同样按触发键合并在途调用（runSystemCall / quotaReplan 并发只调一次）；首次出错后在途项被清掉，同键重试会真的再调', async () => {
  const { h, llm, coordinator } = await harness()
  try {
    const d = await answered(h, 'm-1', 'implement', '好了。')
    const conflict = { roomId: h.room.room_id, trigger: 'conflict' as const, initiatedBy: 'system' as const, triggerKey: 'conflict:g-1', suggestionIds: [] }
    const [a, b] = await Promise.all([coordinator.runSystemCall(conflict), coordinator.runSystemCall(conflict)])
    assert.equal(llm.calls.length, 1)
    assert.deepEqual(a, b)
    const [c, e] = await Promise.all([coordinator.quotaReplan(d), coordinator.quotaReplan(d)])
    assert.equal(llm.calls.length, 2)
    assert.deepEqual(c, e)
  } finally { await h.f.close() }

  const flaky = await harness()
  try {
    await answered(flaky.h, 'm-1', 'implement', '好了。')
    let fail = true
    const coordinator = new CoordinatorService({
      ...flaky.h.f, executors: flaky.h.executors, llm: flaky.llm.carrier,
      comboFacts: async () => { if (fail) { fail = false; throw new Error('探测失败') } return DEFAULT_FACTS },
    }, flaky.h.dispatch)
    const request = { roomId: flaky.h.room.room_id, trigger: 'conflict' as const, initiatedBy: 'system' as const, triggerKey: 'conflict:g-2', suggestionIds: [] }
    await assert.rejects(coordinator.runSystemCall(request), /探测失败/u)
    flaky.llm.script({ action: 'done', reason: 'r' })
    const retried = await coordinator.runSystemCall(request)
    assert.equal(flaky.llm.calls.length, 1, '在途项没清掉的话，重试拿到的还是那次失败')
    assert.equal(retried?.outcome, 'no_next_step')
  } finally { await flaky.h.f.close() }
})

test('F005-CODE-012：缺省载体清成空串 → 视为未设置、回落 dsh 原生；不在协调载体清单里 → 明确 failed(unknown_carrier)，不去拉起', async () => {
  const empty = await harness({ defaultCarrier: '' })
  try {
    await answered(empty.h, 'm-1', 'implement', '好了。')
    empty.llm.script({ action: 'done', reason: 'r' })
    const call = ok(await empty.coordinator.askCoordinator(empty.h.room.room_id, { reason: 'user_asked', idempotencyKey: 'a' }))
    assert.deepEqual([call.carrier_combo_ref, call.outcome], [NATIVE, 'no_next_step'])
  } finally { await empty.h.f.close() }

  const stale = await harness({ defaultCarrier: 'zcode/cli-login/glm-4.6/' })
  try {
    await answered(stale.h, 'm-1', 'implement', '好了。')
    const call = ok(await stale.coordinator.askCoordinator(stale.h.room.room_id, { reason: 'user_asked', idempotencyKey: 'b' }))
    assert.deepEqual([call.outcome, call.failure_reason?.startsWith('unknown_carrier')], ['failed', true])
    assert.equal(stale.h.executors.sealedRuns.length, 0, '清单外的载体不去拉起')
  } finally { await stale.h.f.close() }
})

test('F005-CODE-025：清单暂时拿不到不判过期——原生列模型出错 / CLI 执行器离线 → 走原调用路径；执行器在线且清单里确实没有才判 unknown_carrier', async () => {
  const listFails = await harness({ defaultCarrier: NATIVE })
  try {
    await answered(listFails.h, 'm-1', 'implement', '好了。')
    const flaky: NativeCarrier = { ...listFails.llm.carrier, routes: async () => { throw new Error('listModels 503') } }
    const coordinator = new CoordinatorService({ ...listFails.h.f, comboFacts: async () => DEFAULT_FACTS, executors: listFails.h.executors, llm: flaky, defaultCarrier: () => NATIVE }, listFails.h.dispatch)
    listFails.llm.script({ action: 'done', reason: 'r' })
    const call = ok(await coordinator.askCoordinator(listFails.h.room.room_id, { reason: 'user_asked', idempotencyKey: 'n' }))
    assert.deepEqual([call.carrier_combo_ref, call.outcome], [NATIVE, 'no_next_step'], '路由清单读不出时照常调用')
  } finally { await listFails.h.f.close() }

  const other = 'claude-code/cli-login/claude-opus-4-1/high'
  const offline = await harness({ defaultCarrier: other })
  try {
    await answered(offline.h, 'm-1', 'implement', '好了。')
    offline.h.executors.setOffline('claude-code', '登录过期')
    const call = ok(await offline.coordinator.askCoordinator(offline.h.room.room_id, { reason: 'user_asked', idempotencyKey: 'o' }))
    assert.equal(call.failure_reason?.startsWith('unknown_carrier'), false, `执行器离线不是设置过期：${call.failure_reason}`)
    assert.equal(offline.h.executors.sealedRuns.length, 1, '走原调用路径，由封闭执行报告不可用')
    offline.h.executors.setOffline('claude-code', undefined)
    const again = ok(await offline.coordinator.askCoordinator(offline.h.room.room_id, { reason: 'user_asked', idempotencyKey: 'p' }))
    assert.deepEqual([again.outcome, again.failure_reason?.startsWith('unknown_carrier')], ['failed', true], '在线且清单里没有 → 过期')
    assert.equal(offline.h.executors.sealedRuns.length, 1)
  } finally { await offline.h.f.close() }
})

test('F005-CODE-013：失败路径逐一落 failed 且原因可辨——原生超时（手动定时器）/ 载体报错 / 封闭执行超时 / propose 被拒', async () => {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  const timers = new ManualTimers()
  let behave: 'hang' | 'throw' | 'next' = 'hang'
  const llm: NativeCarrier = {
    routes: async () => ({ routes: [ROUTE], unlisted: [] }), defaultRoute: async () => ROUTE,
    recommend: async input => {
      if (behave === 'hang') return new Promise(() => { input.signal.addEventListener('abort', () => undefined) })
      if (behave === 'throw') throw new Error('401 Unauthorized')
      return { toolArgs: next() }
    },
  }
  const coordinator = new CoordinatorService({ ...h.f, comboFacts: async () => DEFAULT_FACTS, executors: h.executors, llm, timers }, h.dispatch)
  try {
    await answered(h, 'm-1', 'implement', '好了。')
    const room = h.room.room_id
    const pending = coordinator.askCoordinator(room, { reason: 'user_asked', idempotencyKey: 't' })
    for (let i = 0; i < 50 && timers.size === 0; i++) await new Promise(res => setTimeout(res, 2))
    timers.fireAll()
    const timedOut = ok(await pending)
    assert.deepEqual([timedOut.outcome, timedOut.failure_reason], ['failed', 'timeout'])

    behave = 'throw'
    const broken = ok(await coordinator.askCoordinator(room, { reason: 'user_asked', idempotencyKey: 'e' }))
    assert.equal(broken.outcome, 'failed')
    assert.match(broken.failure_reason ?? '', /^carrier_error: 401/u)

    ok(await coordinator.setRoomCarrier(room, CODEX.comboRef))
    h.executors.sealedScript = async () => ({ ended: 'timeout', reason: '60000 ms 内没有结束' })
    const sealedTimeout = ok(await coordinator.askCoordinator(room, { reason: 'user_asked', idempotencyKey: 's' }))
    assert.deepEqual([sealedTimeout.outcome, sealedTimeout.failure_reason], ['failed', 'timeout'])

    ok(await coordinator.setRoomCarrier(room, null))
    behave = 'next'
    const propose = h.dispatch.propose.bind(h.dispatch)
    h.dispatch.propose = async () => ({ ok: false, code: 'room_not_found', message: 'x' })
    const refused = ok(await coordinator.askCoordinator(room, { reason: 'user_asked', idempotencyKey: 'p' }))
    h.dispatch.propose = propose
    assert.deepEqual([refused.outcome, refused.failure_reason], ['failed', 'propose_rejected: room_not_found'])
    assert.equal(h.f.store.list('coordinator_calls').some(c => c.outcome === 'pending'), false)
  } finally { await h.f.close() }
})

test('F005-CODE-029：某个 provider 列模型出错时，Room 覆盖照常接受健康 provider 与出错 provider 的原生载体；健康 provider 里确实没有的模型才拒 unknown_carrier', async () => {
  const { h, llm } = await harness()
  try {
    const partial: NativeCarrier = { ...llm.carrier, routes: async () => ({ routes: [ROUTE], unlisted: ['broken'] }) }
    const coordinator = new CoordinatorService({ ...h.f, comboFacts: async () => DEFAULT_FACTS, executors: h.executors, llm: partial }, h.dispatch)
    const room = h.room.room_id
    assert.ok((await coordinator.carriers()).includes(NATIVE), '健康 provider 的路由仍在清单里')
    ok(await coordinator.setRoomCarrier(room, NATIVE))
    ok(await coordinator.setRoomCarrier(room, nativeRefOf({ provider: 'broken', model: 'm-1' })))
    assert.equal(refused(await coordinator.setRoomCarrier(room, nativeRefOf({ provider: ROUTE.provider, model: 'gone' }))).code, 'unknown_carrier')
  } finally { await h.f.close() }
})

test('F005-CODE-026：③ 的 subject 属并行组时，done 建议排在非 done 之后（与冲突仲裁同一口径），即使它提出得更早', async () => {
  const { h, llm, coordinator } = await harness()
  try {
    // F033：讨论节点的出边允许 done 与交给任一行为（实现节点只允许交给检视，两条建议都会被拒）。
    const r = await h.dispatch.send({ roomId: h.room.room_id, clientMessageId: 'm-g', body: '@两位 讨论', mentions: [{ comboRef: CODEX.comboRef }, { comboRef: CLAUDE.comboRef }], mode: 'discuss' })
    assert.ok(r.ok)
    await h.elapse()
    const [a, b] = r.dispatches.map(d => reload(h, d.dispatch_id)) as [Dispatch, Dispatch]
    const call = (d: Dispatch, args: unknown) => h.executors.hostToolRegistration!.onCall({ executionId: executionIdOf(d.dispatch_id), toolName: 'handoff', callSeq: 1, args, via: 'callback' })
    await call(a, { action: 'done', reason: '没有下一步' })
    h.f.tick()
    await call(b, { action: 'next_member', instruction: '给下一位成员的信息', combo_ref: CLAUDE.comboRef, mode: 'plan', reason: '先规划' })
    for (const d of [a, b]) {
      const exec = executionOf(h, d.dispatch_id)!
      h.executors.writeTurn(exec.executor_session_id, exec.execution_id, 'completed', '好了。')
      await h.emit(exec.executor_session_id, { kind: 'turn_completed', ...at() })
    }
    llm.script({ action: 'done', reason: 'r' })
    const asked = ok(await coordinator.askCoordinator(h.room.room_id, { reason: 'user_asked', about: a.dispatch_id, idempotencyKey: 'g' }))
    const idOf = (d: Dispatch) => h.f.store.list('handoff_suggestions').find(s => s.dispatch_id === d.dispatch_id)!.id
    assert.deepEqual(asked.suggestion_ids, [idOf(b), idOf(a)])
  } finally { await h.f.close() }
})

test('F005-CODE-018：③ 的 subject 属并行组时，送出的组内建议按展示顺序（自然后继优先于提出时间），不是存储顺序', async () => {
  const { h, llm, coordinator } = await harness()
  try {
    const r = await h.dispatch.send({ roomId: h.room.room_id, clientMessageId: 'm-g', body: '@两位 实现', mentions: [{ comboRef: CODEX.comboRef }, { comboRef: CLAUDE.comboRef }], mode: 'implement' })
    assert.ok(r.ok)
    await h.elapse()
    // F033：在开发实例的实现节点上，合法出边只有「交给检视」，展示顺序里的自然后继无从区分；这里模拟升级前就在飞的派工
    // （没有实例记录 → 不查出边，旧值照映射），自然后继（实现 → 检视）仍决定展示顺序。
    for (const d of r.dispatches) {
      const { behavior_combo_instance_id: _i, behavior_node_id: _n, behavior_combo_def_version: _v, ...legacy } = reload(h, d.dispatch_id)
      await h.f.store.put('dispatches', legacy)
    }
    const [a, b] = r.dispatches.map(d => reload(h, d.dispatch_id)) as [Dispatch, Dispatch]
    const call = (d: Dispatch, args: unknown) => h.executors.hostToolRegistration!.onCall({ executionId: executionIdOf(d.dispatch_id), toolName: 'handoff', callSeq: 1, args, via: 'callback' })
    await call(a, { action: 'next_member', instruction: '给下一位成员的信息', combo_ref: CLAUDE.comboRef, mode: 'plan', reason: '先规划' })
    h.f.tick()
    await call(b, { action: 'next_member', instruction: '给下一位成员的信息', combo_ref: CODEX.comboRef, mode: 'verify', reason: '验证' })
    for (const d of [a, b]) {
      const exec = executionOf(h, d.dispatch_id)!
      h.executors.writeTurn(exec.executor_session_id, exec.execution_id, 'completed', '好了。')
      await h.emit(exec.executor_session_id, { kind: 'turn_completed', ...at() })
    }
    llm.script({ action: 'done', reason: 'r' })
    const asked = ok(await coordinator.askCoordinator(h.room.room_id, { reason: 'user_asked', about: a.dispatch_id, idempotencyKey: 'g' }))
    const verify = h.f.store.list('handoff_suggestions').find(s => s.dispatch_id === b.dispatch_id)!
    assert.equal(asked.suggestion_ids[0], verify.id, '实现之后的自然后继是验证：排在先提出的规划前面')
  } finally { await h.f.close() }
})

const OPENCODE_REF = 'opencode//opencode-go%2Fdeepseek-v4.1-flash/'
const OPENCODE_FACT: ComboFact = { comboRef: OPENCODE_REF, label: 'OpenCode', available: true, rateLimits: false, sealed: false }

test('F007 FR-011 / AC-012：协调载体清单只列可封闭的组合——含 Codex / Claude 与原生路由、不含 OpenCode；派工目标仍含 OpenCode', async () => {
  const { h, coordinator } = await harness({ facts: [...DEFAULT_FACTS, OPENCODE_FACT] })
  try {
    const carriers = await coordinator.carriers()
    assert.deepEqual(carriers, [CODEX.comboRef, CLAUDE.comboRef, NATIVE])
    assert.equal(carriers.includes(OPENCODE_REF), false)
    ok(await coordinator.overrideTier(OPENCODE_REF, 'strong'))
    const refusedRoom = refused(await coordinator.setRoomCarrier(h.room.room_id, OPENCODE_REF))
    assert.equal(refusedRoom.code, 'unknown_carrier', 'Room 覆盖设为 OpenCode 组合被拒')
  } finally { await h.f.close() }
})

test('F007 FR-011 / AC-012：全局缺省载体 / 已存的 Room 覆盖指向 OpenCode → 协调调用落 failed(unknown_carrier)，不拉起进程', async () => {
  const byDefault = await harness({ facts: [...DEFAULT_FACTS, OPENCODE_FACT], defaultCarrier: OPENCODE_REF })
  try {
    await answered(byDefault.h, 'm-1', 'implement', '好了。')
    const call = ok(await byDefault.coordinator.askCoordinator(byDefault.h.room.room_id, { reason: 'user_asked', idempotencyKey: 'a' }))
    assert.deepEqual([call.outcome, call.failure_reason?.startsWith('unknown_carrier')], ['failed', true])
    assert.equal(byDefault.h.executors.sealedRuns.length, 0, '不拉起 OpenCode、不产生 sealed_failed')
  } finally { await byDefault.h.f.close() }

  const byRoom = await harness({ facts: [...DEFAULT_FACTS, OPENCODE_FACT] })
  try {
    await answered(byRoom.h, 'm-1', 'implement', '好了。')
    const room = byRoom.h.f.store.get('rooms', byRoom.h.room.room_id)!
    await byRoom.h.f.store.put('rooms', { ...room, coordinator_combo_ref: OPENCODE_REF })
    const call = ok(await byRoom.coordinator.askCoordinator(byRoom.h.room.room_id, { reason: 'user_asked', idempotencyKey: 'b' }))
    assert.deepEqual([call.outcome, call.failure_reason?.startsWith('unknown_carrier')], ['failed', true])
    assert.equal(byRoom.h.executors.sealedRuns.length, 0)
  } finally { await byRoom.h.f.close() }

  const offline = await harness({ defaultCarrier: OPENCODE_REF })
  try {
    await answered(offline.h, 'm-1', 'implement', '好了。')
    offline.h.executors.register('opencode')
    offline.h.executors.setOffline('opencode', '未登录')
    const call = ok(await offline.coordinator.askCoordinator(offline.h.room.room_id, { reason: 'user_asked', idempotencyKey: 'c' }))
    assert.deepEqual([call.outcome, call.failure_reason?.startsWith('unknown_carrier')], ['failed', true], '不可封闭的执行器离线也不是「清单暂时拿不到」')
    assert.equal(offline.h.executors.sealedRuns.length, 0)
  } finally { await offline.h.f.close() }
})
