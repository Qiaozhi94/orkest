/**
 * F008 FR-002 / UX-001 / AC-002 —— 能力位声明与降级：
 * `stop` / `steer_followup` / `queue_followup` / `resume` / `rate_limits` / `per_turn_model` 为 false，原因可直接拼进
 * 「zcode 不支持<能力>：<原因>」（不重复前缀），停止附「只能跑到自然结束」；`approvals_active` 只由探测置位、依据本机放行面；
 * 执行器描述带 `unprompted_tool_classes` 与 `tier_exceptions.strict`（钩子警示随本机配置）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { CAPABILITY_IDS } from '@qiaozhi/orkest-contracts'

import { DECLARED, HOOK_WARNING, STATIC_REASONS } from '../src/capabilities.ts'
import { harness } from './support/harness.ts'

test('声明值与实测一致；approvals_active 不在声明里赋值', () => {
  assert.deepEqual(Object.fromEntries(CAPABILITY_IDS.map(id => [id, DECLARED[id]])), {
    resume: false, stream_events: true, approvals: true, approvals_active: false, per_turn_model: false, per_turn_effort: true,
    structured_output: true, queue_followup: false, steer_followup: false, stop: false, rate_limits: false,
  })
})

test('false 位的原因可直接拼成「zcode 不支持<能力>：<原因>」：不以「zcode 不支持」开头；停止附「只能跑到自然结束」', () => {
  for (const id of ['stop', 'steer_followup', 'queue_followup', 'resume', 'rate_limits', 'per_turn_model'] as const) {
    const reason = STATIC_REASONS[id]
    assert.ok(reason !== undefined && reason.length > 0, `${id} 缺原因`)
    assert.doesNotMatch(reason, /^zcode 不支持/u, `${id} 的原因重复了界面前缀`)
  }
  assert.match(STATIC_REASONS.stop ?? '', /^只能跑到自然结束/u)
})

test('探测：approvals_active 来自本机放行面并附原因；离线按 false 处理', async () => {
  const h = harness()
  h.runner.onSpawn = proc => {
    proc.handlers.set('workspace/readState', () => ({ modelCatalog: { available: [{ label: 'GLM-5.2', ref: { modelId: 'glm-5.2', providerId: 'bigmodel' } }] }, settings: { model: { current: { modelId: 'glm-5.2', providerId: 'bigmodel' } }, thoughtLevel: { available: [{ value: 'max' }, { value: 'nothink' }], defaultLevel: 'max' } } }))
    proc.handlers.set('usage/stats', () => ({ summary: { totalTokens: 1 } }))
  }
  const probe = await h.adapter.probe()
  assert.equal(probe.state, 'online')
  assert.equal(probe.capabilities.approvals_active, true)
  assert.match(probe.reasons.approvals_active ?? '', /低风险工具/u)
  h.runner.detection = { executorId: 'zcode', state: 'offline', reason: 'missing_binary：x', observedAt: 2 }
  const offline = await harness({ fs: { isExecutable: () => false, realpath: p => p } }).adapter.probe()
  assert.equal(offline.state, 'offline')
  assert.equal(offline.capabilities.approvals_active, false)
  assert.match(offline.reasons.approvals_active ?? '', /按 false 处理/u)
})

test('执行器描述：unprompted_tool_classes 与 tier_exceptions.strict；本机有 PermissionRequest 钩子时 strict 例外含警示', () => {
  const plain = harness().adapter.descriptor
  assert.ok((plain.unprompted_tool_classes ?? []).length > 0)
  assert.match(plain.tier_exceptions?.strict ?? '', /只读命令由 zcode 判为低风险/u)
  assert.equal((plain.tier_exceptions?.strict ?? '').includes(HOOK_WARNING), false)
  const dir = mkdtempSync(join(tmpdir(), 'orkest-zcode-home-'))
  mkdirSync(join(dir, '.zcode', 'cli'), { recursive: true })
  writeFileSync(join(dir, '.zcode', 'cli', 'config.json'), JSON.stringify({ hooks: { enabled: true, events: { PermissionRequest: [] } } }))
  const hooked = harness({ home: dir }).adapter.descriptor
  assert.ok((hooked.tier_exceptions?.strict ?? '').includes(HOOK_WARNING))
  assert.equal(hooked.protocolFamily, 'zcode_app_server')
})
