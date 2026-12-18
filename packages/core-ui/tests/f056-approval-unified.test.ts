/**
 * F056-CODE-011 回归测试：统一审批栏复用单卡结果解析，不得把本地点击当成服务端决定。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { checkedBatchScopeOf, submitUnifiedApprovalAnswer } from '../src/client/approval-unified-model.ts'

test('F056-CODE-023：勾选子集仅将所选（且仍在待审批中）的请求传入批量预览 scope，不误提交未勾选项', () => {
  const rows = [
    { key: 'eA:r1', executionId: 'eA', requestId: 'r1' },
    { key: 'eA:r2', executionId: 'eA', requestId: 'r2' },
    { key: 'eB:r1', executionId: 'eB', requestId: 'r1' },
    { key: 'eB:r2', executionId: 'eB', requestId: 'r2' },
  ]
  const picked = checkedBatchScopeOf('rom-1', rows, new Set(['eA:r1', 'eB:r2', 'eX:stale']))
  assert.deepEqual(picked, { roomId: 'rom-1', items: [{ executionId: 'eA', requestId: 'r1' }, { executionId: 'eB', requestId: 'r2' }] })
  assert.deepEqual(checkedBatchScopeOf('rom-1', rows, new Set()), { roomId: 'rom-1' })
})

test('F056-CODE-011：另一窗口已先拒绝时点击允许，必须按服务端首次决定（deny）标记并提示本次未生效', async () => {
  const marked: { executionId: string; requestId: string; decision: string; note?: string }[] = []
  const out = await submitUnifiedApprovalAnswer(
    { answerApproval: async () => ({ ok: true, operationId: 'op1', decision: 'deny', repeated: true }) },
    { markAnswered: (executionId, requestId, decision, note) => { marked.push({ executionId, requestId, decision, ...(note === undefined ? {} : { note }) }) } },
    { executionId: 'exe-1', requestId: 'req-1', decision: 'allow' },
  )
  assert.equal(out.ok, true)
  assert.match(out.message ?? '', /已被应答|未生效/u)
  assert.equal(marked.length, 1)
  assert.equal(marked[0]!.decision, 'deny', '不得把本地点击的 allow 写为生效决定')
})

test('F056-CODE-011：服务端返回 approval_not_pending 或传输异常时，绝不调用 markAnswered 且返回明确错误', async () => {
  const marked: unknown[] = []
  const store = { markAnswered: (...args: unknown[]) => { marked.push(args) } }

  const rejected = await submitUnifiedApprovalAnswer(
    { answerApproval: async () => ({ ok: false, code: 'approval_not_pending', message: '该审批请求已失效' }) },
    store,
    { executionId: 'exe-1', requestId: 'req-2', decision: 'allow' },
  )
  assert.equal(rejected.ok, false)
  assert.match(rejected.message ?? '', /已失效/u)
  assert.equal(marked.length, 0)

  const thrown = await submitUnifiedApprovalAnswer(
    { answerApproval: async () => { throw new Error('gateway disconnected') } },
    store,
    { executionId: 'exe-1', requestId: 'req-3', decision: 'deny' },
  )
  assert.equal(thrown.ok, false)
  assert.match(thrown.message ?? '', /gateway disconnected/u)
  assert.equal(marked.length, 0)
})
