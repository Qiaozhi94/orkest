/**
 * F008 TR-002 / AC-011 / design §7 失败码表（闭集合，不新增分类）：
 * `-32022` → protocol；找不到 shim → missing_binary（`carrier.test.ts`）；模型目录为空 → not_signed_in（`probe.test.ts`）；
 * 单轮空闲超时与被外部杀死 → process_exit（文案区分）；`turn.failed` 限流 / 额度 → rate_limited（不给重置时间），其它 → protocol；
 * provider 请求头（`-32031` 非运行时模型）→ protocol「Orkest 不支持该 provider 形态」；版本低于下限 → incompatible_version。
 * 任何路径都不产生 user_stopped，文案不出现「已停止」。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { FAILURE_CLASSES } from '@qiaozhi/orkest-contracts'

import { launchFailure } from '../src/adapter.ts'
import { idleTimeoutMessage, processExitMessage, rpcFailureOf, turnFailureOf } from '../src/failures.ts'
import { ZcodeRpcError } from '../src/transport.ts'
import { harness, openReady } from './support/harness.ts'

test('-32022（偏好应答超时）→ protocol 并附原文', () => {
  const f = rpcFailureOf(new ZcodeRpcError('session/create', { code: -32022, message: 'Client request timed out' }))
  assert.equal(f.code, 'protocol')
  assert.match(f.message, /运行时偏好应答超时（-32022）.*Client request timed out/u)
})

test('-32031：运行时模型不可用 → protocol + fatal（结束进程）；要 provider 请求头 → protocol「不支持该 provider 形态」', () => {
  const model = rpcFailureOf(new ZcodeRpcError('session/send', { code: -32031, message: '历史任务使用的模型已不可用', data: { code: 'ZCODE_RUNTIME_MODEL_UNAVAILABLE' } }))
  assert.deepEqual([model.code, model.fatal], ['protocol', true])
  const headers = rpcFailureOf(new ZcodeRpcError('session/send', { code: -32031, message: 'x', data: { code: 'OTHER' } }))
  assert.equal(headers.code, 'protocol')
  assert.match(headers.message, /provider 请求头，Orkest 不支持该 provider 形态/u)
  assert.equal(headers.fatal, undefined)
})

test('turn.failed：限流 / 额度耗尽 → rate_limited（不给重置时间）；其它 → protocol 附 error 与 turnPhase', () => {
  for (const error of [{ code: '1302', message: '并发数过高' }, { message: 'insufficient_quota' }, { kind: 'rate_limit', message: 'x' }, { status: 429 }]) {
    const f = turnFailureOf({ error, turnPhase: 'awaiting_model_response' })
    assert.equal(f.code, 'rate_limited', JSON.stringify(error))
    assert.match(f.message, /额度不可读，不给重置时间/u)
  }
  const other = turnFailureOf({ error: { message: 'tool crashed' }, turnPhase: 'executing_tools' })
  assert.equal(other.code, 'protocol')
  assert.match(other.message, /阶段 executing_tools.*tool crashed/u)
  // F008-CODE-004 反例：工具阶段文本里的「频率」「1310」「quota」不是限流；模型阶段数字只在正文里也不算，码只认结构化字段。
  for (const [error, turnPhase] of [
    [{ message: 'grep 输出：采样频率 1310Hz，quota.txt 不存在' }, 'executing_tools'],
    [{ type: 'tool_execution_failed', message: 'rate limit 只是被读文件里的一行字' }, 'aggregating_results'],
    [{ message: '第 1310 行解析失败，HTTP 429 只出现在被测代码的字符串里' }, 'streaming'],
    [{ code: 'ENOENT', message: 'quota.json 缺失' }, undefined],
  ] as const) {
    assert.equal(turnFailureOf({ error, ...(turnPhase === undefined ? {} : { turnPhase }) }).code, 'protocol', JSON.stringify(error))
  }
  // 结构化码在一层 cause / data 里同样识别。
  assert.equal(turnFailureOf({ error: { message: 'provider error', cause: { code: 1305 } }, turnPhase: 'awaiting_model_response' }).code, 'rate_limited')
  assert.equal(turnFailureOf({ error: { message: 'x', data: { status: 429 } }, turnPhase: 'executing_tools' }).code, 'rate_limited')
})

/**
 * F008-CODE-017：运行时真实形状。出处 zcode-app-cli 3.11.2 `vendor/zcode.cjs`——`TurnError` 的 error 为
 * `{ type: code ?? coreError.type, …mR(coreError), stack }`，限流 `type` 为 `model_rate_limited`（`ModelRateLimited`），provider 归因在
 * `attribution.providerCode`；`turnPhase` 取轮次状态机阶段（`idle / processing_input / awaiting_model_response / streaming / scheduling_tools /
 * executing_tools / aggregating_results / awaiting_permission / completing / error`），没有 `model`。
 */
