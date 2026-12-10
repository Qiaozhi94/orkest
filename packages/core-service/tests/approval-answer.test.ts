/**
 * F018 T021 — 审批应答原语与四种动作（spec FR-003 / FR-005 / NFR-002；design §4 Core Service API、§5.6 写序与幂等；AC-003 / AC-012）。
 *
 * - 目标执行由调用方显式给出（不再按派工推断最新执行）。
 * - 写序：查重 → 校验待答 → 副作用（记住 / 授权 / 升档）→ begin → approve → 结算。
 * - 请求已被应答：返回 `repeated`，**不执行本次的任何动作**；规则按确定性 id 写，重复「记住」不重复建；升档幂等。
 * - 副作用表达的是对以后的选择：本次回送失败，规则 / 升档照样生效。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { approvalRuleIdOf, dispatchGrantRuleOf } from '@qiaozhi/orkest-core-domain'

import { at, dispatchHarness } from './support/dispatch-harness.ts'
import { approvalOp, bash, requestApproval, setTier } from './support/approval-harness.ts'

/** F043：无项目任务的工作目录是它的草稿目录（夹具根 `/scratch`），规则范围随之。 */
const ws = (h: Awaited<ReturnType<typeof dispatchHarness>>): string => `/scratch/task-${h.task.task_id}`
const npmTestRuleOf = (h: Awaited<ReturnType<typeof dispatchHarness>>): string => approvalRuleIdOf({ scope_root: ws(h), tool: 'Bash', pattern: 'npm test *', lifetime: 'permanent' })

async function waiting(h: Awaited<ReturnType<typeof dispatchHarness>>, command = 'npm test') {
  h.executors.setCapabilities('codex', { approvals: true, approvals_active: true })
  const d = await h.dispatched()
  await requestApproval(h, d.sessionId, '1', bash(command, 'call-1'))
  return d
}

test('允许一次：intent 记 call_id、subject、basis = manual 与 action = once；回送带 sessionId 与 scope once', async () => {
  const h = await dispatchHarness()
  try {
    const { dispatchId, executionId, sessionId } = await waiting(h)
    const r = await h.dispatch.answerApproval({ executionId, requestId: '1', decision: 'allow', action: { kind: 'once' } })
    assert.deepEqual('decision' in r ? [r.decision, r.repeated] : r.code, ['allow', false])
    assert.deepEqual(h.executors.calls.approve, [{ requestId: '1', sessionId, decision: 'allow', scope: 'once' }])
    const op = approvalOp(h, executionId, '1')!
    assert.deepEqual([op.state, op.outcome, op.dispatch_id], ['settled', 'allow', dispatchId])
    const intent = op.intent as Record<string, unknown>
    assert.equal(intent.call_id, 'call-1')
    assert.deepEqual(intent.subject, bash('npm test', 'call-1'))
    assert.deepEqual(intent.basis, { kind: 'manual', ask_reason: 'no_rule' })
    assert.deepEqual([intent.request_id, intent.decision, intent.session_id], ['1', 'allow', sessionId])
  } finally { await h.f.close() }
})

test('记住此规则：按确定性 id 写进 approval_rules（本项目、永久），intent.action 带 rule_ids；同类请求之后自动放行', async () => {
  const h = await dispatchHarness()
  try {
    const { executionId, sessionId } = await waiting(h, 'npm test -- --watch=false')
    const r = await h.dispatch.answerApproval({ executionId, requestId: '1', decision: 'allow', action: { kind: 'remember', rules: [{ tool: 'Bash', pattern: 'npm test *' }] } })
    assert.ok(r.ok)
    const rule = h.f.store.get('approval_rules', npmTestRuleOf(h))
    assert.deepEqual([rule?.scope_root, rule?.tool, rule?.pattern, rule?.lifetime, rule?.source_operation_id !== undefined], [ws(h), 'Bash', 'npm test *', 'permanent', true])
    const intent = approvalOp(h, executionId, '1')!.intent as { action?: unknown }
    assert.deepEqual(intent.action, { remember: [{ tool: 'Bash', pattern: 'npm test *' }], rule_ids: [npmTestRuleOf(h)] })
    // 之后同类调用：标准档按规则自动放行
    await h.emit(sessionId, { kind: 'status', state: 'running', ...at(5) })
    await requestApproval(h, sessionId, '2', bash('npm test -- unit', 'call-2'))
    assert.deepEqual(h.executors.calls.approve.map(a => [a.requestId, a.decision]), [['1', 'allow'], ['2', 'allow']])
    assert.deepEqual((approvalOp(h, executionId, '2')!.intent as { basis?: unknown }).basis, { kind: 'rule', rule_ids: [npmTestRuleOf(h)] })
  } finally { await h.f.close() }
})

