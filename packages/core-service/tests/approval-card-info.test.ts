/**
 * F018 T029 — 单张审批卡的只读信息 `approvalCardInfo`（spec FR-005 / UX-002；design §5.1）：
 * 来问原因与红线名取自待答账本；「记住」候选按段且跳过已覆盖的段；严格档隐藏派工授权；红线卡 / 摘要缺失卡 / 自动档隐藏升档；
 * 请求不在账本里（已应答 / 执行不存在）返回拒绝。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { dispatchHarness } from './support/dispatch-harness.ts'
import { bash, requestApproval, setTier } from './support/approval-harness.ts'

async function waitingCard(h: Awaited<ReturnType<typeof dispatchHarness>>, command: string | undefined) {
  h.executors.setCapabilities('codex', { approvals: true, approvals_active: true })
  const d = await h.dispatched()
  await requestApproval(h, d.sessionId, '1', command === undefined ? undefined : bash(command, 'call-1'))
  return d
}

test('标准档 · 规则未命中：原因 no_rule、候选按段（预置只读的段不给）、两个选项都显示，带调用摘要', async () => {
  const h = await dispatchHarness()
  try {
    const { executionId } = await waitingCard(h, 'git status && npm test -- --watch=false')
    const info = await h.dispatch.approvalCardInfo({ executionId, requestId: '1' })
    assert.ok(info.ok)
    assert.equal(info.askReason, 'no_rule')
    assert.equal(info.tier, 'standard')
    assert.deepEqual(info.rememberCandidates, [{ tool: 'Bash', pattern: 'npm test *' }])
    assert.deepEqual([info.hideGrantDispatch, info.hideUpgrade], [false, false])
    assert.equal(info.subject?.command, 'git status && npm test -- --watch=false')
    assert.equal(info.redLineId, undefined)
  } finally { await h.f.close() }
})

test('红线卡：原因 red_line，带红线 id 与显示名；不给「切到自动档」', async () => {
  const h = await dispatchHarness()
  try {
    const { executionId } = await waitingCard(h, 'git push --force origin main')
    const info = await h.dispatch.approvalCardInfo({ executionId, requestId: '1' })
    assert.ok(info.ok)
    assert.deepEqual([info.askReason, info.redLineId, info.redLineLabel], ['red_line', 'force_push', '强推远端'])
    assert.deepEqual([info.hideGrantDispatch, info.hideUpgrade], [false, true])
  } finally { await h.f.close() }
})

test('摘要缺失卡：原因 missing_subject、没有候选、不给「切到自动档」', async () => {
  const h = await dispatchHarness()
  try {
    const { executionId } = await waitingCard(h, undefined)
    const info = await h.dispatch.approvalCardInfo({ executionId, requestId: '1' })
    assert.ok(info.ok)
    assert.equal(info.askReason, 'missing_subject')
    assert.deepEqual(info.rememberCandidates, [])
    assert.equal(info.subject, undefined)
    assert.equal(info.hideUpgrade, true)
  } finally { await h.f.close() }
})

test('严格档：原因 strict、不给「总是允许（本次派工）」，「记住」候选照给', async () => {
  const h = await dispatchHarness()
  try {
    await setTier(h, 'strict')
    const { executionId } = await waitingCard(h, 'npm test')
    const info = await h.dispatch.approvalCardInfo({ executionId, requestId: '1' })
    assert.ok(info.ok)
    assert.deepEqual([info.askReason, info.tier, info.hideGrantDispatch, info.hideUpgrade], ['strict', 'strict', true, false])
    assert.deepEqual(info.rememberCandidates, [{ tool: 'Bash', pattern: 'npm test *' }])
  } finally { await h.f.close() }
})

test('自动档仍来问的卡（红线）：不给「切到自动档」（已是自动档）', async () => {
  const h = await dispatchHarness()
  try {
    await setTier(h, 'auto')
    const { executionId } = await waitingCard(h, 'git push --force origin main')
    const info = await h.dispatch.approvalCardInfo({ executionId, requestId: '1' })
    assert.ok(info.ok)
    assert.deepEqual([info.tier, info.hideUpgrade, info.hideGrantDispatch], ['auto', true, false])
  } finally { await h.f.close() }
})

test('请求已应答 → approval_settled；不认识的请求（含 Core 还没消费到的）→ approval_not_pending；执行不存在 → execution_unknown（F018-CODE-009）', async () => {
  const h = await dispatchHarness()
  try {
    const { executionId } = await waitingCard(h, 'npm test')
    await h.dispatch.answerApproval({ executionId, requestId: '1', decision: 'deny' })
    const answered = await h.dispatch.approvalCardInfo({ executionId, requestId: '1' })
    assert.equal(!answered.ok && answered.code, 'approval_settled', '有应答记录：界面据此收卡')
    const unknown = await h.dispatch.approvalCardInfo({ executionId, requestId: '9' })
    assert.equal(!unknown.ok && unknown.code, 'approval_not_pending')
    const noExec = await h.dispatch.approvalCardInfo({ executionId: 'nope', requestId: '1' })
    assert.equal(!noExec.ok && noExec.code, 'execution_unknown')
  } finally { await h.f.close() }
})
