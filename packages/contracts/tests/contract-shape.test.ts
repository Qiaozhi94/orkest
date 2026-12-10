/**
 * T003 / FR-001 / TR-003 — 契约包的结构断言：描述符词表、失败分类、服务 DTO。
 *
 * 本包是**纯契约**（架构 §3）：不得导出 `apply`、不得持有存储或默认实现。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import * as contracts from '../src/index.ts'
import {
  CAPABILITY_IDS,
  DEGRADED_FAILURE_CLASSES,
  FAILURE_CLASSES,
  PROTOCOL_FAMILIES,
  executorFailure,
} from '../src/index.ts'
import type { ExecutorDescriptor } from '../src/index.ts'

test('FR-001：描述符携带 id / owner package / 协议族 / 全部能力位', () => {
  assert.deepEqual([...PROTOCOL_FAMILIES], [
    'codex_app_server',
    'claude_stream_json',
    'dsh_native',
    'acp',
    'zcode_app_server',
  ])
  assert.equal(CAPABILITY_IDS.length, 11)
  const descriptor: ExecutorDescriptor = {
    id: 'codex',
    ownerPackage: '@qiaozhi/orkest-executor-codex',
    protocolFamily: 'codex_app_server',
    capabilities: Object.fromEntries(CAPABILITY_IDS.map(id => [id, false])) as ExecutorDescriptor['capabilities'],
  }
  assert.equal(Object.keys(descriptor.capabilities).length, CAPABILITY_IDS.length)
  assert.ok(CAPABILITY_IDS.includes('approvals_active'))
  assert.ok(CAPABILITY_IDS.includes('per_turn_model') && CAPABILITY_IDS.includes('per_turn_effort'))
})

test('TR-003：失败分类是闭集合，未分类异常落 protocol 且保留原始文本', () => {
  assert.deepEqual([...FAILURE_CLASSES], [
    'missing_binary',
    'not_signed_in',
    'rate_limited',
    'protocol',
    'process_exit',
    'user_stopped',
    'incompatible_version',
  ])
  const unclassified = executorFailure(new Error('unexpected frame: 0x1f'))
  assert.equal(unclassified.class, 'protocol')
  assert.match(unclassified.message, /unexpected frame/u, '原始文本不得被吞')
  assert.equal(unclassified.degradedSample, false)
})

test('TR-002：额度与登录失效样本标记为降级，不得计入健康基线', () => {
  assert.deepEqual([...DEGRADED_FAILURE_CLASSES], ['missing_binary', 'not_signed_in', 'rate_limited', 'incompatible_version'])
  for (const cls of DEGRADED_FAILURE_CLASSES) {
    const failure = executorFailure({ class: cls, message: 'x' })
    assert.equal(failure.degradedSample, true, `${cls} 不得计入健康基线`)
  }
  const protocol = executorFailure({ class: 'protocol', message: 'x' })
  assert.equal(protocol.degradedSample, false)
  const stopped = executorFailure({ class: 'user_stopped', message: '用户停止' })
  assert.equal(stopped.degradedSample, false)
})

test('TR-003：失败对象可序列化，且分类由入参推导而非常量赋值', () => {
  const failure = executorFailure({ class: 'rate_limited', message: 'quota exhausted', detail: { retryAfterMs: 1 } })
  assert.equal(failure.class, 'rate_limited')
  assert.deepEqual(JSON.parse(JSON.stringify(failure)), failure)
  const fromUnknown = executorFailure('boom')
  assert.equal(fromUnknown.class, 'protocol')
  assert.match(fromUnknown.message, /boom/u)
})

test('FR-009 / NFR-005：运行时信息能承载版本告警（过低不得静默）', () => {
  const info: import('../src/index.ts').AdapterRuntimeInfo = {
    executorId: 'codex',
    runtimeId: 'local',
    state: 'online',
    cliPath: '/usr/bin/codex',
    cliVersion: '0.140.0',
    versionWarning: 'codex 0.140.0 低于已验证范围 >=0.150.0：协议可能不兼容，不自动降级',
    observedAt: 1,
  }
  const round = JSON.parse(JSON.stringify(info)) as typeof info
  assert.deepEqual(round, info)
  assert.match(round.versionWarning ?? '', /低于已验证范围/u)
})

test('架构 §3：契约包是纯契约，不导出插件入口或默认实现', () => {
  assert.ok(!('apply' in contracts), '契约包不得导出 apply(ctx)')
  assert.ok(!('default' in contracts))
  for (const value of Object.values(contracts)) {
    assert.notEqual(typeof value, 'undefined')
  }
})

test('F007 IR-003：四处 optional 扩展——审批选项（含置灰原因）、工具结果状态、列表的 sealed；旧形状照常成立', () => {
  const option: contracts.ApprovalOption = { id: 'always', kind: 'allow_always', label: 'Always allow', unavailable: 'OpenCode 不支持总是允许：Orkest 需要记录每一次批准' }
  const request: contracts.ExecutorEvent = { kind: 'approval_request', requestId: 'r', approvalKind: 'command_execution', detail: {}, options: [option], at: 1, elapsedMs: 0 }
  const legacyRequest: contracts.ExecutorEvent = { kind: 'approval_request', requestId: 'r', approvalKind: 'other', detail: {}, at: 1, elapsedMs: 0 }
  const cancelled: contracts.ExecutorEvent = { kind: 'tool_result', callId: 'c', output: {}, status: 'cancelled', at: 1, elapsedMs: 0 }
  const legacyResult: contracts.ExecutorEvent = { kind: 'tool_result', callId: 'c', output: {}, at: 1, elapsedMs: 0 }
  for (const event of [request, legacyRequest, cancelled, legacyResult]) assert.ok(contracts.isExecutorEvent(event))
  assert.deepEqual(contracts.TOOL_RESULT_STATUSES, ['completed', 'failed', 'cancelled'])
  const listing: contracts.ExecutorListing = {
    descriptor: { id: 'opencode', ownerPackage: '@qiaozhi/orkest-executor-opencode', protocolFamily: 'acp' },
    capabilities: contracts.resolveCapabilities({ id: 'opencode', ownerPackage: 'x', protocolFamily: 'acp', capabilities: contracts.capabilityBits() }),
    sealed: false,
  }
  assert.equal(listing.sealed, false)
})

test('F018 IR-001 / IR-002 / IR-004 / IR-005：审批档词表、调用摘要、执行器描述的例外、start / continue / takeover 的档位；旧形状照常成立', async () => {
  assert.deepEqual([...contracts.APPROVAL_TIERS], ['strict', 'standard', 'auto'])
  assert.equal(contracts.DEFAULT_APPROVAL_TIER, 'standard')
  assert.deepEqual([...contracts.APPROVAL_CWD_SOURCES], ['reported', 'per_command', 'unknown'])

  const subject: contracts.ApprovalSubject = { tool: 'Bash', call_id: 'toolu_1', command: 'git push --force origin main', cwd: '/ws', cwd_source: 'per_command' }
  const minimal: contracts.ApprovalSubject = { tool: 'edit', paths: ['/ws/a.ts'], cwd_source: 'unknown' }
  const withSubject: contracts.ExecutorEvent = { kind: 'approval_request', requestId: 'r', approvalKind: 'command_execution', detail: {}, subject, at: 1, elapsedMs: 0 }
  const withMinimal: contracts.ExecutorEvent = { kind: 'approval_request', requestId: 'r', approvalKind: 'file_write', detail: {}, subject: minimal, at: 1, elapsedMs: 0 }
  const supplement: contracts.ExecutorEvent = { kind: 'tool_input', callId: 'toolu_1', input: { command: 'ls' }, at: 1, elapsedMs: 0 }
  for (const event of [withSubject, withMinimal, supplement]) {
    assert.ok(contracts.isExecutorEvent(event))
    assert.deepEqual(JSON.parse(JSON.stringify(event)), event, '可序列化')
  }
  // @ts-expect-error cwd_source 必填：取不到 cwd 也要写明 unknown，不得留空让消费方猜
  const noSource: contracts.ApprovalSubject = { tool: 'Bash' }
  void noSource

  const descriptor: ExecutorDescriptor = {
    id: 'zcode', ownerPackage: '@qiaozhi/orkest-executor-zcode', protocolFamily: 'zcode_app_server', capabilities: contracts.capabilityBits(),
    unprompted_tool_classes: ['read_only_shell'], tier_exceptions: { strict: '只读命令由 zcode 判为低风险，不经审批' },
  }
  const legacy: ExecutorDescriptor = { id: 'codex', ownerPackage: 'x', protocolFamily: 'codex_app_server', capabilities: contracts.capabilityBits() }
  assert.equal(descriptor.tier_exceptions?.standard, undefined, '没有例外的档不写')
  assert.equal(legacy.unprompted_tool_classes, undefined, '旧描述不带新字段照常成立')
  // @ts-expect-error tier_exceptions 的键只能是审批档
  const badTier: ExecutorDescriptor['tier_exceptions'] = { loose: 'x' }
  void badTier
  // F052 FR-011：不支持的档与原因（与 tier_exceptions / process_bound_tiers 分开），旧描述不带照常成立。
  const native: ExecutorDescriptor = {
    id: 'dsh-native', ownerPackage: '@qiaozhi/orkest-executor-dsh-native', protocolFamily: 'dsh_native', capabilities: contracts.capabilityBits(),
    unsupported_tiers: ['strict'], unsupported_tier_reasons: { strict: '严格档依赖的 hook 插件已被 dsh 挪进 experimental' },
  }
  assert.deepEqual([native.unsupported_tiers, legacy.unsupported_tiers, legacy.unsupported_tier_reasons], [['strict'], undefined, undefined])
  // @ts-expect-error unsupported_tiers 只能是审批档
  const badUnsupported: ExecutorDescriptor['unsupported_tiers'] = ['loose']
  void badUnsupported

  const start: contracts.StartExecutionRequest = { executorId: 'codex', workspace: '/ws', prompt: 'p', approvalTier: 'strict' }
  const cont: contracts.ContinueExecutionRequest = { sessionId: 's', prompt: 'p', approvalTier: 'auto' }
  const legacyStart: contracts.StartExecutionRequest = { executorId: 'codex', workspace: '/ws', prompt: 'p' }
  assert.deepEqual([start.approvalTier, cont.approvalTier, legacyStart.approvalTier], ['strict', 'auto', undefined])

  const seen: unknown[][] = []
  const takeover: contracts.ExecutorService['takeover'] = async (...args) => { seen.push(args) }
  await takeover('ses_1', { approvalTier: 'strict' })
  await takeover('ses_2')
  assert.deepEqual(seen, [['ses_1', { approvalTier: 'strict' }], ['ses_2']], 'takeover 的 opts 可选：对账 / 探测接管不带')
  // 只收一个参数的旧实现仍可赋给新签名（executor-shared 的透传由 T015 补上）。
  const legacyTakeover: contracts.ExecutorService['takeover'] = async (_sessionId: string) => {}
  void legacyTakeover
})