test('重复「记住」同一条：同一 id，不重复建（记录只有一条）', async () => {
  const h = await dispatchHarness()
  try {
    const { executionId, sessionId } = await waiting(h, 'npm run lint')
    const remember = { kind: 'remember' as const, rules: [{ tool: 'Bash', pattern: 'npm run lint *' }] }
    await h.dispatch.answerApproval({ executionId, requestId: '1', decision: 'allow', action: remember })
    await requestApproval(h, sessionId, '2', bash('npm run lint', 'call-2'))
    // 规则已命中会自动放行；这里改用严格档造一张必弹的卡，再「记住」同一条
    await setTier(h, 'strict')
    await requestApproval(h, sessionId, '3', bash('npm run lint', 'call-3'))
    await h.dispatch.answerApproval({ executionId, requestId: '3', decision: 'allow', action: remember })
    assert.equal(h.f.store.list('approval_rules').length, 1)
  } finally { await h.f.close() }
})

test('编辑类规则寿命只到本次派工（lifetime = dispatch，带 dispatch_id）', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { approvals: true, approvals_active: true })
    const { dispatchId, executionId, sessionId } = await h.dispatched()
    await requestApproval(h, sessionId, '1', { tool: 'fileChange', call_id: 'c', paths: [`${ws(h)}/src/a.ts`], cwd: ws(h), cwd_source: 'reported' })
    await h.dispatch.answerApproval({ executionId, requestId: '1', decision: 'allow', action: { kind: 'remember', rules: [{ tool: 'fileChange', pattern: '/repo/src/**' }] } })
    const rules = h.f.store.list('approval_rules')
    assert.deepEqual(rules.map(r => [r.tool, r.lifetime, r.dispatch_id]), [['Edit', 'dispatch', dispatchId]])
  } finally { await h.f.close() }
})

test('总是允许（本次派工）：写派工授权规则；本派工之后的请求按 dispatch_grant 自动放行', async () => {
  const h = await dispatchHarness()
  try {
    const { dispatchId, executionId, sessionId } = await waiting(h)
    await h.dispatch.answerApproval({ executionId, requestId: '1', decision: 'allow', action: { kind: 'grant_dispatch' } })
    const grant = dispatchGrantRuleOf(ws(h), dispatchId)
    assert.ok(h.f.store.get('approval_rules', grant.rule_id), '授权规则已写')
    await requestApproval(h, sessionId, '2', bash('curl https://example.com', 'call-2'))
    assert.equal(h.executors.calls.approve.length, 2)
    assert.deepEqual((approvalOp(h, executionId, '2')!.intent as { basis?: unknown }).basis, { kind: 'dispatch_grant', ref: grant.rule_id })
  } finally { await h.f.close() }
})

test('允许并切到自动档：任务改 auto（幂等），之后的请求按 tier_auto 自动放行', async () => {
  const h = await dispatchHarness()
  try {
    const { executionId, sessionId } = await waiting(h)
    const r = await h.dispatch.answerApproval({ executionId, requestId: '1', decision: 'allow', action: { kind: 'upgrade_task_to_auto' } })
    assert.ok(r.ok)
    assert.equal(h.f.store.get('tasks', h.task.task_id)?.approval_tier, 'auto')
    assert.deepEqual((approvalOp(h, executionId, '1')!.intent as { action?: unknown }).action, { upgrade_task_to_auto: true })
    await requestApproval(h, sessionId, '2', bash('make deploy', 'call-2'))
    assert.deepEqual((approvalOp(h, executionId, '2')!.intent as { basis?: unknown }).basis, { kind: 'tier_auto', ref: 'auto' })
  } finally { await h.f.close() }
})

