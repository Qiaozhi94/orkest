/**
 * F007 T010 / FR-003 / UX-001 / AC-001 / AC-011 —— 能力位声明与原因：排队 / 额度 / 结构化输出为 false 且文案套模板；
 * `approvals_active` 只由探测置位。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { DECLARED, OpencodeProfile, STATIC_REASONS } from '../src/index.ts'
import { FakeRunner } from './support/fake-runner.ts'

test('声明：resume / stream_events / steer_followup / stop / approvals / per_turn_model / per_turn_effort 为 true，其余 false', () => {
  assert.deepEqual(Object.entries(DECLARED).filter(([, v]) => v).map(([k]) => k).sort(), ['approvals', 'per_turn_effort', 'per_turn_model', 'resume', 'steer_followup', 'stop', 'stream_events'])
  assert.equal(DECLARED.approvals_active, false, '探测专属位不由声明置位')
})

test('置灰文案一律「OpenCode 不支持<能力>：<原因>」，不写「后续版本开放」', () => {
  for (const id of ['queue_followup', 'rate_limits', 'structured_output'] as const) {
    assert.match(STATIC_REASONS[id] ?? '', /^OpenCode 不支持[^：]+：.+/u, id)
    assert.doesNotMatch(STATIC_REASONS[id] ?? '', /后续版本/u)
  }
})

test('探测：在线时 approvals_active 由 agent list 判据得出（--pure 注入后全部通过 → true），原因写明注入项', async () => {
  const probe = await new OpencodeProfile({ runner: new FakeRunner() }).probe()
  assert.equal(probe.state, 'online')
  assert.equal(probe.capabilities.approvals_active, true)
  assert.match(probe.reasons.approvals_active ?? '', /bash = ask/u)
  assert.equal(probe.capabilities.queue_followup, false)
})

test('探测：未登录 → 离线 not_signed_in，approvals_active false', async () => {
  const runner = new FakeRunner()
  runner.auth = '└  0 credentials'
  const probe = await new OpencodeProfile({ runner }).probe()
  assert.equal(probe.state, 'offline')
  assert.match(probe.offlineReason ?? '', /^not_signed_in/u)
  assert.equal(probe.capabilities.approvals_active, false)
})

test('F018 IR-002：描述符声明不经审批的工具类（read / grep / glob）与各档例外原因', () => {
  const { descriptor } = new OpencodeProfile({ runner: new FakeRunner() })
  assert.deepEqual(descriptor.unprompted_tool_classes, ['read', 'grep', 'glob'])
  assert.deepEqual(Object.keys(descriptor.tier_exceptions ?? {}).sort(), ['auto', 'standard', 'strict'])
  for (const text of Object.values(descriptor.tier_exceptions ?? {})) assert.match(text ?? '', /^OpenCode 的读取 \/ 搜索类工具（read \/ grep \/ glob）不经审批，红线不保护它们/u)
  for (const tier of ['standard', 'auto'] as const) assert.match(descriptor.tier_exceptions?.[tier] ?? '', /调用的实际目录在审批时拿不到，相对路径的删除一律弹卡$/u, tier)
  assert.doesNotMatch(descriptor.tier_exceptions?.strict ?? '', /相对路径/u, '严格档本就逐条来问')
})
