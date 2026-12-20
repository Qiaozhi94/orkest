/**
 * F004 T013：交付路径的快照读取、装配、渲染与落盘（spec FR-002 / TR-001 / DR-002、AC-002 / AC-003；design §5 第 2–7 步）。
 *
 * - 队列外读快照，只对 rendered 的回答读正文（in_session 的不读）；W1b 只做纯函数装配与一次 intent 写入（DOC-026）；
 * - 只渲染 rendered 项；context_sources = rendered 项的 id；F003 开的会话按其 context_sources 判 in_session（DOC-019）；
 * - 装配结果（context_refs / independence / context_manual）先写 handing_off intent，对账补写 submitted 时原样落盘（DOC-025）；
 * - 装配失败以返回值走 rejectBeforeHandoff → assembly_failed，失败码不是 start_interrupted（DOC-030 / 033），编号成员置 left（DOC-032）；
 * - 可选来源不可读：照常 submitted，该项 omitted（DOC-035）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { dispatchStartOperationIdOf, executionIdOf, messageIdOf } from '@qiaozhi/orkest-core-domain'
import type { Dispatch } from '@qiaozhi/orkest-core-domain'

import { CLAUDE, CODEX, DEFAULT_FACTS, ZCODE, dispatchHarness } from './support/dispatch-harness.ts'
import { answered, delivered, executionOf, promptOf, reload, reviewed, sendMode } from './support/mode-harness.ts'

const GOAL = '把 README 的安装段补全'

test('续派只渲染会话里还没有的来源；context_sources = rendered 项；context_refs 记全部来源', async () => {
  const h = await dispatchHarness()
  try {
    const first = await answered(h, 'm-1', 'implement', '安装段写好了。')
    assert.ok(promptOf(h, first.dispatch_id).includes(GOAL), '首派渲染目标')
    await delivered(h, 'm-2', 'discuss', [CLAUDE.comboRef])
    const second = await delivered(h, 'm-3', 'implement')
    const prompt = promptOf(h, second.dispatch_id)
    assert.equal(prompt.includes(GOAL), false)
    assert.equal(prompt.includes('@成员 m-1'), false)
    assert.equal(prompt.includes('安装段写好了。'), false, '会话自己的回答不重复下发')
    assert.ok(prompt.includes('@成员 m-2'), '上次交付之后的新消息')
    assert.ok(prompt.includes('@成员 m-3'), '指令')
    const refs = second.context_refs ?? []
    const byId = Object.fromEntries(refs.map(r => [r.id, r.delivery]))
    assert.deepEqual(byId, {
      [h.task.task_id]: 'in_session', [messageIdOf(h.room.room_id, 'm-1')]: 'in_session', [messageIdOf(h.room.room_id, 'm-2')]: 'rendered',
      [first.dispatch_id]: 'in_session', [messageIdOf(h.room.room_id, 'm-3')]: 'rendered',
    })
    assert.deepEqual([...second.context_sources], refs.filter(r => r.delivery === 'rendered').map(r => r.id))
    assert.equal(second.context_manual, false)
  } finally { await h.f.close() }
})

test('F003 开的会话首次被续派：以其 context_sources 判 in_session，只渲染增量（DOC-019）', async () => {
  const h = await dispatchHarness()
  try {
    const first = await answered(h, 'm-1', 'implement', '安装段写好了。')
    const legacy: Record<string, unknown> = { ...reload(h, first.dispatch_id), context_sources: [h.task.task_id, messageIdOf(h.room.room_id, 'm-1')] }
    for (const k of ['mode', 'mode_source', 'context_policy', 'context_refs', 'independence', 'context_manual']) delete legacy[k]
    await h.f.store.put('dispatches', legacy as unknown as Dispatch)
    const second = await delivered(h, 'm-2', 'implement')
    assert.equal(h.executors.calls.continue.length, 1)
    const prompt = promptOf(h, second.dispatch_id)
    assert.equal(prompt.includes(GOAL), false)
    assert.equal(prompt.includes('@成员 m-1'), false)
    assert.ok(prompt.includes('@成员 m-2'))
  } finally { await h.f.close() }
})

test('in_session 的回答不读正文：自己的上次结果日志读不出时，回到实现（F033：视同返工）照常交付（只读检视意见）', async () => {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  try {
    const impl = await answered(h, 'm-1', 'implement', '安装段写好了。')
    await reviewed(h, 'm-v', impl.dispatch_id, 'fail', CLAUDE.comboRef, '不通过：缺 corepack enable。')
    const ownSession = executionOf(h, impl.dispatch_id)!.executor_session_id
    h.executors.failLogRead(ownSession)
    const readsBefore = h.executors.calls.readSessionEvents.length
    const rework = await delivered(h, 'm-2', 'implement')
    assert.equal(rework.state, 'submitted')
    assert.equal(h.executors.calls.readSessionEvents.slice(readsBefore).includes(ownSession), false, '交付时没读自己会话的日志')
    assert.ok(promptOf(h, rework.dispatch_id).includes('不通过：缺 corepack enable。'))
    assert.equal(rework.context_refs?.find(r => r.role === 'result')?.delivery, 'in_session')
  } finally { await h.f.close() }
})

test('必需来源不可读 → failed(unreadable_source)；没有候选 → failed(missing_source)；都经 assembly_failed、不是 start_interrupted，执行器零调用', async () => {
  const h = await dispatchHarness()
  try {
    const impl = await answered(h, 'm-1', 'implement', '写好了。')
    h.executors.failLogRead(executionOf(h, impl.dispatch_id)!.executor_session_id)
    const calls = () => h.executors.calls.start.length + h.executors.calls.continue.length
    const before = calls()
    const unreadable = await delivered(h, 'm-v', 'verify', [CLAUDE.comboRef], { subjectDispatchId: impl.dispatch_id })
    assert.deepEqual([unreadable.state, unreadable.failure_code], ['failed', 'unreadable_source'])
    assert.equal(h.f.operations.get(dispatchStartOperationIdOf(unreadable.dispatch_id))?.outcome, 'unreadable_source')
    // F033：返工不再新派；没有候选的必需来源改用「检视一条不存在的派工」。
    const missing = await delivered(h, 'm-rw', 'verify', [CODEX.comboRef], { subjectDispatchId: 'dsp_nope' })
    assert.deepEqual([missing.state, missing.failure_code], ['failed', 'missing_source'], '检视对象不在候选里')
    assert.equal(calls(), before)
    assert.equal(h.f.store.get('participants', unreadable.target_participant_id)?.state, 'active', 'F062：专职检视成员不因单次失败置 left')
    assert.equal(h.f.store.get('participants', impl.target_participant_id)?.state, 'active', '默认成员不受影响')
  } finally { await h.f.close() }
})

test('可选来源不可读（换新会话后的「上次结果」）：照常交付，该项 omitted、不进 context_sources', async () => {
  const h = await dispatchHarness()
  try {
    const impl = await answered(h, 'm-1', 'implement', '写好了。')
    const session = executionOf(h, impl.dispatch_id)!.executor_session_id
    h.executors.setAlive(session, false)
    h.executors.failTakeover(session)
    h.executors.failLogRead(session)
    const next = await delivered(h, 'm-2', 'implement')
    assert.equal(next.state, 'submitted')
    assert.equal(next.context_refs?.find(r => r.id === impl.dispatch_id)?.delivery, 'omitted')
    assert.equal(next.context_sources.includes(impl.dispatch_id), false)
    assert.equal(promptOf(h, next.dispatch_id).includes('写好了。'), false)
  } finally { await h.f.close() }
})

test('F002 同步拒绝验证派工：failed(原码)，F062 专职检视成员保持 active', async () => {
  const h = await dispatchHarness()
  try {
    const impl = await answered(h, 'm-1', 'implement', '写好了。')
    h.executors.reject('start', 'not_ready')
    const verify = await delivered(h, 'm-v', 'verify', [CLAUDE.comboRef], { subjectDispatchId: impl.dispatch_id })
    assert.deepEqual([verify.state, verify.failure_code], ['failed', 'not_ready'])
    assert.equal(h.f.store.get('participants', verify.target_participant_id)?.state, 'active')
  } finally { await h.f.close() }
})

test('验证派工写入独立性结论；粘贴且命中本次渲染的来源 → context_manual = true', async () => {
  const h = await dispatchHarness()
  try {
    const answer = '安装段写好了：先执行 corepack enable，再 pnpm install，最后运行 pnpm test 确认全部通过。'
    const impl = await answered(h, 'm-1', 'implement', answer)
    const body = `@成员 m-v 结果：${answer}`
    const start = body.indexOf(answer)
    const r = await h.dispatch.send({
      roomId: h.room.room_id, clientMessageId: 'm-v', body, mentions: [{ comboRef: ZCODE.comboRef }], mode: 'verify', subjectDispatchId: impl.dispatch_id,
      pasteMarks: [{ start, end: start + answer.length }],
    })
    assert.ok(r.ok)
    await h.elapse()
    const verify = reload(h, r.dispatches[0]!.dispatch_id)
    assert.deepEqual(verify.independence, {
      verdict: 'independent', newSession: true, newParticipant: true, sameCombo: false, expanded: false, subjectDispatchId: impl.dispatch_id,
    })
    assert.equal(verify.context_manual, true)
  } finally { await h.f.close() }
})

test('handing_off 之后崩溃（日志有锚点）：对账补写的派工带完整的 context_refs / independence / context_manual（DOC-025）', async () => {
  const h = await dispatchHarness()
  const impl = await answered(h, 'm-1', 'implement', '写好了。')
  const verify = await sendMode(h, 'm-v', 'verify', [CLAUDE.comboRef], { subjectDispatchId: impl.dispatch_id })
  h.executors.hold('start')
  const before = h.executors.entered.start
  h.timers.fireAll()
  for (let i = 0; i < 200 && h.executors.entered.start === before; i++) await new Promise(res => setTimeout(res, 1))
  const exe = executionIdOf(verify.dispatch_id)
  const session = h.executors.calls.start.at(-1)!.sessionId!
  h.executors.writeTurn(session, exe, 'open')
  const r = await h.restart()
  try {
    const after = r.f.store.get('dispatches', verify.dispatch_id)
    assert.ok(after?.submitted_at, '对账判为已交付')
    assert.ok((after?.context_refs ?? []).some(x => x.role === 'result' && x.id === impl.dispatch_id), 'context_refs')
    assert.equal(after?.independence?.subjectDispatchId, impl.dispatch_id, 'independence')
    assert.equal(after?.context_manual, false, 'context_manual')
    assert.ok((after?.context_sources ?? []).includes(impl.dispatch_id), 'context_sources')
  } finally { await r.f.close() }
})

test('快照阶段结束后被撤销：不写任何装配记录（队列内重读派工状态）', async () => {
  const h = await dispatchHarness()
  try {
    await answered(h, 'm-1', 'implement', '写好了。')
    const release = h.executors.hold('sessionAlive')
    const d = await sendMode(h, 'm-2', 'implement')
    h.timers.fireAll()
    for (let i = 0; i < 200 && h.executors.entered.sessionAlive === 0; i++) await new Promise(res => setTimeout(res, 1))
    await h.dispatch.cancelPendingStart(d.dispatch_id)
    release()
    await h.dispatch.idle()
    const after = reload(h, d.dispatch_id)
    assert.equal(after.state, 'cancelled')
    assert.equal(after.context_refs, undefined)
    assert.equal(h.executors.calls.continue.length, 0)
  } finally { await h.f.close() }
})

test('F004-CODE-015：升级前还在启动窗口里的 F003 派工（没有 mode）不会被按「实现」装配——升级即重启，启动对账把它结算为 start_interrupted', async () => {
  const h = await dispatchHarness()
  const d = await sendMode(h, 'm-1', 'implement')
  const legacy: Record<string, unknown> = { ...reload(h, d.dispatch_id) }
  for (const k of ['mode', 'mode_source', 'context_policy', 'subject_dispatch_id', 'paste_marks']) delete legacy[k]
  await h.f.store.put('dispatches', legacy as unknown as Dispatch)
  const r = await h.restart()
  try {
    const after = r.f.store.get('dispatches', d.dispatch_id)
    assert.deepEqual([after?.state, after?.failure_code, after?.mode, after?.context_refs], ['failed', 'start_interrupted', undefined, undefined])
    assert.equal(h.executors.calls.start.length, 0, '从未交给执行器')
  } finally { await r.f.close() }
})

test('F004-CODE-008：三轮续派同一会话——in_session 是此前各轮 rendered 的并集，第三轮只渲染新消息与指令', async () => {
  const h = await dispatchHarness()
  try {
    await answered(h, 'm-1', 'implement', '第一版。')
    await delivered(h, 'm-x', 'discuss', [CLAUDE.comboRef])
    await answered(h, 'm-2', 'implement', '第二版。')
    await delivered(h, 'm-y', 'discuss', [ZCODE.comboRef])
    const third = await delivered(h, 'm-3', 'implement')
    const rendered = (third.context_refs ?? []).filter(r => r.delivery === 'rendered').map(r => r.id)
    assert.deepEqual(rendered, [messageIdOf(h.room.room_id, 'm-y'), messageIdOf(h.room.room_id, 'm-3')], '只有上一轮之后的新消息与本次指令')
    for (const id of ['m-1', 'm-x', 'm-2']) assert.equal(third.context_refs?.find(r => r.id === messageIdOf(h.room.room_id, id))?.delivery, 'in_session', id)
  } finally { await h.f.close() }
})

test('F004-CODE-008：一条消息 @ 两个组合做验证，其一被 F002 同步拒绝——另一条照常交付，F062 专职检视成员保持 active', async () => {
  const h = await dispatchHarness()
  try {
    const impl = await answered(h, 'm-1', 'implement', '写好了。')
    const r = await h.dispatch.send({
      roomId: h.room.room_id, clientMessageId: 'm-v', body: '@两位 验证', mentions: [{ comboRef: CLAUDE.comboRef }, { comboRef: ZCODE.comboRef }], mode: 'verify', subjectDispatchId: impl.dispatch_id,
    })
    assert.ok(r.ok && r.dispatches.length === 2)
    h.executors.reject('start', 'not_ready') // 只拒绝下一次 start：两条交付里先到的那条
    await h.elapse()
    const [a, b] = r.dispatches.map(d => reload(h, d.dispatch_id))
    const failed = [a, b].filter(d => d?.state === 'failed')
    const ok = [a, b].filter(d => d?.state === 'submitted')
    assert.deepEqual([failed.length, ok.length], [1, 1])
    assert.equal(h.f.store.get('participants', failed[0]!.target_participant_id)?.state, 'active')
    assert.equal(h.f.store.get('participants', ok[0]!.target_participant_id)?.state, 'active')
  } finally { await h.f.close() }
})

// ---------------------------------------------------------------- F037：结果不明的指令再给同一成员时带提醒（FR-004 / AC-010）

async function noticeText(): Promise<string> {
  const mod = await import('../src/delivery-context.ts') as unknown as { DELIVERY_UNKNOWN_NOTICE?: string }
  assert.equal(typeof mod.DELIVERY_UNKNOWN_NOTICE, 'string', 'delivery-context.ts 应导出 DELIVERY_UNKNOWN_NOTICE')
  return mod.DELIVERY_UNKNOWN_NOTICE!
}

/** 造一次对 CODEX 默认成员的「交付结果不明」派工（来源消息 `@成员 <id>`）：等价于重启对账读不出日志后的终态。 */
async function deliveryUnknownDispatch(h: Awaited<ReturnType<typeof dispatchHarness>>, id: string): Promise<Dispatch> {
  const d = await sendMode(h, id, 'implement')
  await h.f.store.put('dispatches', { ...reload(h, d.dispatch_id), state: 'failed', failure_code: 'delivery_unknown', settled_at: h.f.now() })
  await h.elapse()
  assert.equal(executionOf(h, d.dispatch_id), undefined, '前提：没有 ExecutionRef')
  return reload(h, d.dispatch_id)
}

