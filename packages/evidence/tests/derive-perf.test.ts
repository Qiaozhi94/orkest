/**
 * F016 T034（`NFR-001`, `AC-017`）——验收视图派生的规模基线：50 条主张、200 条证据、200 条 Finding（每条带事件）、若干命令证据。
 * 锁住「一次派生对各表只 list 一次」（计数断言）；耗时只打印实测基线，不断言绝对值（机器差异大，design §8 AC-017 行）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'

import type { CapabilityDispatchView } from '@qiaozhi/orkest-contracts'

import { createClaim } from '../src/claims.ts'
import { recordMemberFindings } from '../src/findings.ts'
import { attachEvidence } from '../src/links.ts'
import { isRejection } from '../src/runtime.ts'
import { acceptanceViewOf } from '../src/view.ts'
import { memoryRuntime } from './support/runtime.ts'

const TASK = 'tsk_perf'
const view = (id: string, over: Partial<CapabilityDispatchView> = {}): CapabilityDispatchView => ({
  dispatchId: id, taskId: TASK, roomId: 'rom', state: 'settled', origin: 'user', targetParticipantId: `p_${id}`, participantLabel: 'm', createdAt: '2026-10-09T08:00:00.000Z', outputRefs: [], ...over,
})

async function fixture() {
  const rt = await memoryRuntime()
  const claims: string[] = []
  for (let i = 0; i < 50; i++) {
    const c = await createClaim(rt, { taskId: TASK, text: `主张 ${String(i)}`, requestId: `c${String(i)}` })
    assert.ok(!isRejection(c))
    claims.push(c.id)
  }
  const views = [view('dsp_rev', { mode: 'verify', coldStart: true }), view('dsp_impl', { mode: 'implement' })]
  for (let i = 0; i < 200; i++) {
    const ref = i % 4 === 0 ? `check:exe_${String(i % 10)}` : i % 2 === 0 ? 'dispatch:dsp_rev' : 'dispatch:dsp_impl'
    await attachEvidence(rt, { claimId: claims[i % 50]!, stance: i % 7 === 0 ? 'refutes' : 'supports', ref, origin: ref.startsWith('check:') ? 'execute_check' : 'claim_result', fromDispatchId: 'dsp_rev', selfReport: ref === 'dispatch:dsp_impl', key: [String(i)] })
  }
  for (let i = 0; i < 10; i++) {
    await rt.store.put('command_checks', { execution_id: `exe_${String(i)}`, dispatch_id: 'dsp_exe', executor_id: 'claude-code', plan: [{ command: 'npm test' }], items: [{ command: 'npm test', result: 'passed', exit_code: 0 }], extra_calls: [], verdict: 'pass', divergent: false, checked_at: rt.now() })
  }
  const anchor = async () => ({ kind: 'none' as const, reason: 'no_artifact' as const })
  await recordMemberFindings(rt, anchor, { taskId: TASK, dispatch: views[0]!, executionId: 'exe_rev', suggestionId: 'h' }, Array.from({ length: 200 }, (_, i) => ({ severity: 'minor' as const, body: `问题 ${String(i)}` })))
  return { rt, views }
}

test('50 / 200 / 200 规模：一次派生对各表只 list 一次；打印首屏派生实测基线', async () => {
  const { rt, views } = await fixture()
  const reads = new Map<string, number>()
  const counted = { ...rt, store: new Proxy(rt.store, { get: (target, prop, receiver) => {
    if (prop === 'list') return (table: string) => { reads.set(table, (reads.get(table) ?? 0) + 1); return target.list(table as never) }
    return Reflect.get(target, prop, receiver) as unknown
  } }) }
  const v = acceptanceViewOf(counted, TASK, views)
  assert.equal(v.claims.length, 50)
  assert.equal(v.findings.flatMap(g => g.items).length, 200)
  const over = [...reads].filter(([, n]) => n > 1)
  assert.deepEqual(over, [], `各表只 list 一次：${JSON.stringify([...reads])}`)
  const runs = 20
  const t0 = performance.now()
  for (let i = 0; i < runs; i++) acceptanceViewOf(rt, TASK, views)
  const ms = (performance.now() - t0) / runs
  console.log(`[F016 AC-017 基线] 50 主张 / 200 证据 / 200 Finding / 10 命令证据：首屏派生均值 ${ms.toFixed(1)} ms（${String(runs)} 次）`)
})
