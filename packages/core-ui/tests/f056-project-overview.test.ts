/**
 * F056-CODE-015 回归测试：项目概览验收阶段严格由 Evidence 主张与发现事实派生，
 * 同运行状态可准确区分待修复 / 待复验 / 待确认，并如实呈现未安装与读取失败。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { acceptanceStageOf, fetchTaskEvidenceView, isFindingReadyForReverify, projectTasksRefreshKeyOf } from '../src/client/views/project/project-overview-model.ts'

test('F056-CODE-015：基于真实 Evidence 事件历史精确区分已发送、确认收悉、已修复、已重开与待确认（与运行状态无关）', () => {
  // 1. 同一折叠态 acknowledged + 主张 1/2，但不同事件历史必须输出不同阶段
  const withEvents = (events: readonly { type: string }[]) => acceptanceStageOf({
    status: 'ready',
    view: {
      taskId: 't-same',
      cards: { verified: 1, pending: 1, attention: 0 },
      findings: [{ group: 'acknowledged', items: [{ id: 'f1', severity: '主要', state: 'acknowledged', events }] }],
    },
  })

  // 1a. 仅已发送（尚未修复）→ 待修复
  assert.equal(withEvents([{ type: 'sent' }]).stage, 'fix')
  assert.equal(withEvents([{ type: 'sent' }]).label, '待修复')

  // 1b. 已确认收悉（acknowledged，尚未 fixed）→ 待修复（绝不误判为待复验）
  const ackOnly = withEvents([{ type: 'sent' }, { type: 'acknowledged' }])
  assert.equal(ackOnly.stage, 'fix')
  assert.equal(ackOnly.label, '待修复')
  assert.match(ackOnly.summary, /1\/2/u)
  assert.match(ackOnly.summary, /未关闭发现 1/u)
  assert.match(ackOnly.summary, /主要/u)

  // 1c. 实现方已报告有效修复（fixed 且无后续重开）→ 待复验
  const fixed = withEvents([{ type: 'sent' }, { type: 'fixed' }])
  assert.equal(fixed.stage, 'reverify')
  assert.equal(fixed.label, '待复验')

  // 1d. 先修复关闭后又重开（reopened）→ 必须回到待修复
  const reopened = withEvents([{ type: 'sent' }, { type: 'fixed' }, { type: 'resolved' }, { type: 'reopened' }])
  assert.equal(reopened.stage, 'fix')
  assert.equal(reopened.label, '待修复')
  assert.equal(isFindingReadyForReverify({ id: 'f1', severity: '主要', state: 'acknowledged', events: [{ type: 'fixed' }, { type: 'reopened' }] }), false)

  // 1e. 重开后再次有效修复 → 再次进入待复验
  const refixed = withEvents([{ type: 'sent' }, { type: 'fixed' }, { type: 'resolved' }, { type: 'reopened' }, { type: 'fixed' }])
  assert.equal(refixed.stage, 'reverify')
  assert.equal(refixed.label, '待复验')

  // 2. 全部发现已关闭但仍有待复验主张 → 待复验
  const claimPending = acceptanceStageOf({
    status: 'ready',
    view: {
      taskId: 't2',
      cards: { verified: 1, pending: 1, attention: 0 },
      findings: [{ group: 'closed', items: [{ id: 'f2', severity: '主要', state: 'resolved', events: [{ type: 'fixed' }, { type: 'resolved' }] }] }],
    },
  })
  assert.equal(claimPending.stage, 'reverify')
  assert.equal(claimPending.label, '待复验')

  // 3. 全部主张已独立验证且 0 未关闭发现 → 待确认
  const confirm = acceptanceStageOf({
    status: 'ready',
    view: {
      taskId: 't3',
      cards: { verified: 2, pending: 0, attention: 0 },
      findings: [{ group: 'closed', items: [{ id: 'f3', severity: '主要', state: 'resolved' }] }],
    },
  })
  assert.equal(confirm.stage, 'confirm')
  assert.equal(confirm.label, '待确认')
  assert.match(confirm.summary, /2\/2/u)

  // 4. 任务 ID 不变但活动时间/待处理数变化时刷新签名必须变化
  const k1 = projectTasksRefreshKeyOf([{ taskId: 't1', status: 'idle', lastActivityAt: '2026-12-16T01:00:00Z', attentionCount: 0 }])
  const k2 = projectTasksRefreshKeyOf([{ taskId: 't1', status: 'idle', lastActivityAt: '2026-12-16T01:05:00Z', attentionCount: 1 }])
  assert.notEqual(k1, k2)
})

test('F056-CODE-015：插件禁用/不可用返回 unavailable，读取失败返回 error，绝不误报通过或猜测阶段', async () => {
  const unavailable = await fetchTaskEvidenceView('t_unavail', async () => new Response('not found', { status: 404 }))
  assert.equal(unavailable.status, 'unavailable')
  assert.equal(acceptanceStageOf(unavailable).stage, 'unavailable')
  assert.equal(acceptanceStageOf(unavailable).label, '未安装验收能力')

  const rpcUnavail = await fetchTaskEvidenceView('t_rpc_unavail', async () =>
    new Response(JSON.stringify({ result: { ok: false, error: { code: 'service-unavailable', message: 'no plugin' } } }), { status: 200 }),
  )
  assert.equal(rpcUnavail.status, 'unavailable')

  const failed = await fetchTaskEvidenceView('t_fail', async () => new Response('boom', { status: 500 }))
  assert.equal(failed.status, 'error')
  assert.equal(acceptanceStageOf(failed).stage, 'error')
  assert.equal(acceptanceStageOf(failed).label, '验收读取失败')

  const ok = await fetchTaskEvidenceView('t_ok', async () =>
    new Response(JSON.stringify({
      result: { ok: true, value: { taskId: 't_ok', cards: { verified: 2, pending: 0, attention: 0 }, findings: [] } },
    }), { status: 200 }),
  )
  assert.equal(ok.status, 'ready')
  assert.equal(acceptanceStageOf(ok).stage, 'confirm')
})
