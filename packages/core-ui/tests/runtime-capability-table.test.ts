/**
 * F014 T021（spec FR-005 / AC-003）：能力位表——11 位全在、顺序等于 `CAPABILITY_IDS`；三态与来源；`approvals` / `approvals_active` 同行两格；不一致提示；原因过滤内部编号。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { CAPABILITY_IDS } from '@qiaozhi/orkest-contracts'
import type { RuntimeCapability } from '@qiaozhi/orkest-core-service/types'

import { approvalsBypassedOf, capabilityRowsOf, CAP_UNPROBED_TEXT, mismatchesOf, NATIVE_CAPABILITIES, unprobedCountOf } from '../src/client/views/runtime/runtime-model.ts'

const table = (patch: Partial<Record<string, Partial<RuntimeCapability>>> = {}): readonly RuntimeCapability[] => CAPABILITY_IDS.map(id => ({ id, value: true, source: 'probed', reason: `${id} 成立`, ...patch[id] }))

test('穷尽：10 行、合计 11 格，顺序等于 CAPABILITY_IDS（approvals_active 挂在 approvals 同行）', () => {
  const rows = capabilityRowsOf(table())
  assert.equal(rows.length, 10)
  assert.deepEqual(rows.flatMap(r => [r.id, ...(r.active === undefined ? [] : [r.active.id])]), [...CAPABILITY_IDS])
})

test('✓ / ✗（带原因）/ ?（写事实，不写「不支持」）与 声明 / 探测 / 未知 各一例', () => {
  const rows = capabilityRowsOf(table({
    stop: { value: false, source: 'probed', reason: '上游不支持中断（F008 探针 Q3）' },
    resume: { value: true, source: 'declared' },
    steer_followup: { value: 'unknown', source: 'unknown', reason: '只能由运行时探测得出：approvals=true 不构成依据' },
  }))
  const of = (id: string) => rows.find(r => r.id === id)!
  assert.deepEqual([of('stop').mark, of('stop').source, of('stop').reason], ['✗', '探测', '上游不支持中断'])
  assert.deepEqual([of('resume').mark, of('resume').source], ['✓', '声明'])
  assert.deepEqual([of('steer_followup').mark, of('steer_followup').source, of('steer_followup').reason], ['?', '未知', CAP_UNPROBED_TEXT])
  assert.doesNotMatch(of('steer_followup').reason, /approvals=|不支持/u, 'UX-003：不出现内部字段名，? 不按不支持写')
})

test('approvals ✓ 而 approvals_active ✗：同行第二格 + 本机不经审批', () => {
  const t = table({ approvals_active: { value: false, reason: '本机放行了全部工具' } })
  const row = capabilityRowsOf(t).find(r => r.id === 'approvals')!
  assert.deepEqual([row.mark, row.active?.mark, row.active?.reason], ['✓', '✗', '本机放行了全部工具'])
  assert.equal(approvalsBypassedOf(t), true)
  assert.equal(approvalsBypassedOf(table()), false)
})

test('声明与探测不一致：列出位与原因；未探测计数', () => {
  const t = table({ rate_limits: { value: false, mismatch: true, reason: '声明 true，探测 false：额度端点不可达' }, stop: { value: 'unknown', source: 'unknown' } })
  assert.deepEqual(mismatchesOf(t), ['额度读取 声明 ✓ · 探测 ✗——声明 true，探测 false：额度端点不可达'])
  assert.equal(unprobedCountOf(t), 1)
})

test('合并时拼的「声明 x，探测 y（以探测为准）：」前缀不进界面（UX-003）；dsh 原生 11 位穷尽、都带原因', () => {
  const t = table({ rate_limits: { value: false, mismatch: true, reason: '声明 true，探测 false（以探测为准）：额度端点不可达' } })
  assert.deepEqual(mismatchesOf(t), ['额度读取 声明 ✓ · 探测 ✗——额度端点不可达'])
  assert.equal(capabilityRowsOf(t).find(r => r.id === 'rate_limits')?.reason, '额度端点不可达')
  assert.deepEqual(NATIVE_CAPABILITIES.map(c => c.id), [...CAPABILITY_IDS])
  assert.ok(NATIVE_CAPABILITIES.every(c => (c.reason ?? '') !== '' && c.value !== 'unknown'))
  assert.deepEqual(NATIVE_CAPABILITIES.filter(c => c.value === true).map(c => c.id), ['per_turn_model', 'structured_output', 'stop'])
})
