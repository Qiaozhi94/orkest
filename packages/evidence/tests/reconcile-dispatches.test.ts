/**
 * F016（`NFR-002`, `AC-013`；design §4「两类事件都只作通知」）——启动对账的派工侧，J5 旅程暴露的缺口：
 * 事件只作通知，插件停用 / 宿主在事件处理前退出时，启动对账按 `capabilityDispatchesOf` 补处理——
 * - 已 `submitted`（有 `submittedAt`）且带 `findingIds` 的派工：补写 `sent`；
 * - 已结算但无 `command_checks` 的执行派工：补核对并 `recordOutcome`；
 * - 有 `command_checks` 而派工无 `node_outcome` 的执行派工（`recordOutcome` 被拒或写完记录后崩溃）：按记录补调 `recordOutcome`（F016-CODE-016）。
 * 扫哪些任务：插件 domain 里有主张或 Finding 的任务 ∪ `listEvidenceDeclared` 里的任务（执行派工的命令清单必出自带 evidence 的设计调用）。重跑不重复。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { CapabilityDispatchView } from '@qiaozhi/orkest-contracts'

import { recordMemberFindings } from '../src/findings.ts'
import { reconcileDispatches } from '../src/reconcile.ts'
import type { ReconcileDispatchesCore } from '../src/reconcile.ts'
import { memoryRuntime } from './support/runtime.ts'

const view = (id: string, over: Partial<CapabilityDispatchView>): CapabilityDispatchView => ({
  dispatchId: id, taskId: 'tsk_1', roomId: 'rom_1', state: 'settled', origin: 'user', targetParticipantId: `p_${id}`, participantLabel: 'm',
  createdAt: '2026-10-09T08:00:00.000Z', outputRefs: [], ...over,
})

test('补写 sent（只对已提交、带 Finding 的派工）与补核对（只对已结算、未核对的执行派工）；重跑不重复', async () => {
  const rt = await memoryRuntime()
  const anchor = async () => ({ kind: 'none' as const, reason: 'no_artifact' as const })
  const { recorded } = await recordMemberFindings(rt, anchor, { taskId: 'tsk_1', dispatch: view('dsp_rev', { mode: 'verify' }), executionId: 'exe_rev', suggestionId: 'h' }, [{ severity: 'major', body: '计数丢失' }])
  const fid = recorded[0]!.id
  const views: Record<string, CapabilityDispatchView[]> = {
    tsk_1: [
      view('dsp_fix', { mode: 'implement', state: 'submitted', submittedAt: '2026-10-09T08:01:00.000Z', findingIds: [fid] }),
      view('dsp_prop', { mode: 'implement', state: 'proposed', findingIds: [fid] }),
    ],
    tsk_2: [
      view('dsp_exe', { taskId: 'tsk_2', mode: 'execute', latestExecutionId: 'exe_1', commandPlan: [{ command: 'npm test' }] }),
      view('dsp_run', { taskId: 'tsk_2', mode: 'execute', state: 'submitted', latestExecutionId: 'exe_2', commandPlan: [{ command: 'npm test' }] }),
    ],
  }
  const all = Object.values(views).flat()
  const outcomes: unknown[] = []
  const core: ReconcileDispatchesCore = {
    dispatchesOf: async taskId => views[taskId] ?? [],
    dispatchView: async id => all.find(v => v.dispatchId === id),
    listEvidenceDeclared: async () => [{ execution_id: 'exe_design', dispatch_id: 'dsp_design', task_id: 'tsk_2', suggestion_ids: ['h1'] }],
    declaredEvidenceOf: async () => [{ suggestion_id: 'h2', call_seq: 1, action: 'done', verdict: 'accepted', evidence: {} }],
    executionCalls: async () => ({ executorId: 'claude-code', found: true, calls: [] }),
    recordOutcome: async input => {
      outcomes.push(input)
      const v = all.find(x => x.latestExecutionId === input.executionId)
      if (v !== undefined) Object.assign(v, { nodeOutcome: input.outcome })
      return {}
    },
  }
  await reconcileDispatches(rt, core)
  await reconcileDispatches(rt, core)
  assert.deepEqual(rt.store.list('finding_events').filter(e => e.type === 'sent').map(e => e.by), ['dispatch:dsp_fix'], '只对已提交的派工写一次')
  assert.deepEqual(rt.store.list('command_checks').map(c => c.execution_id), ['exe_1'], '只对已结算的执行派工核对一次')
  assert.deepEqual(outcomes, [{ executionId: 'exe_1', outcome: 'evidence_incomplete', checkRef: 'check:exe_1', detail: [{ command: 'npm test', result: 'missing' }] }])
})

test('F016-CODE-016：有核对记录而派工无结果（recordOutcome 被拒 / 写完记录后崩溃）→ 对账按记录补调 recordOutcome；被拒记 warn', async () => {
  const rt = await memoryRuntime()
  const exe = view('dsp_exe', { mode: 'execute', latestExecutionId: 'exe_1', commandPlan: [{ command: 'npm test' }] })
  const done = view('dsp_done', { mode: 'execute', latestExecutionId: 'exe_2', commandPlan: [{ command: 'npm test' }], nodeOutcome: 'pass' })
  await rt.store.put('command_checks', {
    execution_id: 'exe_2', dispatch_id: 'dsp_done', executor_id: 'claude-code', plan: [{ command: 'npm test' }],
    items: [{ command: 'npm test', result: 'passed', call_id: 'c', exit_code: 0 }], extra_calls: [], verdict: 'pass', divergent: false, checked_at: '2026-10-09T08:00:00.000Z',
  })
  const outcomes: { executionId: string; outcome: string; checkRef: string }[] = []
  let refuse = true
  const core: ReconcileDispatchesCore = {
    dispatchesOf: async () => [exe, done],
    dispatchView: async id => [exe, done].find(v => v.dispatchId === id),
    listEvidenceDeclared: async () => [{ execution_id: 'exe_design', dispatch_id: 'dsp_design', task_id: 'tsk_1', suggestion_ids: ['h1'] }],
    declaredEvidenceOf: async () => [],
    executionCalls: async () => ({ executorId: 'claude-code', found: true, calls: [] }),
    recordOutcome: async input => {
      outcomes.push(input)
      if (refuse) return { ok: false, code: 'not_ready', message: '关停中' }
      Object.assign(exe, { nodeOutcome: input.outcome })
      return {}
    },
  }
  // 结算时核对：记录写下了，recordOutcome 却被拒（关停中）。
  await reconcileDispatches(rt, core)
  assert.deepEqual(rt.store.list('command_checks').map(c => c.execution_id).sort(), ['exe_1', 'exe_2'])
  assert.equal(outcomes.length, 1)
  assert.ok(rt.warnings.some(w => w.includes('exe_1') && w.includes('not_ready')), `被拒要记 warn：${JSON.stringify(rt.warnings)}`)
  // 下次启动对账：记录在、派工无结果 → 按记录补调；已有结果的不补。
  refuse = false
  await reconcileDispatches(rt, core)
  assert.deepEqual(outcomes.slice(1), [{ executionId: 'exe_1', outcome: 'evidence_incomplete', checkRef: 'check:exe_1', detail: [{ command: 'npm test', result: 'missing' }] }])
  await reconcileDispatches(rt, core)
  assert.equal(outcomes.length, 2, '补上之后不再调用')
})

test('F016-CODE-059：对账只对已正常结算（settled）的执行派工补调 recordOutcome；failed 的只补核对（供展示）、不报结果；重跑不增长', async () => {
  const rt = await memoryRuntime()
  const failedChecked = view('dsp_f1', { mode: 'execute', state: 'failed', latestExecutionId: 'exe_f1', commandPlan: [{ command: 'npm test' }] })
  const failedFresh = view('dsp_f2', { mode: 'execute', state: 'failed', latestExecutionId: 'exe_f2', commandPlan: [{ command: 'npm test' }] })
  await rt.store.put('command_checks', {
    execution_id: 'exe_f1', dispatch_id: 'dsp_f1', executor_id: 'claude-code', plan: [{ command: 'npm test' }],
    items: [{ command: 'npm test', result: 'missing' }], extra_calls: [], verdict: 'incomplete', divergent: false, checked_at: '2026-10-09T08:00:00.000Z',
  })
  const outcomes: unknown[] = []
  const all = [failedChecked, failedFresh]
  const core: ReconcileDispatchesCore = {
    dispatchesOf: async () => all,
    dispatchView: async id => all.find(v => v.dispatchId === id),
    listEvidenceDeclared: async () => [{ execution_id: 'exe_design', dispatch_id: 'dsp_design', task_id: 'tsk_1', suggestion_ids: ['h1'] }],
    declaredEvidenceOf: async () => [],
    executionCalls: async () => ({ executorId: 'claude-code', found: true, calls: [] }),
    recordOutcome: async input => { outcomes.push(input); return { ok: false, code: 'precondition_changed', message: '派工未正常结算' } },
  }
  await reconcileDispatches(rt, core)
  await reconcileDispatches(rt, core)
  assert.deepEqual(rt.store.list('command_checks').map(c => c.execution_id).sort(), ['exe_f1', 'exe_f2'], 'failed 的执行派工照常补核对')
  assert.deepEqual(outcomes, [], 'failed 的执行派工不报结果')
  assert.deepEqual(rt.warnings, [])
})
