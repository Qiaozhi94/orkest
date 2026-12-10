/**
 * T004 / FR-001 / AC-003 / AC-013 — 能力合并：声明值 × 探测值。
 *
 * 两条硬要求：
 * - 探测结果覆盖声明值，不一致时**两个值都保留**并给出可读原因；
 * - `approvals_active` **只能**由探测得出，不得由 `approvals` 推出（R-001 §6.5）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { CAPABILITY_IDS, resolveCapabilities } from '../src/index.ts'
import type { AdapterProbe, ExecutorDescriptor } from '../src/index.ts'

function descriptor(capabilities: Partial<Record<(typeof CAPABILITY_IDS)[number], boolean>>): ExecutorDescriptor {
  const bits = Object.fromEntries(CAPABILITY_IDS.map(id => [id, capabilities[id] ?? false]))
  return {
    id: 'codex',
    ownerPackage: '@qiaozhi/orkest-executor-codex',
    protocolFamily: 'codex_app_server',
    capabilities: bits as ExecutorDescriptor['capabilities'],
  }
}

function probe(overrides: Partial<AdapterProbe> = {}): AdapterProbe {
  return {
    executorId: 'codex',
    state: 'online',
    observedAt: 1_700_000_000_000,
    capabilities: {},
    reasons: {},
    ...overrides,
  }
}

test('AC-003：声明与探测不一致时，以探测为准且两值并存', () => {
  const resolved = resolveCapabilities(descriptor({ queue_followup: true, steer_followup: true }), probe({
    capabilities: { queue_followup: false, steer_followup: true },
    reasons: { queue_followup: 'app-server 无入队方法（只有 turn/steer）' },
  }))
  assert.equal(resolved.bits.queue_followup, false, '探测值必须覆盖声明值')
  assert.deepEqual([...resolved.mismatches], ['queue_followup'])
  const detail = resolved.details.find(d => d.id === 'queue_followup')
  assert.ok(detail)
  assert.equal(detail.declared, true)
  assert.equal(detail.probed, false)
  assert.equal(detail.effective, false)
  assert.equal(detail.source, 'probe')
  assert.match(detail.reason, /入队/u, '不一致必须带可读原因')
})

test('AC-013：approvals_active 不得由 approvals 推出', () => {
  const resolved = resolveCapabilities(descriptor({ approvals: true }), probe({
    capabilities: { approvals: true },
    reasons: { approvals: '协议支持 requestApproval' },
  }))
  const active = resolved.details.find(d => d.id === 'approvals_active')
  assert.ok(active)
  assert.equal(active.declared, false, '声明里不许出现 approvals_active=true')
  assert.equal(active.probed, undefined, '未探测即未探测')
  assert.equal(active.effective, false)
  assert.equal(active.source, 'probe')
  assert.match(active.reason, /探测/u)
})

test('AC-013：协议支持但本机不产生审批请求时，approvals_active 为 false 且原因可读', () => {
  const resolved = resolveCapabilities(descriptor({ approvals: true }), probe({
    capabilities: { approvals: true, approvals_active: false },
    reasons: {
      approvals_active: '本机 ~/.claude/settings.json 的 permissions.allow 命中 Bash(ls:*)：该工具不经审批',
    },
  }))
  assert.equal(resolved.bits.approvals, true)
  assert.equal(resolved.bits.approvals_active, false)
  const detail = resolved.details.find(d => d.id === 'approvals_active')
  assert.ok(detail)
  assert.equal(detail.source, 'probe')
  assert.match(detail.reason, /permissions\.allow/u, '必须指出是哪条本机配置造成')
})

test('F014 FR-005：探测专属位探测出结论不算「声明与探测不一致」', () => {
  const resolved = resolveCapabilities(descriptor({ approvals: true, approvals_active: false }), probe({
    capabilities: { approvals: true, approvals_active: true },
    reasons: { approvals_active: '审批请求可用' },
  }))
  const active = resolved.details.find(d => d.id === 'approvals_active')
  assert.ok(active)
  assert.equal(active.effective, true)
  assert.equal(active.declared, false, '声明原值保留')
  assert.equal(active.mismatch, false)
  assert.equal(active.reason, '审批请求可用', '原因不带「声明 false，探测 true」')
  assert.deepEqual([...resolved.mismatches], [])
})

test('AC-013：探测到 approvals_active 为 true 时以探测为准', () => {
  const resolved = resolveCapabilities(descriptor({ approvals: true }), probe({
    capabilities: { approvals: true, approvals_active: true },
    reasons: { approvals_active: '以 --permission-prompt-tool stdio 启动，审批请求可用' },
  }))
  assert.equal(resolved.bits.approvals_active, true)
})

test('AC-003：离线适配器保留声明值但标注来源为声明，并说明原因', () => {
  const resolved = resolveCapabilities(
    descriptor({ resume: true, stream_events: true }),
    probe({ state: 'offline', offlineReason: 'codex CLI 未找到', capabilities: {} }),
  )
  assert.equal(resolved.bits.resume, true, '离线时退回声明值，不误报能力消失')
  const detail = resolved.details.find(d => d.id === 'resume')
  assert.ok(detail)
  assert.equal(detail.source, 'declaration')
  assert.match(detail.reason, /未找到/u)
  assert.equal(resolved.state, 'offline')
})

test('AC-003：每个能力位都必须有明细，未声明未探测的位落 false 且可读', () => {
  const resolved = resolveCapabilities(descriptor({}), probe())
  assert.equal(resolved.details.length, CAPABILITY_IDS.length)
  for (const detail of resolved.details) {
    assert.equal(detail.effective, false)
    assert.ok(detail.reason.length > 0, `${detail.id} 必须给出原因`)
  }
  assert.deepEqual(Object.keys(resolved.bits).sort(), [...CAPABILITY_IDS].sort())
})

test('AC-003：合并结果可序列化（远程 runner 预留）', () => {
  const resolved = resolveCapabilities(descriptor({ stop: true }), probe({ capabilities: { stop: true } }))
  const round = JSON.parse(JSON.stringify(resolved)) as typeof resolved
  assert.deepEqual(round, resolved)
  assert.equal(typeof (resolved as unknown as { resolve?: unknown }).resolve, 'undefined')
})
