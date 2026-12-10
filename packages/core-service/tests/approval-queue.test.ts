/**
 * F018 T022 / T027 — 队列内自动应答（spec FR-001 / FR-002 / NFR-002；design §5.1 / §5.2 / §5.3 / §5.6 / §5.8；AC-001 / AC-009 / AC-012 / AC-014）。
 *
 * 用真实的 `SerialQueue`（DispatchService 自带的那一个）：事件绑定在队列任务里处理审批请求，命中自动应答即在**同一个任务里**
 * 调队列内原语回送——若改成在事件任务里 `await` 队列外入口，会形成等待环，之后所有派工 / 应答都卡死而不报错。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { PRESET_READ_ONLY_REF } from '@qiaozhi/orkest-core-domain'

import { ApprovalPolicyService } from '../src/logic.ts'
import { at, dispatchHarness } from './support/dispatch-harness.ts'
import { approvalOp, bash, observed, requestApproval, setTier, within } from './support/approval-harness.ts'

test('自动档：未命中红线的请求在事件任务内直接回送允许，不出卡；之后队列上的任务照常完成（无等待环）', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { approvals: true, approvals_active: true, steer_followup: true })
    await setTier(h, 'auto')
    const { executionId, sessionId } = await h.dispatched()
    await within(requestApproval(h, sessionId, '1', bash('npm install left-pad', 'call-1')), 2000, '自动应答')
    assert.deepEqual(h.executors.calls.approve, [{ requestId: '1', sessionId, decision: 'allow', scope: 'once' }])
    const intent = approvalOp(h, executionId, '1')!.intent as Record<string, unknown>
    assert.deepEqual([intent.basis, intent.call_id], [{ kind: 'tier_auto', ref: 'auto' }, 'call-1'])
    assert.deepEqual(intent.subject, bash('npm install left-pad', 'call-1'))
    assert.notEqual(observed(h, executionId), 'waiting_approval', '自动放行不进入等待审批')
    // 队列后续任务：后续事件、一次引导与一次空任务都能完成
    await within(h.emit(sessionId, { kind: 'text', delta: '装好了', ...at(2) }), 2000, '队列后续的事件')
    assert.equal(observed(h, executionId), 'running')
    const steer = await within(h.send('m-2', '@codex 顺便跑一下 lint'), 2000, '队列后续的发送')
    assert.ok(steer.ok, steer.ok ? '' : `${steer.code}: ${steer.message}`)
    await within(h.dispatch.idle(), 2000, '队列排空')
  } finally { await h.f.close() }
})

test('标准档：预置只读包逐段命中即自动放行，依据记 rule + 预置包引用；未命中出卡', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { approvals: true, approvals_active: true })
    const { executionId, sessionId } = await h.dispatched()
    await requestApproval(h, sessionId, '1', bash('ls -la && git status', 'call-1'))
    assert.deepEqual((approvalOp(h, executionId, '1')!.intent as { basis?: unknown }).basis, { kind: 'rule', rule_ids: [PRESET_READ_ONLY_REF] })
    await requestApproval(h, sessionId, '2', bash('npm publish', 'call-2'))
    assert.equal(approvalOp(h, executionId, '2'), undefined, '未命中：等人')
    assert.equal(observed(h, executionId), 'waiting_approval')
    assert.equal(h.executors.calls.approve.length, 1)
  } finally { await h.f.close() }
})

test('红线在自动档也弹卡；摘要缺失弹卡；严格档弹卡——都不回送', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { approvals: true, approvals_active: true })
    await setTier(h, 'auto')
    const { executionId, sessionId } = await h.dispatched()
    await requestApproval(h, sessionId, '1', bash('git push --force origin main', 'call-1'))
    await requestApproval(h, sessionId, '2')
    await setTier(h, 'strict')
    await requestApproval(h, sessionId, '3', bash('ls', 'call-3'))
    assert.deepEqual(h.executors.calls.approve, [])
    assert.equal(observed(h, executionId), 'waiting_approval')
    // 三张都在待答账本里：人工可答
    for (const requestId of ['1', '2', '3']) assert.ok((await h.dispatch.answerApproval({ executionId, requestId, decision: 'deny' })).ok)
  } finally { await h.f.close() }
})

test('F018-CODE-001：经策略服务保存的面板写法 Bash(git reset --hard *) 在自动档真正拦截，未命中的照常自动放行', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { approvals: true, approvals_active: true })
    await setTier(h, 'auto')
    const policy = new ApprovalPolicyService({ ...h.f, scopeRootFor: async workspace => workspace, fallbackWorkspace: '/repo' })
    const saved = await policy.setTaskRedLines(h.task.task_id, [{ pattern: 'Bash(git reset --hard *)', label: 'Bash(git reset --hard *)' }])
    assert.ok(!('ok' in saved), 'ok' in saved ? saved.message : '')
    const { executionId, sessionId } = await h.dispatched()
    await requestApproval(h, sessionId, '1', bash('git reset --hard HEAD~1', 'call-1'))
    assert.deepEqual(h.executors.calls.approve, [], '命中用户红线：不回送，等人')
    assert.equal(observed(h, executionId), 'waiting_approval')
    await within(requestApproval(h, sessionId, '2', bash('git status', 'call-2')), 2000, '自动应答')
    assert.deepEqual(h.executors.calls.approve, [{ requestId: '2', sessionId, decision: 'allow', scope: 'once' }])
  } finally { await h.f.close() }
})

test('改档立即生效：标准档出卡后改自动档，下一次请求即自动放行（已出的卡不重判）', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { approvals: true, approvals_active: true })
    const { executionId, sessionId } = await h.dispatched()
    await requestApproval(h, sessionId, '1', bash('npm publish', 'call-1'))
    await setTier(h, 'auto')
    await requestApproval(h, sessionId, '2', bash('npm publish', 'call-2'))
    assert.deepEqual(h.executors.calls.approve.map(a => a.requestId), ['2'])
    assert.equal(observed(h, executionId), 'waiting_approval', '第一张仍等人')
  } finally { await h.f.close() }
})

test('自动与人工相反决定竞争：同一请求只回送一次，operation 的结论与回送一致', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { approvals: true, approvals_active: true })
    await setTier(h, 'auto')
    const { executionId, sessionId } = await h.dispatched()
    h.executors.emit(sessionId, { kind: 'approval_request', requestId: '1', approvalKind: 'command_execution', detail: {}, subject: bash('npm test', 'c1'), ...at(1) })
    const manual = h.dispatch.answerApproval({ executionId, requestId: '1', decision: 'deny' })
    await within(Promise.all([manual, h.dispatch.idle()]), 2000, '竞争')
    await new Promise(r => setTimeout(r, 10))
    await h.dispatch.idle()
    // 人工若在请求登记之前到达会被拒（approval_not_pending），之后再点拿到的是第一次（自动）的结论
    const again = await h.dispatch.answerApproval({ executionId, requestId: '1', decision: 'deny' })
    assert.equal(h.executors.calls.approve.length, 1)
    const op = approvalOp(h, executionId, '1')!
    assert.equal(op.outcome, h.executors.calls.approve[0]!.decision)
    assert.deepEqual('decision' in again ? [again.decision, again.repeated] : again.code, [op.outcome, true])
  } finally { await h.f.close() }
})

test('宿主工具（带 mcp__orkest__ / orkest_ 前缀）的审批请求：记协议错误、不判定、不应答', async () => {
  for (const tool of ['mcp__orkest__handoff', 'orkest_handoff']) {
    const h = await dispatchHarness()
    try {
      h.executors.setCapabilities('codex', { approvals: true, approvals_active: true })
      await setTier(h, 'auto')
      const { dispatchId, executionId, sessionId } = await h.dispatched()
      await requestApproval(h, sessionId, '1', { tool, call_id: 'c1', cwd_source: 'unknown' })
      assert.deepEqual(h.executors.calls.approve, [], tool)
      assert.equal(approvalOp(h, executionId, '1'), undefined)
      assert.equal(observed(h, executionId), 'failed')
      assert.equal(h.f.store.get('dispatches', dispatchId)?.failure_code, 'protocol')
      const manual = await h.dispatch.answerApproval({ executionId, requestId: '1', decision: 'allow' })
      assert.equal('code' in manual ? manual.code : 'answered', 'approval_not_pending', '人工也答不了')
    } finally { await h.f.close() }
  }
})

test('§5.6 崩溃点：begin 之后、回送返回之前崩溃 → 重启记 expired；重启后旧请求不在账本、不重发', async () => {
  const h = await dispatchHarness()
  h.executors.setCapabilities('codex', { approvals: true, approvals_active: true })
  await setTier(h, 'auto')
  const { executionId, sessionId } = await h.dispatched()
  h.executors.hold('approve')
  h.executors.emit(sessionId, { kind: 'approval_request', requestId: '1', approvalKind: 'command_execution', detail: {}, subject: bash('npm test', 'c1'), ...at(1) })
  for (let i = 0; i < 200 && h.executors.entered.approve === 0; i++) await new Promise(r => setTimeout(r, 1))
  const opId = approvalOp(h, executionId, '1')?.operation_id
  assert.equal(approvalOp(h, executionId, '1')?.state, 'pending', 'begin 已写')
  const r = await h.restart()
  try {
    const op = r.f.operations.get(opId!)
    assert.deepEqual([op?.state, op?.outcome], ['failed', 'expired'])
    const again = await r.dispatch.answerApproval({ executionId, requestId: '1', decision: 'allow' })
    assert.equal('code' in again ? again.code : 'repeated', 'approval_rejected', '查到失败的 operation：返回那次失败，不重发')
    assert.equal(h.executors.calls.approve.length, 1)
  } finally { await r.f.close() }
})

test('T027 计时：单执行连续 50 次自动应答，p95（收到审批事件 → approve 返回）≤ 500ms', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { approvals: true, approvals_active: true })
    await setTier(h, 'auto')
    const { sessionId } = await h.dispatched()
    const latencies: number[] = []
    for (let i = 1; i <= 50; i++) {
      const before = h.executors.approveReturnedAt.length
      const sent = performance.now()
      h.executors.emit(sessionId, { kind: 'approval_request', requestId: String(i), approvalKind: 'command_execution', detail: {}, subject: bash(`npm run step-${i}`, `c${i}`), ...at(i) })
      // 按墙钟有上限地等（原按 5000 次 setImmediate 计：机器负载高时轮次不够、判成没应答——F035 全量 verify 中偶发一次）。
      while (h.executors.approveReturnedAt.length === before && performance.now() - sent < 2000) await new Promise(r => setImmediate(r))
      assert.equal(h.executors.approveReturnedAt.length, before + 1, `第 ${i} 次自动应答`)
      latencies.push(h.executors.approveReturnedAt[before]! - sent)
    }
    const sorted = [...latencies].sort((a, b) => a - b)
    const p95 = sorted[Math.ceil(sorted.length * 0.95) - 1]!
    assert.ok(p95 <= 500, `p95 = ${p95.toFixed(1)}ms`)
  } finally { await h.f.close() }
})

test('BUG-20261007002：approvalSettlement 给出结算事实——自动档 / 规则（解析成规则文本）为自动应答，人工应答不是；没应答记录 → approval_not_settled', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { approvals: true, approvals_active: true })
    const { executionId, sessionId } = await h.dispatched()
    await requestApproval(h, sessionId, '1', bash('ls -la && git status', 'call-1'))
    assert.deepEqual(h.dispatch.approvalSettlement({ executionId, requestId: '1' }), { ok: true, decision: 'allow', basis: { kind: 'rule', rule_ids: [PRESET_READ_ONLY_REF] }, auto: true, rules: ['预置只读命令'], subject: bash('ls -la && git status', 'call-1') })
    await requestApproval(h, sessionId, '2', bash('npm publish', 'call-2'))
    const pending = h.dispatch.approvalSettlement({ executionId, requestId: '2' })
    assert.equal('ok' in pending && !pending.ok ? pending.code : 'ok', 'approval_not_settled', '还在等人')
    assert.ok((await h.dispatch.answerApproval({ executionId, requestId: '2', decision: 'deny' })).ok)
    const manual = h.dispatch.approvalSettlement({ executionId, requestId: '2' })
    assert.deepEqual(manual.ok ? [manual.decision, manual.auto, manual.basis.kind] : manual.code, ['deny', false, 'manual'])
    await setTier(h, 'auto')
    await requestApproval(h, sessionId, '3', bash('npm publish', 'call-3'))
    const auto = h.dispatch.approvalSettlement({ executionId, requestId: '3' })
    assert.deepEqual(auto.ok ? [auto.decision, auto.auto, auto.basis.kind] : auto.code, ['allow', true, 'tier_auto'])
  } finally { await h.f.close() }
})