test('F037 AC-010：同一成员续派——结果不明那次的来源消息带提醒前缀，其它消息与本次指令不带', async () => {
  const NOTICE = await noticeText()
  const h = await dispatchHarness()
  try {
    await answered(h, 'm-1', 'implement', '安装段写好了。')
    await deliveryUnknownDispatch(h, 'm-2')
    const next = await delivered(h, 'm-3', 'implement')
    assert.equal(h.executors.calls.continue.length, 1, '续派续接第一次的会话')
    const prompt = promptOf(h, next.dispatch_id)
    assert.ok(prompt.includes(`${NOTICE}@成员 m-2`), '结果不明那次的指令带前缀')
    assert.equal(prompt.split(NOTICE).length - 1, 1, '只有这一条带前缀')
    assert.ok(prompt.includes('@成员 m-3'), '本次指令照常')
  } finally { await h.f.close() }
})

test('F037 AC-010：别的成员的结果不明派工不影响本成员——其上下文里同一消息不带前缀', async () => {
  const NOTICE = await noticeText()
  const h = await dispatchHarness()
  try {
    await answered(h, 'm-1', 'implement', '安装段写好了。')
    await deliveryUnknownDispatch(h, 'm-2')
    const other = await delivered(h, 'm-3', 'discuss', [CLAUDE.comboRef])
    const prompt = promptOf(h, other.dispatch_id)
    assert.ok(prompt.includes('@成员 m-2'), '前提：该消息进入了另一成员的上下文')
    assert.equal(prompt.includes(NOTICE), false)
  } finally { await h.f.close() }
})

test('F037 AC-010：预览的 context_manual 判定取到的同一消息正文带前缀（与渲染同一口径）', async () => {
  const NOTICE = await noticeText()
  const h = await dispatchHarness()
  try {
    await answered(h, 'm-1', 'implement', '安装段写好了。')
    await deliveryUnknownDispatch(h, 'm-2')
    // 前缀约 39 字、消息正文很短：40 字窗口只有在渲染正文 = 前缀 + 正文时才能命中。
    const pasted = [`${NOTICE}@成员 m-2`]
    const same = await h.dispatch.previewContext({ roomId: h.room.room_id, target: { comboRef: CODEX.comboRef }, mode: 'implement', pastedSegments: pasted })
    assert.ok(same.ok)
    assert.equal(same.pasteHint, true, '同一成员：预览比对的正文带前缀')
    const other = await h.dispatch.previewContext({ roomId: h.room.room_id, target: { comboRef: CLAUDE.comboRef }, mode: 'discuss', pastedSegments: pasted })
    assert.ok(other.ok)
    assert.equal(other.pasteHint, false, '别的成员：正文不带前缀')
  } finally { await h.f.close() }
})