test('请求已被应答：返回 repeated 且不执行本次的任何动作（不写规则、不升档）', async () => {
  const h = await dispatchHarness()
  try {
    const { executionId } = await waiting(h)
    const tierBefore = h.f.store.get('tasks', h.task.task_id)?.approval_tier
    await h.dispatch.answerApproval({ executionId, requestId: '1', decision: 'deny' })
    const again = await h.dispatch.answerApproval({ executionId, requestId: '1', decision: 'allow', action: { kind: 'remember', rules: [{ tool: 'Bash', pattern: 'npm test *' }] } })
    assert.deepEqual('decision' in again ? [again.decision, again.repeated] : again.code, ['deny', true])
    const up = await h.dispatch.answerApproval({ executionId, requestId: '1', decision: 'allow', action: { kind: 'upgrade_task_to_auto' } })
    assert.equal('repeated' in up && up.repeated, true)
    assert.deepEqual(h.f.store.list('approval_rules'), [])
    assert.equal(h.f.store.get('tasks', h.task.task_id)?.approval_tier, tierBefore, '任务档未被改写')
    assert.equal(h.executors.calls.approve.length, 1)
  } finally { await h.f.close() }
})

test('回送失败：规则照样生效（对以后的选择），operation 落 failed，拒绝文案说明「规则 / 升档已生效，本次应答未送达」', async () => {
  const h = await dispatchHarness()
  try {
    const { executionId } = await waiting(h)
    h.executors.reject('approve', 'not_deliverable')
    const r = await h.dispatch.answerApproval({ executionId, requestId: '1', decision: 'allow', action: { kind: 'remember', rules: [{ tool: 'Bash', pattern: 'npm test *' }] } })
    assert.equal('code' in r ? r.code : 'answered', 'approval_rejected')
    if ('code' in r) assert.match(r.message, /规则 \/ 升档已生效，本次应答未送达/)
    assert.ok(h.f.store.get('approval_rules', npmTestRuleOf(h)))
    assert.equal(approvalOp(h, executionId, '1')?.state, 'failed')
  } finally { await h.f.close() }
})

test('动作入参不合法：拒绝时带动作、记住整个工具、红线卡升档——invalid_input，什么都不做', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { approvals: true, approvals_active: true })
    const { executionId, sessionId } = await h.dispatched()
    await requestApproval(h, sessionId, '1', bash('git push --force origin main', 'call-1'))
    const cases = [
      h.dispatch.answerApproval({ executionId, requestId: '1', decision: 'deny', action: { kind: 'grant_dispatch' } }),
      h.dispatch.answerApproval({ executionId, requestId: '1', decision: 'allow', action: { kind: 'remember', rules: [{ tool: 'Bash', pattern: '*' }] } }),
      h.dispatch.answerApproval({ executionId, requestId: '1', decision: 'allow', action: { kind: 'remember', rules: [] } }),
      h.dispatch.answerApproval({ executionId, requestId: '1', decision: 'allow', action: { kind: 'upgrade_task_to_auto' } }),
    ]
    for (const r of await Promise.all(cases)) assert.equal('code' in r ? r.code : 'answered', 'invalid_input')
    assert.deepEqual([h.f.store.list('approval_rules'), h.executors.calls.approve, approvalOp(h, executionId, '1')], [[], [], undefined])
  } finally { await h.f.close() }
})

test('目标执行显式给出：不存在的执行拒绝（execution_unknown）', async () => {
  const h = await dispatchHarness()
  try {
    await waiting(h)
    const r = await h.dispatch.answerApproval({ executionId: 'exe_missing', requestId: '1', decision: 'allow' })
    assert.equal('code' in r ? r.code : 'answered', 'execution_unknown')
    assert.deepEqual(h.executors.calls.approve, [])
  } finally { await h.f.close() }
})
