/**
 * F018 T029 — Room 级批量回复（spec FR-006 / AC-004；基线稿 VS-15/batch）：待审批张数门槛、确认框逐项列出快照（红线卡标红并提醒）、
 * 逐项回显结果，以及要在卡上标成已应答的项。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { ApprovalBatchItem, Dispatch, ExecutionRef, TaskListRow } from '@qiaozhi/orkest-core-service/types'

import {
  answeredMarksOf, BATCH_MIN_PENDING, batchConfirmCopy, batchResultRowsOf, batchRowsOf, pendingApprovalCount, waitingApprovalTaskCount,
} from '../src/client/approval-batch-model.ts'
import type { ExecutionLive } from '../src/client/data/store.ts'

const exec = (id: string, observed = 'waiting_approval') => ({ execution_id: id, observed_state: observed }) as unknown as ExecutionRef
const req = (requestId: string) => ({ kind: 'approval_request', requestId })
const waiting = { kind: 'status', state: 'awaiting_approval' }

test('待审批张数：两条执行里各算各的；已应答（本页 / 之后有 running）与已结束的不算；门槛 2 张', () => {
  const live: Record<string, ExecutionLive> = {
    a: { items: [req('1'), req('2'), waiting], answered: {}, ended: false },
    b: { items: [req('1'), waiting], answered: { 1: 'allow' }, ended: false },
    c: { items: [req('1'), waiting], answered: {}, ended: true },
  }
  assert.equal(pendingApprovalCount([exec('a'), exec('b'), exec('c')], live), 2)
  assert.equal(pendingApprovalCount([exec('a', 'completed')], live), 0, '执行已结束的卡是已失效')
  assert.equal(pendingApprovalCount([exec('z')], live), 0, '没有实时条目的执行不算')
  assert.equal(BATCH_MIN_PENDING, 2)
})

const dispatches = [
  { dispatch_id: 'd1', combo_snapshot: { model: 'sonnet-4.5', effort: 'high' } },
  { dispatch_id: 'd2', combo_snapshot: { model: 'haiku-4.5', effort: 'low' } },
] as unknown as Dispatch[]

const items: ApprovalBatchItem[] = [
  { executionId: 'e1', sessionId: 's1', requestId: '1', dispatchId: 'd1', roomId: 'r', subject: { tool: 'Bash', command: 'git push origin main', cwd_source: 'reported', cwd: '/repo' }, askReason: 'no_rule' },
  { executionId: 'e2', sessionId: 's2', requestId: '1', dispatchId: 'd2', roomId: 'r', subject: { tool: 'Bash', command: 'git push --force origin main', cwd_source: 'reported', cwd: '/repo' }, askReason: 'red_line', redLineId: 'force_push', redLineLabel: '强推远端' },
  { executionId: 'e2', sessionId: 's2', requestId: '2', dispatchId: 'd2', roomId: 'r' },
]

test('确认框：逐项列出快照（成员 · 调用 · 来问原因），红线卡标红；说明写明确认后才到的请求留在原处并提醒红线卡', () => {
  const rows = batchRowsOf(items, dispatches)
  assert.deepEqual(rows.map(r => [r.member, r.target, r.reason, r.redLine]), [
    ['sonnet-4.5 high', 'Bash git push origin main', '来问原因：规则未命中', false],
    ['haiku-4.5 low', 'Bash git push --force origin main', '来问原因：红线命中 · 强推远端', true],
    ['haiku-4.5 low', '（调用摘要缺失）', '来问原因：CLI 要求', false],
  ])
  const copy = batchConfirmCopy('deny', rows)
  assert.equal(copy.title, '全部拒绝这 3 张待审批？')
  assert.equal(copy.confirm, '确认全部拒绝（3 张）')
  assert.match(copy.note, /只应答上面这 3 张/)
  assert.match(copy.note, /确认之后才到的请求留在原处/)
  assert.match(copy.note, /其中 1 张是红线卡，请逐张看清再拒绝/)
  assert.doesNotMatch(batchConfirmCopy('allow', rows.slice(0, 1)).note, /红线卡/)
})

test('逐项回显：本次答上「拒绝（批量）」、之前已应答「本次未生效」、过期 / 换执行 / 不在清单 / 未送达各写原因；只把了结的项标到卡上', () => {
  const rows = batchRowsOf(items, dispatches)
  const results = [
    { executionId: 'e1', requestId: '1', outcome: 'answered' as const, decision: 'deny' as const, operationId: 'op1' },
    { executionId: 'e2', requestId: '1', outcome: 'already_answered' as const, decision: 'allow' as const },
    { executionId: 'e2', requestId: '2', outcome: 'rejected' as const, message: '执行器离线' },
    { executionId: 'e3', requestId: '9', outcome: 'not_in_snapshot' as const },
  ]
  const shown = batchResultRowsOf(rows, results, 'deny')
  assert.deepEqual(shown.map(r => [r.member, r.text, r.ok]), [
    ['sonnet-4.5 high', '拒绝（批量）', true],
    ['haiku-4.5 low', '该请求已被应答（允许），本次未生效', true],
    ['haiku-4.5 low', '未送达：执行器离线', false],
    ['成员', '不在确认时的清单里，未应答', false],
  ])
  assert.deepEqual(answeredMarksOf(results, 'deny'), [
    { executionId: 'e1', requestId: '1', decision: 'deny', note: '拒绝（批量）' },
    { executionId: 'e2', requestId: '1', decision: 'allow', note: '该请求已被应答，本次选择未生效' },
  ])
  const expired = batchResultRowsOf(rows, [{ executionId: 'e1', requestId: '1', outcome: 'expired' }, { executionId: 'e2', requestId: '1', outcome: 'execution_changed' }], 'allow')
  assert.deepEqual(expired.map(r => r.text), ['已过期：执行已不再等待这次审批，未应答', '该会话已换了新的执行，未应答'])
})

test('F018-CODE-005：跨任务批量——有待审批的任务数（门槛 2 个任务）；确认框逐项写所属任务、成员取快照自带的组合；标题与说明写明跨几个任务', () => {
  const row = (taskId: string, status: string) => ({ taskId, title: taskId, status }) as unknown as TaskListRow
  assert.equal(waitingApprovalTaskCount([row('t1', 'waiting_approval'), row('t2', 'running'), row('t3', 'waiting_approval')]), 2)
  assert.equal(waitingApprovalTaskCount([row('t1', 'waiting_approval')]), 1)
  const cross: ApprovalBatchItem[] = [
    { ...items[0]!, dispatchId: 'dx', taskId: 't1', combo: { model: 'gpt-6.1', effort: 'xhigh' } },
    { ...items[1]!, taskId: 't2' },
    { ...items[2]!, roomId: 'solo' },
  ]
  const rows = batchRowsOf(cross, dispatches, { t1: '修登录', t2: '补文档' })
  assert.deepEqual(rows.map(r => [r.task, r.member]), [['修登录', 'gpt-6.1 xhigh'], ['补文档', 'haiku-4.5 low'], [undefined, 'haiku-4.5 low']])
  const copy = batchConfirmCopy('allow', rows, { crossTask: true })
  assert.equal(copy.title, '全部任务：全部允许这 3 张待审批（2 个任务）？')
  assert.match(copy.note, /跨 2 个任务/)
  assert.match(copy.note, /确认之后才到的请求留在原处/)
  assert.equal(batchConfirmCopy('allow', rows).title, '全部允许这 3 张待审批？', 'Room 级文案不变')
})
