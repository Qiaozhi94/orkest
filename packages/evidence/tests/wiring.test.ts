/**
 * F016 T021 / T025 接线（design §4「Event / Trace Contract」）：插件激活后——启动对账按 `listEvidenceDeclared` 重放；收到
 * `orkest/evidence-declared` 处理该执行的 evidence；收到 `orkest/dispatch-transition` 到 submitted 写 sent。真实 Cordis 与真实存储。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { EVIDENCE_DECLARED_EVENT } from '@qiaozhi/orkest-contracts'
import type { CapabilityDispatchView, DeclaredEvidenceCall } from '@qiaozhi/orkest-contracts'

import * as plugin from '../src/index.ts'
import { createEvidenceStore } from '../src/store.ts'
import { DISPATCH_TRANSITION_EVENT } from '../src/wiring.ts'
import { bootRealDomain, tempDir } from './support/real-domain.ts'

const view = (id: string, over: Partial<CapabilityDispatchView>): CapabilityDispatchView => ({
  dispatchId: id, taskId: 'tsk_1', roomId: 'rom', state: 'settled', origin: 'user', targetParticipantId: 'p', participantLabel: 'm', createdAt: 'x', outputRefs: [], ...over,
})
const call = (id: string, body: string): DeclaredEvidenceCall => ({ suggestion_id: id, call_seq: 1, action: 'done', verdict: 'accepted', evidence: { findings: [{ severity: 'major', body }] } })
const settle = async (ms = 300) => { for (let i = 0; i < ms / 10; i++) await new Promise(r => setTimeout(r, 10)) }

test('激活后：启动对账重放、evidence-declared 处理、submitted 写 sent', async () => {
  const dir = await tempDir('orkest-evidence-wiring-')
  try {
    const domain = await bootRealDomain(dir.path)
    const views = [view('dsp_rev', { mode: 'verify', coldStart: true }), view('dsp_rev2', { mode: 'verify', coldStart: true })]
    const calls: Record<string, DeclaredEvidenceCall[]> = { exe_old: [call('hsg_old', '对账补上的')], exe_new: [call('hsg_new', '事件来的')] }
    const api = {
      listEvidenceDeclared: async () => [{ execution_id: 'exe_old', dispatch_id: 'dsp_rev', task_id: 'tsk_1', suggestion_ids: ['hsg_old'] }],
      declaredEvidenceOf: async (exe: string) => calls[exe] ?? [],
      dispatchView: async (id: string) => views.find(v => v.dispatchId === id),
      dispatchesOf: async () => views,
      amendProposed: async () => ({}),
      reportAcceptance: async () => ({}),
      proposeForCapability: async () => ({ dispatch_id: 'x' }),
    }
    const caps = {
      register: (d: { id: string }) => ({ ok: true, capabilityId: d.id, reportContribution: () => {} }),
      availability: (id: string) => ({ capability_id: id, state: 'absent', observed_at: 'x' }),
    }
    for (const [name, value] of Object.entries({ orkestCapabilities: caps, orkestCapabilityApi: api, orkestPolicies: { register: () => () => {} }, orkestActions: { register: () => () => {} }, orkestFacets: { upsert: async () => ({}) }, })) { domain.ctx.provide(name); domain.ctx.set(name, value) }
    const fork = domain.ctx.plugin(plugin as never, {} as never) as unknown as { dispose(): Promise<void> }
    await settle()
    const emit = (name: string, payload: unknown) => { (domain.ctx as unknown as { emit(n: string, p: unknown): void }).emit(name, payload) }
    emit(EVIDENCE_DECLARED_EVENT, { execution_id: 'exe_new', dispatch_id: 'dsp_rev2', task_id: 'tsk_1', suggestion_ids: ['hsg_new'] })
    await settle()
    const store = () => { const s = createEvidenceStore(domain.facility); return s }
    // 先读出 Finding id，再让一条带着它的派工进入 submitted。
    await fork.dispose()
    let s = store()
    await s.open()
    const findings = s.list('findings')
    assert.deepEqual(findings.map(f => f.body).sort(), ['事件来的', '对账补上的'])
    await s.close()
    views.push(view('dsp_fix', { state: 'submitted', mode: 'implement', findingIds: findings.map(f => f.id) }))
    const again = domain.ctx.plugin(plugin as never, {} as never) as unknown as { dispose(): Promise<void> }
    await settle()
    emit(DISPATCH_TRANSITION_EVENT, { dispatch_id: 'dsp_fix', to: 'submitted', at: 'x' })
    await settle()
    await again.dispose()
    s = store()
    await s.open()
    assert.deepEqual(s.list('finding_events').map(e => e.type), ['sent', 'sent'])
    assert.equal(s.list('findings').length, 2, '再次激活的对账不重复写')
    await s.close()
    await domain.dispose()
  } finally { await dir.cleanup() }
})

/** 激活一次真实插件（Core 能力入口为替身、无 evidence 可重放），等启动对账跑完后卸载。 */
async function activateOnce(domain: Awaited<ReturnType<typeof bootRealDomain>>): Promise<void> {
  const api = {
    listEvidenceDeclared: async () => [], declaredEvidenceOf: async () => [], dispatchView: async () => undefined, dispatchesOf: async () => [],
    amendProposed: async () => ({}), reportAcceptance: async () => ({}), proposeForCapability: async () => ({ dispatch_id: 'x' }),
  }
  const caps = {
    register: (d: { id: string }) => ({ ok: true, capabilityId: d.id, reportContribution: () => {} }),
    availability: (id: string) => ({ capability_id: id, state: 'absent', observed_at: 'x' }),
  }
  for (const [name, value] of Object.entries({ orkestCapabilities: caps, orkestCapabilityApi: api, orkestPolicies: { register: () => () => {} }, orkestActions: { register: () => () => {} }, orkestFacets: { upsert: async () => ({}) } })) {
    domain.ctx.provide(name)
    domain.ctx.set(name, value)
  }
  const fork = domain.ctx.plugin(plugin as never, {} as never) as unknown as { dispose(): Promise<void> }
  await settle()
  await fork.dispose()
}

