/**
 * F062（AC-003 / AC-004 / AC-005 / FR-004 / FR-005 / FR-006 / FR-007 / NFR-001；BUG-20261215002）：
 * - 开发轨多轮 verify（手动、推荐采纳、纯文件）按 (room, combo) 复用同一独立 reviewer 参与者与会话；
 * - 独立性保持 correlated/independent 不降级，纯文件检视第 2 轮透出 reviewerIsolated=true；
 * - 首轮撤销 / missing_source 失败后 reviewer 保持 active；
 * - 在飞 verify 返回 member_in_flight，不得静默转为 steer；
 * - 服务端禁止向 reviewer 派非 verify、禁止与常规成员混发、禁止 setRoomLead 设为检视成员；仅 @ reviewer 无 mode 走 verify；
 * - previewContext 使用检视会话而非实现会话；重启对账补建 reviewer；
 * - F016 测试轨 review 节点（track='test'）与 execute 保持每次冷启动新建 numbered 成员，零 track_violation。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { BEHAVIOR_COMBO, defaultMemberIdOf, dispatchIdOf, dispatchStartOperationIdOf, executionIdOf, messageIdOf, primitivesSnapshotOf, sendOperationIdOf } from '@qiaozhi/orkest-core-domain'

import { CoordinatorService, LifecycleService, RoomService } from '../src/logic.ts'
import type { SendIntent } from '../src/logic.ts'
import { capabilityDispatchViewOf } from '../src/capability-read.ts'
import { endUndelivered } from '../src/undelivered.ts'
import { CLAUDE, CODEX, DEFAULT_FACTS, at, dispatchHarness } from './support/dispatch-harness.ts'
import { answered, delivered, executionOf, promptOf, reload, sendMode } from './support/mode-harness.ts'

test('F062 AC-003：同组合 3 轮开发轨 verify（手动 + 推荐采纳 + 文件）复用同一隔离检视成员且独立性不降级', async () => {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  const coordinator = new CoordinatorService({ ...h.f, comboFacts: async () => DEFAULT_FACTS }, h.dispatch)
  try {
    h.executors.workspaceFiles.set('docs/spec.md', '# F062 spec')
    const impl1 = await answered(h, 'm-impl-1', 'implement', '第一版实现', [CODEX.comboRef])
    const implSession = executionOf(h, impl1.dispatch_id)!.executor_session_id
    const defaultId = defaultMemberIdOf(h.room.room_id, CODEX.comboRef)

    // 第 1 轮手动 verify（同组合 CODEX）
    const v1 = await answered(h, 'm-v1', 'verify', '第 1 轮检视意见', [CODEX.comboRef], { subjectDispatchId: impl1.dispatch_id })
    const revId = v1.target_participant_id
    const revExec1 = executionOf(h, v1.dispatch_id)!
    assert.notEqual(revId, defaultId, '检视成员必须独立于实现成员')
    assert.notEqual(revExec1.executor_session_id, implSession, '检视会话必须与实现会话隔离')
    assert.equal(revExec1.cold_start, true, '第 1 轮检视冷启动')
    assert.equal(v1.independence?.verdict, 'correlated')
    assert.equal(v1.independence?.newSession, true)

    // 第 2 轮经推荐采纳（同组合 CODEX 检视第二次实现）
    const impl2 = await answered(h, 'm-impl-2', 'implement', '第二版实现', [CODEX.comboRef])
    const rec = await h.dispatch.propose({
      roomId: h.room.room_id, origin: 'member_recommended', sourceId: 'hs-v2', parentDispatchId: impl2.dispatch_id,
      comboRef: CODEX.comboRef, mode: 'verify', instruction: '请复检第二版',
      recommendation: { source: 'member', suggestion_id: 'hs-v2', action: 'next_member', rule: 'member_handoff', reason: '复检' },
    })
    assert.ok(!('ok' in rec))
    assert.equal(rec.target_participant_id, revId, '推荐落盘即指向专职检视成员')
    const confirmed = await coordinator.confirm(rec.dispatch_id, { idempotencyKey: 'cf-v2' })
    assert.ok(!('ok' in confirmed), 'ok' in confirmed ? confirmed.message : '')
    await h.elapse()
    const revExec2 = executionOf(h, rec.dispatch_id)!
    h.executors.writeTurn(revExec2.executor_session_id, revExec2.execution_id, 'completed', '第 2 轮复检通过')
    await h.emit(revExec2.executor_session_id, { kind: 'turn_completed', ...at() })
    h.f.tick()
    const v2 = reload(h, rec.dispatch_id)
    assert.equal(v2.target_participant_id, revId, '第 2 轮复用同一检视成员')
    assert.equal(revExec2.executor_session_id, revExec1.executor_session_id, '第 2 轮续接同一检视会话')
    assert.equal(revExec2.cold_start, false)
    assert.equal(v2.independence?.verdict, 'correlated', '第 2 轮续接专职检视会话不得降级为 degraded')
    assert.equal(v2.independence?.newSession, true)

    // 第 3 轮纯文件检视（fileOnly）
    const v3 = await answered(h, 'm-v3', 'verify', '文件检视通过', [CODEX.comboRef], { subjectPaths: ['docs/spec.md'] })
    const revExec3 = executionOf(h, v3.dispatch_id)!
    assert.equal(v3.target_participant_id, revId)
    assert.equal(revExec3.executor_session_id, revExec1.executor_session_id)
    const capView3 = capabilityDispatchViewOf(h.f.store, v3)
    assert.equal(capView3.reviewerIsolated, true, '纯文件第 3 轮续接专职检视会话必须透出 reviewerIsolated=true 供 F016 验收 ✓')

    // 全程仅 1 个常规成员 + 1 个检视成员，且投影带 role
    const projected = new RoomService(h.f).listParticipants(h.room.room_id).filter(p => p.kind === 'agent')
    assert.equal(projected.length, 2)
    assert.equal(projected.find(p => p.participant_id === defaultId)?.role, 'default')
    assert.equal(projected.find(p => p.participant_id === revId)?.role, 'reviewer')
  } finally { await h.f.close() }
})

test('F062-CODE-001：续接扩大过上下文的会话不产生独立检视证据', async () => {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  try {
    h.executors.workspaceFiles.set('docs/spec.md', '# F062 spec')
    const subject = await answered(h, 'impl-1', 'implement', '第一条实现')
    const other = await answered(h, 'impl-2', 'implement', '第二条实现')
    const first = await answered(h, 'review-1', 'verify', '扩大后检视', [CODEX.comboRef], {
      subjectDispatchId: subject.dispatch_id, comboInstanceId: subject.behavior_combo_instance_id,
      override: { expanded: true, removed: [] },
    })
    assert.match(promptOf(h, first.dispatch_id), /第二条实现/u)
    assert.equal(first.independence?.verdict, 'degraded')

    h.f.tick(-1000) // 同一毫秒时按 RoomMessage.seq 恢复先后。
    const second = await answered(h, 'review-2', 'verify', '检视第二条实现', [CODEX.comboRef], {
      subjectDispatchId: other.dispatch_id, comboInstanceId: other.behavior_combo_instance_id,
    })
    const files = await answered(h, 'review-3', 'verify', '只检视文件', [CODEX.comboRef], { subjectPaths: ['docs/spec.md'] })
    const sessionId = executionOf(h, first.dispatch_id)?.executor_session_id
    assert.ok(sessionId)
    assert.equal(executionOf(h, first.dispatch_id)?.started_at, executionOf(h, second.dispatch_id)?.started_at)
    assert.equal(executionOf(h, second.dispatch_id)?.executor_session_id, sessionId)
    assert.equal(executionOf(h, files.dispatch_id)?.executor_session_id, sessionId)
    assert.equal(second.independence?.verdict, 'degraded')
    const { review_context_expanded: _prior, ...legacyFirst } = first
    await h.f.store.put('dispatches', legacyFirst)
    const { review_context_expanded: _current, ...legacySecond } = second
    assert.equal(capabilityDispatchViewOf(h.f.store, legacySecond).reviewContextExpanded, true)
    const view = capabilityDispatchViewOf(h.f.store, files)
    assert.equal(view.reviewContextExpanded, true)
    assert.equal(view.reviewerIsolated, undefined)
    const { review_context_expanded: _snapshot, ...legacyFiles } = files
    assert.equal(capabilityDispatchViewOf(h.f.store, legacyFiles).reviewContextExpanded, true)
  } finally { await h.f.close() }
})

test('F062-CODE-001：标记首次纯文件检视扩大，后续扩大不影响先前的干净检视', async () => {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  try {
    h.executors.workspaceFiles.set('docs/spec.md', '# F062 spec')
    await answered(h, 'impl', 'implement', '额外实现回答')
    const subjectPaths = ['docs/spec.md']
    const override = { expanded: true, removed: [] }
    const expandedFirst = await answered(h, 'claude-1', 'verify', '扩大后检视', [CLAUDE.comboRef], { subjectPaths, override })
    assert.match(promptOf(h, expandedFirst.dispatch_id), /额外实现回答/u)
    const expandedView = capabilityDispatchViewOf(h.f.store, expandedFirst)
    assert.equal(expandedView.coldStart, true)
    assert.equal(expandedView.reviewContextExpanded, true)
    assert.equal(expandedView.reviewerIsolated, undefined)

    await answered(h, 'codex-1', 'verify', '第一次检视', [CODEX.comboRef], { subjectPaths })
    const clean = await answered(h, 'codex-2', 'verify', '独立文件检视', [CODEX.comboRef], { subjectPaths })
    const cleanView = capabilityDispatchViewOf(h.f.store, clean)
    assert.equal(cleanView.reviewerIsolated, true)
    h.f.tick(-1000)
    const later = await answered(h, 'codex-3', 'verify', '后来扩大', [CODEX.comboRef], { subjectPaths, override })
    assert.equal(executionOf(h, clean.dispatch_id)?.executor_session_id, executionOf(h, later.dispatch_id)?.executor_session_id)
    assert.equal(executionOf(h, clean.dispatch_id)?.started_at, executionOf(h, later.dispatch_id)?.started_at)
    assert.deepEqual(capabilityDispatchViewOf(h.f.store, clean), cleanView)
    const { review_context_expanded: _snapshot, ...legacyClean } = clean
    assert.deepEqual(capabilityDispatchViewOf(h.f.store, legacyClean), cleanView)
  } finally { await h.f.close() }
})

test('F062-CODE-001：重启对账保留已交付的检视上下文标记', async () => {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  try {
    h.executors.workspaceFiles.set('docs/spec.md', '# F062 spec')
    const subjectPaths = ['docs/spec.md']
    const first = await answered(h, 'review-expanded', 'verify', '扩大后查文件', [CODEX.comboRef], {
      subjectPaths, override: { expanded: true, removed: [] },
    })
    const next = await sendMode(h, 'review-resumed', 'verify', [CODEX.comboRef], { subjectPaths })
    const entered = h.executors.calls.continue.length
    h.executors.onContinue = () => new Promise<void>(() => {}) // 崩溃前的旧进程不会收到交付回执
    h.timers.fireAll()
    for (let i = 0; i < 200 && h.executors.calls.continue.length === entered; i++) {
      await new Promise(resolve => { setTimeout(resolve, 1) })
    }
    assert.ok(h.executors.calls.continue.length > entered)
    const op = h.f.operations.get(dispatchStartOperationIdOf(next.dispatch_id))
    assert.equal(op?.phase, 'handing_off')
    assert.equal((op?.intent as { review_context_expanded?: boolean })?.review_context_expanded, true)
    const session = executionOf(h, first.dispatch_id)?.executor_session_id
    assert.ok(session)
    h.executors.writeTurn(session, executionIdOf(next.dispatch_id), 'open')
    const restarted = { ...h, ...await h.restart() }
    try {
      const recovered = reload(restarted, next.dispatch_id)
      assert.ok(recovered.submitted_at)
      assert.equal(recovered.review_context_expanded, true)
      assert.equal(capabilityDispatchViewOf(restarted.f.store, recovered).reviewContextExpanded, true)
    } finally { await restarted.f.close() }
  } finally { await h.f.close() }
})

for (const interruptedAgain of [false, true]) test(`F062-CODE-001：扩大请求交付结果不明时，原会话后续结论仍待独立检视${interruptedAgain ? '（对账期间再中断）' : ''}`, async () => {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  try {
    h.executors.workspaceFiles.set('docs/spec.md', '# F062 spec')
    const paths = { subjectPaths: ['docs/spec.md'] }
    const clean = await answered(h, 'clean', 'verify', '文件检视', [CODEX.comboRef], paths)
    const session = executionOf(h, clean.dispatch_id)!.executor_session_id
    const next = await sendMode(h, 'expanded', 'verify', [CODEX.comboRef], { ...paths, override: { expanded: true, removed: [] } })
    h.executors.onContinue = () => new Promise<void>(() => {})
    h.timers.fireAll()
    for (let i = 0; i < 200 && h.executors.calls.continue.length === 0; i++) {
      await new Promise(resolve => { setTimeout(resolve, 1) })
    }
    assert.equal(h.executors.calls.continue.at(-1)?.sessionId, session)
    if (interruptedAgain) {
      // 首次对账已写入派工终态，在结算 operation 前再次中断。
      await endUndelivered(h.f, reload(h, next.dispatch_id), { type: 'delivery_unknown' })
    } else h.executors.failLogRead(session)
    const restarted = { ...h, ...await h.restart() }
    try {
      assert.equal(reload(restarted, next.dispatch_id).failure_code, 'delivery_unknown')
      const op = restarted.f.operations.get(dispatchStartOperationIdOf(next.dispatch_id))
      assert.equal(op?.outcome, interruptedAgain ? 'failed' : 'delivery_unknown')
      h.executors.onContinue = undefined
      const resumed = await sendMode(restarted, 'resumed', 'verify', [CODEX.comboRef], paths)
      restarted.timers.fireAll()
      await restarted.dispatch.idle()
      assert.equal(executionOf(restarted, resumed.dispatch_id)?.executor_session_id, session)
      assert.equal(reload(restarted, resumed.dispatch_id).review_context_expanded, true)
    } finally { await restarted.f.close() }
  } finally { await h.f.close() }
})

for (const source of ['实现回答', '成员推荐正文']) test(`F062-CODE-001：带有额外${source}的交接摘要会把上下文带进新会话`, async () => {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  try {
    h.executors.setCapabilities('codex', { resume: true })
    h.executors.workspaceFiles.set('docs/spec.md', '# F062 spec')
    const paths = { subjectPaths: ['docs/spec.md'] }
    const clean = await answered(h, 'clean', 'verify', '文件检视', [CODEX.comboRef], paths)
    const extra = `其他${source}`
    if (source === '实现回答') await answered(h, 'impl', 'implement', extra)
    else {
      const coordinator = new CoordinatorService({ ...h.f, comboFacts: async () => DEFAULT_FACTS }, h.dispatch)
      const proposal = await h.dispatch.propose({
        roomId: h.room.room_id, origin: 'member_recommended', sourceId: 'another-implementation',
        comboRef: CODEX.comboRef, mode: 'implement', instruction: extra,
        recommendation: { source: 'member', suggestion_id: 'another-implementation', action: 'next_member', rule: 'member_handoff', reason: '继续实现' },
      })
      assert.ok(!('ok' in proposal))
      const confirmed = await coordinator.confirm(proposal.dispatch_id, { idempotencyKey: 'confirm-implementation' })
      assert.ok(!('ok' in confirmed))
      await h.elapse()
      assert.equal(reload(h, confirmed.dispatch_id).state, 'submitted')
    }
    const rotation = await h.dispatch.rotateMemberSession({ roomId: h.room.room_id, participantId: clean.target_participant_id, idempotencyKey: 'rotation' })
    assert.ok(rotation.ok)
    await h.elapse()
    const summary = executionOf(h, rotation.dispatch.dispatch_id)!
    assert.ok(promptOf(h, rotation.dispatch.dispatch_id).includes(extra))
    h.executors.writeTurn(summary.executor_session_id, summary.execution_id, 'completed', `摘要里带了${extra}`)
    await h.emit(summary.executor_session_id, { kind: 'turn_completed', ...at() })
    h.f.tick()

    const next = await answered(h, 'rotated', 'verify', '换会话后检视', [CODEX.comboRef], paths)
    assert.equal(next.session_summary_of, rotation.dispatch.dispatch_id)
    assert.equal(executionOf(h, next.dispatch_id)?.cold_start, true)
    assert.ok(promptOf(h, next.dispatch_id).includes(extra))
    const view = capabilityDispatchViewOf(h.f.store, next)
    assert.equal(view.reviewContextExpanded, true)
    assert.equal(view.reviewerIsolated, undefined)
  } finally { await h.f.close() }
})

for (const source of ['扩大', '隔离', '历史续接扩大']) test(`F062-CODE-001：摘要引入同一检视者旧会话的检视回答（${source}）`, async () => {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  try {
    h.executors.setCapabilities('codex', { resume: true, stop: true })
    h.executors.workspaceFiles.set('docs/spec.md', '# F062 spec')
    const paths = { subjectPaths: ['docs/spec.md'] }
    const impl = await answered(h, 'impl', 'implement', '实现回答')
    const override = { expanded: true, removed: [] }
    if (source === '历史续接扩大') {
      // 停止的扩大派工不会被摘要直接引用，旧回答的扩大事实只能从会话历史恢复。
      const prior = await delivered(h, 'prior', 'verify', [CODEX.comboRef], { ...paths, override })
      const priorExecution = executionOf(h, prior.dispatch_id)!
      await h.dispatch.stop(prior.dispatch_id)
      h.executors.writeTurn(priorExecution.executor_session_id, priorExecution.execution_id, 'stopped')
      await h.emit(priorExecution.executor_session_id, { kind: 'status', state: 'stopped', ...at() })
      h.f.tick()
    }
    const old = await answered(h, 'old', 'verify', '旧会话的检视回答', [CODEX.comboRef], {
      ...paths, ...(source === '扩大' ? { override } : {}),
    })
    if (source === '历史续接扩大') {
      assert.equal(old.review_context_expanded, true)
      const { review_context_expanded: _snapshot, ...legacy } = old
      await h.f.store.put('dispatches', legacy)
    }
    const oldSession = executionOf(h, old.dispatch_id)!.executor_session_id
    h.executors.setAlive(oldSession, false)
    h.executors.failTakeover(oldSession)
    const clean = await answered(h, 'clean', 'verify', '新会话的独立检视', [CODEX.comboRef], { subjectDispatchId: impl.dispatch_id })
    assert.notEqual(executionOf(h, clean.dispatch_id)?.executor_session_id, oldSession)
    assert.equal(clean.review_context_expanded, false)
    assert.equal(clean.independence?.verdict, 'correlated')
    const rotation = await h.dispatch.rotateMemberSession({ roomId: h.room.room_id, participantId: clean.target_participant_id, idempotencyKey: 'rotation' })
    assert.ok(rotation.ok)
    await h.elapse()
    const summary = reload(h, rotation.dispatch.dispatch_id)
    assert.ok(summary.context_refs?.some(r => r.id === impl.dispatch_id && r.kind === 'answer' && r.delivery === 'in_session'))
    assert.ok(summary.context_refs?.some(r => r.id === old.dispatch_id && r.kind === 'answer' && r.delivery === 'rendered'))
    const exec = executionOf(h, summary.dispatch_id)!
    h.executors.writeTurn(exec.executor_session_id, exec.execution_id, 'completed', '摘要引用旧会话的检视回答')
    await h.emit(exec.executor_session_id, { kind: 'turn_completed', ...at() })
    h.f.tick()
    const next = await answered(h, 'rotated', 'verify', '换会话后检视', [CODEX.comboRef], paths)
    assert.equal(next.session_summary_of, summary.dispatch_id)
    const expanded = source !== '隔离'
    assert.equal(capabilityDispatchViewOf(h.f.store, next).reviewContextExpanded, expanded ? true : undefined)
    assert.equal(capabilityDispatchViewOf(h.f.store, next).reviewerIsolated, expanded ? undefined : true)
  } finally { await h.f.close() }
})

test('F062 AC-003：首轮 verify 撤销或 missing_source 失败后 reviewer 仍保持 active，后续可正常检视', async () => {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  try {
    // 1. 缺检视对象失败（missing_source）
    const d1 = await delivered(h, 'm-miss', 'verify', [CODEX.comboRef])
    assert.equal(d1.state, 'failed')
    assert.equal(d1.failure_code, 'missing_source')
    assert.equal(h.f.store.get('participants', d1.target_participant_id)?.state, 'active', '首轮装配失败不得将 reviewer 置 left')

    // 2. 启动窗口内撤销
    const impl = await answered(h, 'm-impl', 'implement', '已实现')
    const d2 = await sendMode(h, 'm-cancel', 'verify', [CODEX.comboRef], { subjectDispatchId: impl.dispatch_id })
    await h.dispatch.cancelPendingStart(d2.dispatch_id)
    assert.equal(h.f.store.get('participants', d2.target_participant_id)?.state, 'active', '首轮撤销不得将 reviewer 置 left')

    // 3. 再次发起可正常交付
    const d3 = await answered(h, 'm-ok', 'verify', '正常通过', [CODEX.comboRef], { subjectDispatchId: impl.dispatch_id })
    assert.equal(d3.target_participant_id, d1.target_participant_id)
    assert.equal(d3.state, 'settled')
  } finally { await h.f.close() }
})

test('F062 AC-003 / AC-005：在飞 verify 拒转 steer；禁向 reviewer 派非 verify / 混发 / 设主理人；仅 @ reviewer 无 mode 走 verify', async () => {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  const coordinator = new CoordinatorService({ ...h.f, comboFacts: async () => DEFAULT_FACTS }, h.dispatch)
  const lifecycle = new LifecycleService({ store: h.f.store, operations: h.f.operations, now: h.f.now, dispatch: h.dispatch, coordinator, executors: h.executors })
  try {
    const impl = await answered(h, 'm-impl', 'implement', '实现 1')
    const defaultId = defaultMemberIdOf(h.room.room_id, CODEX.comboRef)

    // 先起一轮在飞 verify（Codex 支持 steer_followup=true）
    const v1 = await delivered(h, 'm-v1', 'verify', [CODEX.comboRef], { subjectDispatchId: impl.dispatch_id })
    const revId = v1.target_participant_id
    assert.equal(v1.state, 'submitted')

    // 在飞时再次发 verify → 必须 member_in_flight，不得静默转为 steer
    const dup = await h.dispatch.send({ roomId: h.room.room_id, clientMessageId: 'm-v-dup', body: '新一轮检视', mentions: [{ comboRef: CODEX.comboRef }], mode: 'verify', subjectDispatchId: impl.dispatch_id })
    assert.equal(dup.ok, false)
    if (!dup.ok) assert.equal(dup.code, 'member_in_flight')

    // 结束第 1 轮 verify
    const exec1 = executionOf(h, v1.dispatch_id)!
    h.executors.writeTurn(exec1.executor_session_id, exec1.execution_id, 'completed', '第 1 轮完成')
    await h.emit(exec1.executor_session_id, { kind: 'turn_completed', ...at() })
    h.f.tick()

    // 禁止向 reviewer 派 implement / discuss
    const badImpl = await h.dispatch.send({ roomId: h.room.room_id, clientMessageId: 'm-bad-impl', body: '写代码', mentions: [{ participantId: revId }], mode: 'implement' })
    assert.equal(badImpl.ok, false)
    if (!badImpl.ok) assert.equal(badImpl.code, 'invalid_input')
    const badDiscuss = await h.dispatch.send({ roomId: h.room.room_id, clientMessageId: 'm-bad-disc', body: '聊两句', mentions: [{ participantId: revId }], mode: 'discuss' })
    assert.equal(badDiscuss.ok, false)
    if (!badDiscuss.ok) assert.equal(badDiscuss.code, 'invalid_input')

    // 禁止常规成员与检视成员混发
    const mixed = await h.dispatch.send({ roomId: h.room.room_id, clientMessageId: 'm-mix', body: '一起看看', mentions: [{ participantId: defaultId }, { participantId: revId }] })
    assert.equal(mixed.ok, false)
    if (!mixed.ok) assert.equal(mixed.code, 'invalid_input')

    // 禁止 setRoomLead 指向检视成员
    const badLead = await lifecycle.setRoomLead({ roomId: h.room.room_id, participantId: revId })
    assert.ok('code' in badLead && badLead.code === 'invalid_input')

    // 仅 @ reviewer 且不传 mode → 目标级按 verify 路由
    const onlyRev = await h.dispatch.send({ roomId: h.room.room_id, clientMessageId: 'm-only-rev', body: '再看一遍实现', mentions: [{ participantId: revId }], subjectDispatchId: impl.dispatch_id })
    assert.ok(onlyRev.ok, onlyRev.ok ? '' : onlyRev.message)
    assert.deepEqual([onlyRev.dispatches[0]!.mode, onlyRev.dispatches[0]!.target_participant_id], ['verify', revId])
  } finally { await h.f.close() }
})

test('F062 AC-003：previewContext 针对 verify 按检视会话估算（不串实现会话）；重启对账能补建 reviewer 成员', async () => {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  try {
    const impl = await answered(h, 'm-impl', 'implement', '实现正文')
    // 尚无检视会话时预览 verify：目标任务目标应为 rendered（不应因实现者已渲染而被标成 in_session）
    const p1 = await h.dispatch.previewContext({ roomId: h.room.room_id, target: { comboRef: CODEX.comboRef }, mode: 'verify', subjectDispatchId: impl.dispatch_id })
    assert.ok(!('code' in p1) && p1.ok)
    const goal1 = p1.groups.find(g => g.role === 'goal')?.items[0]
    assert.equal(goal1?.delivery, 'rendered', '第 1 轮 verify 预览不得把实现者会话当成检视会话')

    // 完成第 1 轮 verify 后，第 2 轮预览才把已渲染的任务目标标为 in_session
    const v1 = await answered(h, 'm-v1', 'verify', '检视完成', [CODEX.comboRef], { subjectDispatchId: impl.dispatch_id })
    const revId = v1.target_participant_id
    const p2 = await h.dispatch.previewContext({ roomId: h.room.room_id, target: { comboRef: CODEX.comboRef }, mode: 'verify', subjectDispatchId: impl.dispatch_id })
    assert.ok(!('code' in p2) && p2.ok)
    const goal2 = p2.groups.find(g => g.role === 'goal')?.items[0]
    assert.equal(goal2?.delivery, 'in_session', '第 2 轮 verify 预览应识别检视者自己的历史会话')

    // 重启对账：S1 之后崩溃且 intent 标记 member: 'reviewer' → 补建 reviewer 成员
    const claudeRev = dispatchIdOf(h.room.room_id, 'm-crash', 'placeholder')
    assert.ok(claudeRev)
    const intentMember = (await import('@qiaozhi/orkest-core-domain')).defaultMemberIdOf(h.room.room_id, CLAUDE.comboRef)
    assert.notEqual(revId, intentMember)
    const sendOpId = sendOperationIdOf(h.room.room_id, 'm-crash-rev')
    const msgId = messageIdOf(h.room.room_id, 'm-crash-rev')
    // 预设一个带 member='reviewer' 的 pending send operation，由 restart 触发 recoverSend
    const revParticipant = v1.target_participant_id
    const dspId = dispatchIdOf(h.room.room_id, 'm-crash-rev', revParticipant)
    await h.f.operations.begin({
      operation_id: sendOpId, kind: 'send', room_id: h.room.room_id, message_id: msgId,
      intent: {
        fingerprint: 'fp-rev', body: '崩前检视',
        dispatchFields: { mode: 'verify', mode_source: 'user', behavior_profile_id: 'builtin:verify', primitives_snapshot: primitivesSnapshotOf('verify') },
        targets: [{ participantId: revParticipant, action: 'dispatch', dispatchId: dspId, comboRef: CLAUDE.comboRef, member: 'reviewer' as never, comboSnapshot: { executor_id: 'claude-code', model: 'claude-sonnet-4-5', combo_ref: CLAUDE.comboRef, combo_label: CLAUDE.comboLabel } }],
      } satisfies SendIntent,
    }, h.f.now())
    const restarted = await h.restart()
    try {
      const claudeReviewers = new RoomService(restarted.f).listParticipants(h.room.room_id).filter(p => p.combo_ref === CLAUDE.comboRef && p.role === 'reviewer')
      assert.equal(claudeReviewers.length, 1, '重启对账必须按 member=reviewer 补建专职检视成员')
    } finally { await restarted.f.close() }
  } finally { await h.f.close() }
})

test('F062 AC-004：同 Room 已有开发轨 reviewer 时，F016 测试轨 review 节点仍冷启动独立 numbered 成员，零 track_violation', async () => {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  try {
    // 1. 先跑一轮开发轨 implement + verify（CODEX）→ 建出开发轨 reviewer(CODEX)
    const impl = await answered(h, 'm-dev-impl', 'implement', '开发实现', [CODEX.comboRef])
    const devReview = await answered(h, 'm-dev-rev', 'verify', '开发检视', [CODEX.comboRef], { subjectDispatchId: impl.dispatch_id })
    const devRevId = devReview.target_participant_id
    const devRevSession = executionOf(h, devReview.dispatch_id)!.executor_session_id

    // 2. 在同一 Room 内构造一个处于 impl 已结算、等待 review 的 F016 测试轨实例（builtin:verify@1）
    const testInstId = 'bci:dsp_test_design'
    const testImpl = await answered(h, 'm-test-impl', 'implement', '测试代码已写好', [CLAUDE.comboRef])
    const testImplStored = reload(h, testImpl.dispatch_id)
    await h.f.store.put('dispatches', {
      ...testImplStored,
      behavior_combo_instance_id: testInstId,
      behavior_node_id: 'impl',
      behavior_combo_def_version: BEHAVIOR_COMBO.verify.version,
      track: 'test',
    })

    // 3. 向同一组合 CODEX 发起归入测试轨 review 节点的 verify 派工 → 必须独立 numbered + 冷启动，不与开发轨 reviewer 撞车、不报 track_violation
    const testReview = await answered(h, 'm-test-rev', 'verify', '测试检视通过', [CODEX.comboRef], {
      subjectDispatchId: testImpl.dispatch_id,
      comboInstanceId: testInstId,
    })
    const testRevExec = executionOf(h, testReview.dispatch_id)!
    assert.equal(testReview.state, 'settled', `测试轨 review 不得失败（实际：${testReview.failure_code ?? ''}）`)
    assert.equal(testReview.track, 'test')
    assert.notEqual(testReview.target_participant_id, devRevId, '测试轨 review 不得共用开发轨 reviewer 成员')
    assert.notEqual(testRevExec.executor_session_id, devRevSession, '测试轨 review 不得复用开发轨 reviewer 会话')
    assert.equal(testRevExec.cold_start, true)
  } finally { await h.f.close() }
})
