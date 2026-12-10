/**
 * F003 CODE-008 — 在飞区三个入口（引导 / 排队 / 停止）的置灰原因：纯判定，四种来源不得互相冒充——
 * 执行器状态还没读到（正在读取）/ 读到了但没有这个执行器（未加载）/ 能力位 false（执行器不支持）/ 当前状态不允许。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { approvalsNoteOf, inflightWhy } from '../src/client/inflight-model.ts'

const full = { executorId: 'codex', displayName: 'Codex', online: true, capabilities: { steer_followup: true, stop: true }, capabilityReasons: { queue_followup: '协议面没有入队方法' } }
const running = { dispatchState: 'submitted' as const, observed: 'running' }

test('执行器状态还没读到：写「正在读取」，不写未加载、不写不支持', () => {
  for (const cap of ['steer_followup', 'queue_followup', 'stop']) {
    const why = inflightWhy({ cap, executorId: 'codex', executor: undefined, executorsLoaded: false, ...running })
    assert.match(why ?? '', /正在读取执行器状态/, cap)
  }
})

test('读到了但没有这个执行器：「<id> 未加载：会话只读」', () => {
  assert.equal(inflightWhy({ cap: 'stop', executorId: 'codex', executor: undefined, executorsLoaded: true, ...running }), 'codex 未加载：会话只读')
})

test('能力位 false → 执行器不支持（带原因）；能力位 true 且运行中 → 可用', () => {
  assert.equal(inflightWhy({ cap: 'queue_followup', executorId: 'codex', executor: full, executorsLoaded: true, ...running }), 'Codex 不支持排队追加：协议面没有入队方法')
  assert.equal(inflightWhy({ cap: 'stop', executorId: 'codex', executor: full, executorsLoaded: true, ...running }), undefined)
})

test('当前状态不允许：启动窗口内 / 状态未知 / 引导需要正在运行', () => {
  assert.match(inflightWhy({ cap: 'stop', executorId: 'codex', executor: full, executorsLoaded: true, dispatchState: 'pending_start', observed: undefined }) ?? '', /启动窗口内/)
  assert.match(inflightWhy({ cap: 'stop', executorId: 'codex', executor: full, executorsLoaded: true, dispatchState: 'submitted', observed: 'unknown' }) ?? '', /状态未知/)
  assert.match(inflightWhy({ cap: 'steer_followup', executorId: 'codex', executor: full, executorsLoaded: true, dispatchState: 'submitted', observed: 'waiting_approval' }) ?? '', /正在运行/)
})

const withApprovals = (executorId: string, displayName: string, active: boolean, reason: string) => ({
  executorId, displayName, online: true, capabilities: { approvals: true, approvals_active: active }, capabilityReasons: { approvals_active: reason },
})

test('F007 UX-003：OpenCode approvals_active = false → 「本机不经审批：<哪个注入项未生效>」；为 true → 不出现', () => {
  const off = withApprovals('opencode', 'OpenCode', false, '会话 agent build 的 bash 最终为 allow（注入项 bash=ask 未生效）')
  assert.equal(approvalsNoteOf(off), '本机不经审批：会话 agent build 的 bash 最终为 allow（注入项 bash=ask 未生效）')
  assert.equal(approvalsNoteOf(withApprovals('opencode', 'OpenCode', true, '全部 primary agent 的 bash / edit 为 ask、task 为 deny')), undefined, '为 true 时不按原因文本另加说明')
})

test('F007 UX-003：Claude / Codex 的说明行为不变（原因恒非空：true 不出现、false 出现；approvals=false 走置灰不走说明）', () => {
  assert.equal(approvalsNoteOf(withApprovals('claude-code', 'Claude Code', true, '启动参数已含 …')), undefined)
  assert.equal(approvalsNoteOf(withApprovals('codex', 'Codex', false, 'approval_policy=never')), '本机不经审批：approval_policy=never')
  assert.equal(approvalsNoteOf({ executorId: 'zcode', displayName: 'zcode', online: true, capabilities: { approvals: false }, capabilityReasons: {} }), undefined)
  assert.equal(approvalsNoteOf(undefined), undefined)
  assert.equal(approvalsNoteOf({ executorId: 'codex', displayName: 'Codex', online: true, capabilities: { approvals: true, approvals_active: false }, capabilityReasons: {} }), '本机不经审批：执行器未说明原因')
})