test('F016-CODE-004：启动前推主张指针——改写崩在推指针之前、新建崩在补建主张之前，激活后都修好', async () => {
  const dir = await tempDir('orkest-evidence-forward-')
  try {
    const domain = await bootRealDomain(dir.path)
    const A = 'clm_00000000000000000000000a'
    const B = 'clm_00000000000000000000000b'
    let s = createEvidenceStore(domain.facility)
    await s.open()
    // A：r1 生效后用户改写为 r2，r2 已落盘、指针还停在 r1（崩在「写 revision → 推指针」之间）。
    await s.put('claim_revisions', { claim_id: A, task_id: 'tsk_1', rev: 1, text: '锁定三次', kind: 'create', origin: 'user', request_id: 'a', approved_at: '2026-10-09T08:00:00.000Z' })
    await s.put('claims', { id: A, task_id: 'tsk_1', order: 0, current_rev: 1, state: 'active', created_at: '2026-10-09T08:00:00.000Z' })
    await s.put('claim_revisions', { claim_id: A, task_id: 'tsk_1', rev: 2, text: '锁定五次', kind: 'modify', origin: 'user', request_id: 'a2', approved_at: '2026-10-09T08:01:00.000Z' })
    // B：新建只写了 revision、还没有 claims 记录。
    await s.put('claim_revisions', { claim_id: B, task_id: 'tsk_1', rev: 1, text: '十五分钟解锁', kind: 'create', origin: 'user', request_id: 'b', approved_at: '2026-10-09T08:02:00.000Z' })
    await s.close()
    await activateOnce(domain)
    s = createEvidenceStore(domain.facility)
    await s.open()
    assert.equal(s.get('claims', A)?.current_rev, 2, '指针前推到已写的最新 revision')
    assert.equal(s.get('claims', B)?.task_id, 'tsk_1', '缺 claims 记录的新建主张按 revision 补建')
    await s.close()
    await domain.dispose()
  } finally { await dir.cleanup() }
})

