/**
 * F016 T027（`FR-008`, `AC-008`；design §4 `orkestPolicies`，用户裁决 DOC-001）——Evidence 登记的 `dispatch.policy`。
 *
 * `behavior === 'execute'` 且执行器不在 `COMMAND_EVIDENCE_EXECUTORS` → 拒绝（子码 `executor_no_command_evidence`）；其余放行。
 * 三个调用点（成员建议 / send 与推荐确认 / 交付前段）判定相同（policy 只看两点都有的事实）。激活即经 `orkestPolicies` 登记。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { COMMAND_EVIDENCE_EXECUTORS } from '@qiaozhi/orkest-contracts'
import type { DispatchPolicyInput, DispatchPolicyPoint } from '@qiaozhi/orkest-contracts'

import * as plugin from '../src/index.ts'
import { executePolicy } from '../src/policy.ts'
import { bootRealDomain, tempDir } from './support/real-domain.ts'

const POINTS: readonly DispatchPolicyPoint[] = ['suggestion', 'confirm', 'delivery']
const input = (point: DispatchPolicyPoint, executorId: string, behavior: DispatchPolicyInput['behavior'] = 'execute'): DispatchPolicyInput =>
  ({ point, behavior, comboRef: `${executorId}/cli-login/m/high`, executorId, taskId: 'tsk_1' })

for (const point of POINTS) {
  test(`${point}：执行派给白名单外执行器 → executor_no_command_evidence；白名单内与其它行为放行`, () => {
    assert.deepEqual(executePolicy(input(point, 'other-cli')), { ok: false, code: 'executor_no_command_evidence', text: '该执行器的命令结果暂不能取证，不能用于「执行」' })
    for (const id of COMMAND_EVIDENCE_EXECUTORS) assert.deepEqual(executePolicy(input(point, id)), { ok: true }, id)
    assert.deepEqual(executePolicy(input(point, 'other-cli', 'implement')), { ok: true })
    assert.deepEqual(executePolicy(input(point, 'other-cli', 'verify')), { ok: true })
  })
}

test('激活即经 orkestPolicies 登记这条 policy（登记的就是 executePolicy）', async () => {
  const dir = await tempDir('orkest-evidence-policy-')
  try {
    const domain = await bootRealDomain(dir.path)
    const registered: unknown[] = []
    const caps = { register: (d: { id: string }) => ({ ok: true, capabilityId: d.id, reportContribution: () => {} }) }
    const services: Record<string, unknown> = { orkestCapabilities: caps, orkestCapabilityApi: {}, orkestPolicies: { register: (f: unknown) => { registered.push(f); return () => {} } }, orkestActions: { register: () => () => {} }, orkestFacets: { upsert: async () => ({}) }, }
    for (const [name, value] of Object.entries(services)) { domain.ctx.provide(name); domain.ctx.set(name, value) }
    const fork = domain.ctx.plugin(plugin as never, {} as never) as unknown as { dispose(): Promise<void> }
    for (let i = 0; i < 200 && registered.length === 0; i++) await new Promise(r => setTimeout(r, 10))
    assert.deepEqual(registered, [executePolicy])
    await fork.dispose()
    await domain.dispose()
  } finally { await dir.cleanup() }
})