test('turn.failed 运行时形状：model_rate_limited、attribution.providerCode 1302 → rate_limited（awaiting_model_response / streaming 两个阶段）', () => {
  const runtime = (overrides: Record<string, unknown> = {}) => ({ type: 'model_rate_limited', code: 'model_rate_limited', message: 'Rate limit reached for requests', attribution: { providerCode: '1302', providerId: 'bigmodel' }, ...overrides })
  for (const turnPhase of ['awaiting_model_response', 'streaming']) {
    assert.equal(turnFailureOf({ error: runtime(), turnPhase }).code, 'rate_limited', `阶段 ${turnPhase}：type 命中`)
    // 只有 provider 归因码（type 是泛化的 model_request_failed、正文不提限流）同样判出。
    assert.equal(turnFailureOf({ error: runtime({ type: 'model_request_failed', code: undefined, message: 'request failed' }), turnPhase }).code, 'rate_limited', `阶段 ${turnPhase}：providerCode 命中`)
    // 只有正文（模型阶段的 provider 文案）同样判出。
    assert.equal(turnFailureOf({ error: { type: 'model_request_failed', message: '您的账户已达到速率限制 rate limit' }, turnPhase }).code, 'rate_limited', `阶段 ${turnPhase}：正文命中`)
  }
  // 只有类型：正文中性、无归因，且落在工具阶段（文本门不生效）——type 是运行时自己的分类，照样判出。
  assert.equal(turnFailureOf({ error: { type: 'model_rate_limited', message: 'request failed' }, turnPhase: 'executing_tools' }).code, 'rate_limited')
  // 归因 HTTP 429 也算。
  assert.equal(turnFailureOf({ error: { type: 'model_request_failed', message: 'x', attribution: { statusCode: 429 } }, turnPhase: 'streaming' }).code, 'rate_limited')
  // 非限流的模型错误照旧 protocol。
  assert.equal(turnFailureOf({ error: { type: 'model_context_exceeded', message: 'context too long', attribution: { providerCode: '1261' } }, turnPhase: 'awaiting_model_response' }).code, 'protocol')
})

test('process_exit 两种文案：超时回收与意外退出可区分；都不出现「已停止」', () => {
  assert.match(idleTimeoutMessage(900_000), /单轮 15 分钟无任何事件，已回收进程；这是超时失败，不是停止/u)
  assert.match(processExitMessage('exit code null'), /意外退出/u)
  for (const text of [idleTimeoutMessage(900_000), processExitMessage('x')]) assert.doesNotMatch(text, /已停止/u)
})

test('被外部杀死（轮中）→ process_exit「意外退出」，附退出状态', async () => {
  const h = harness()
  const { proc, seen } = await openReady(h, { prompt: 'x' })
  proc.kill(137)
  await seen.waitFor(events => events.some(e => e.kind === 'status' && e.state === 'exited'))
  const error = seen.events.find(e => e.kind === 'error')
  assert.ok(error?.kind === 'error')
  assert.equal(error.code, 'process_exit')
  assert.match(error.message, /意外退出（exit code 137）/u)
})

test('turn.failed 经会话结算：error（分类）+ idle，不发 turn_completed', async () => {
  const h = harness()
  const { proc, session, seen } = await openReady(h, { prompt: 'x' })
  proc.event('turn.failed', { error: { message: 'insufficient_quota' }, turnPhase: 'model' })
  await seen.waitFor(events => events.some(e => e.kind === 'status' && e.state === 'idle'))
  assert.deepEqual(seen.kinds().slice(-2), ['error', 'status:idle'])
  assert.equal(seen.events.some(e => e.kind === 'turn_completed'), false)
  assert.equal((seen.events.find(e => e.kind === 'error') as { code: string }).code, 'rate_limited')
  await session.dispose()
})

test('provider 请求头：反向请求回 -32601 后本轮失败 → protocol，原因写明不支持该 provider 形态', async () => {
  const h = harness()
  const { proc, session, seen } = await openReady(h, { prompt: 'x' })
  const reply = await proc.reverse('interaction/requestProviderRuntimeHeaders', { requestId: 'h1' })
  assert.equal(reply.error?.code, -32601)
  proc.event('turn.failed', { error: { message: 'headers unavailable' }, turnPhase: 'model' })
  await seen.waitFor(events => events.some(e => e.kind === 'error'))
  const error = seen.events.find(e => e.kind === 'error')
  assert.ok(error?.kind === 'error')
  assert.equal(error.code, 'protocol')
  assert.match(error.message, /provider 请求头，Orkest 不支持该 provider 形态/u)
  await session.dispose()
})

test('版本低于已验证下限 → incompatible_version；高于范围只告警（照常拉起）', () => {
  const low = launchFailure({ executorId: 'zcode', state: 'online', path: '/s', version: '3.10.0', observedAt: 1 })
  assert.equal(low?.code, 'incompatible_version')
  assert.equal(launchFailure({ executorId: 'zcode', state: 'online', path: '/s', version: '3.11.2-22', observedAt: 1 }), undefined)
  assert.equal(launchFailure({ executorId: 'zcode', state: 'online', path: '/s', version: '3.12.5', versionWarning: 'w', observedAt: 1 }), undefined)
})

test('所有分类都在闭集合内，不产生 user_stopped', () => {
  const produced = [rpcFailureOf(new Error('x')).code, turnFailureOf({}).code, turnFailureOf({ error: '1302' }).code]
  for (const code of produced) assert.ok((FAILURE_CLASSES as readonly string[]).includes(code))
  assert.ok(!produced.includes('user_stopped'))
})