test('F016-CODE-082：evidence 侧 declaredEvidenceOf 被拒时，同一轮里派工侧补处理与验收重报照跑（不等整轮成功）', async () => {
  const dir = await tempDir('orkest-evidence-reject-once-')
  try {
    const domain = await bootRealDomain(dir.path)
    const s = createEvidenceStore(domain.facility)
    await s.open()
    // 已正常结算的执行派工：核对记录已在、Core 还没有 node_outcome（崩在「写记录 → recordOutcome」之间）。
    await s.put('command_checks', {
      execution_id: 'exe_x', dispatch_id: 'dsp_x', executor_id: 'codex', plan: [{ command: 'npm test' }], items: [{ command: 'npm test', result: 'passed', exit_code: 0 }],
      extra_calls: [], verdict: 'pass', divergent: false, checked_at: '2026-10-09T08:00:00.000Z',
    })
    // 上报 Core 失败、等启动重报的验收结论。
    await s.put('acceptances', {
      id: 'acc_000000000000000000000001', task_id: 'tsk_1', verdict: 'accepted', note: '', claims: [], covered_dispatch_ids: [], confirmed_non_verified: false,
      request_id: 'q1', decided_at: '2026-10-09T08:00:00.000Z',
    })
    await s.close()
    const outcomes: string[] = []
    const accepted: string[] = []
    let declaredCalls = 0
    const api = {
      listEvidenceDeclared: async () => [{ execution_id: 'exe_old', dispatch_id: 'dsp_rev', task_id: 'tsk_1', suggestion_ids: ['hsg_old'] }],
      // evidence 侧：Core 暂时读不到——持续被拒，整轮会一直重试。
      declaredEvidenceOf: async () => { declaredCalls++; return { ok: false, code: 'not_ready', message: '未就绪' } },
      dispatchView: async (id: string) => view(id, { mode: 'verify', coldStart: true }),
      dispatchesOf: async () => [view('dsp_x', { mode: 'execute', state: 'settled', latestExecutionId: 'exe_x' })],
      recordOutcome: async (input: { executionId: string }) => { outcomes.push(input.executionId); return {} },
      amendProposed: async () => ({}),
      reportAcceptance: async (input: { sourceAcceptanceId: string }) => { accepted.push(input.sourceAcceptanceId); return {} },
      proposeForCapability: async () => ({ dispatch_id: 'x' }),
    }
    const caps = {
      register: (d: { id: string }) => ({ ok: true, capabilityId: d.id, reportContribution: () => {} }),
      availability: (id: string) => ({ capability_id: id, state: 'absent', observed_at: 'x' }),
    }
    for (const [name, value] of Object.entries({ orkestCapabilities: caps, orkestCapabilityApi: api, orkestPolicies: { register: () => () => {} }, orkestActions: { register: () => () => {} }, orkestFacets: { upsert: async () => ({}) } })) { domain.ctx.provide(name); domain.ctx.set(name, value) }
    const fork = domain.ctx.plugin(plugin as never, {} as never) as unknown as { dispose(): Promise<void> }
    await settle() // 只够第一轮（重试间隔 2s）
    await fork.dispose()
    assert.ok(declaredCalls >= 1, '前置：evidence 侧确实被拒过')
    assert.deepEqual(outcomes, ['exe_x'], '派工侧补报 recordOutcome 不被 evidence 侧拒绝挡住')
    assert.deepEqual(accepted, ['acc_000000000000000000000001'], '验收重报不被 evidence 侧拒绝挡住')
    await domain.dispose()
  } finally { await dir.cleanup() }
})
