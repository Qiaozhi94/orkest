/**
 * F041 T016a / FR-009 / AC-009 —— 失败映射的保守分类（design §4「失败」，F041-DOC-013 第一步）。
 *
 * dsh ACP 把 LLM 失败报成 `session/prompt` 的 JSON-RPC 错误（实测 `-32603`、`message` =「Internal error: turn failed: <provider 文本>」，
 * run8），不是结构化失败码。保守分类：
 * - 只有文本**明确**是限流（与 dsh 自己按文本归 `RATE_LIMIT` 的措辞同口径：`429` / `rate limit`，且不是额度 / 余额类）才判
 *   `rate_limited`；能从文本里解析出恢复时刻（「retry after / try again in <时长>」或带时区的时间戳）才给 `resetsAt`——解析不出就
 *   不给（不生成观测窗口，`pause_until_quota` 按 F014 现有口径）；
 * - 认证失败、欠费、模型不存在与一切认不出的：不可重试的执行器失败（`protocol`），**原样**展示 provider 文本，不猜。
 * 真实 429 / 欠费 / 认证文本的校准在 T016b（带 key 的冒烟之后）。
 */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'

import type { ExecutorEvent } from '@qiaozhi/orkest-contracts'

import { createDshNativeAdapter, promptFailureOf } from '../src/index.ts'
import type { DshNativeAdapterHandle } from '../src/index.ts'
import { drain, waitFor } from '../../executor-acp/tests/support/fake-agent.ts'
import { ACCEPT_GATE, FakeDshRunner, dshSandbox } from './support/fake-dsh.ts'

const NOW = Date.parse('2026-11-10T08:00:00Z')
/** run8 的真实报文（脚本化 provider、无 key）。 */
const RUN8 = 'Internal error: turn failed: llm-pi-ai: no credential for provider route "fake-probe"; its profile resolves FAKE_PROBE_KEY, which is not set — store FAKE_PROBE_KEY through the credentials service (the web Models page writes it) or export it, and remove apiKeyEnv only if this provider should authenticate from pi-ai\'s own environment discovery'
const rpc = (message: string) => ({ code: -32603, message })

test('明确的限流文本 → rate_limited；provider 文本原样（去掉 dsh 的「Internal error: turn failed:」外壳）；解析不出恢复时刻就不给 resetsAt', () => {
  const plain = promptFailureOf(rpc('Internal error: turn failed: 429 Too Many Requests: Rate limit reached for requests'), NOW)
  assert.deepEqual(plain, { kind: 'error', code: 'rate_limited', message: '429 Too Many Requests: Rate limit reached for requests' })
  assert.equal(promptFailureOf(rpc('Internal error: turn failed: rate_limit_error: slow down'), NOW).code, 'rate_limited')
})

test('能解析的恢复时刻才给 resetsAt：retry after / try again in 时长、带时区的时间戳', () => {
  assert.equal(promptFailureOf(rpc('Internal error: turn failed: Rate limit exceeded, retry after 20 seconds'), NOW).resetsAt, NOW + 20_000)
  assert.equal(promptFailureOf(rpc('Internal error: turn failed: 429 rate limited. Please try again in 1.5s.'), NOW).resetsAt, NOW + 1_500)
  assert.equal(promptFailureOf(rpc('Internal error: turn failed: 429 rate limit; try again in 2 minutes'), NOW).resetsAt, NOW + 120_000)
  assert.equal(promptFailureOf(rpc('Internal error: turn failed: rate limit reached, resets at 2026-11-10T09:30:00Z'), NOW).resetsAt, Date.parse('2026-11-10T09:30:00Z'))
  assert.equal(promptFailureOf(rpc('Internal error: turn failed: rate limit reached, resets at 9:30'), NOW).resetsAt, undefined, '没有时区的钟点不猜')
  assert.equal(promptFailureOf(rpc('Internal error: turn failed: rate limit, try again later'), NOW).resetsAt, undefined)
})

test('认证失败 / 欠费 / 模型不存在 / 认不出的 → 不可重试的执行器失败（protocol），provider 文本原样；不误判限流', () => {
  for (const text of [
    '401 Unauthorized: invalid api key',
    'Insufficient Balance (402): rate limit tier exhausted, please top up',
    'You exceeded your current quota, please check your plan and billing details (429)',
    'model "deepseek-v9" not found',
    'Model 4290 is not available',
    'something odd happened',
  ]) {
    const failure = promptFailureOf(rpc(`Internal error: turn failed: ${text}`), NOW)
    assert.deepEqual(failure, { kind: 'error', code: 'protocol', message: text }, text)
  }
  assert.deepEqual(promptFailureOf(rpc(RUN8), NOW), { kind: 'error', code: 'protocol', message: RUN8.slice('Internal error: turn failed: '.length) }, 'run8 真实文本：未配凭据原样展示')
  assert.deepEqual(promptFailureOf(new Error('socket hang up'), NOW), { kind: 'error', code: 'protocol', message: 'socket hang up' })
  assert.deepEqual(promptFailureOf(rpc('Invalid params: a prompt is already in flight for this session'), NOW), { kind: 'error', code: 'protocol', message: 'Invalid params: a prompt is already in flight for this session' }, '不是 turn failed 的外壳就整段原样')
})

const box = dshSandbox()
const handles: DshNativeAdapterHandle[] = []
after(async () => { await Promise.all(handles.map(h => h.disposeProcesses())); box.cleanup() })

test('接在会话上：session/prompt 的 JSON-RPC 错误按上述分类出一条 error（不再是 protocol 包一层 JSON），本轮结束', async () => {
  for (const [text, code] of [['Internal error: turn failed: 429 Too Many Requests: rate limit, retry after 30s', 'rate_limited'], [RUN8, 'protocol']] as const) {
    const runner = new FakeDshRunner()
    const handle = createDshNativeAdapter({ runner, owner: { name: 'orkest', home: box.home }, entryInputs: { hostEntry: box.bin, env: {}, node: '/usr/bin/node' }, gate: ACCEPT_GATE, timeouts: { turnIdleMs: 30_000 } })
    handles.push(handle)
    const session = await handle.adapter.open({ executionId: 'exe_f', workspace: box.workspace, prompt: 'x' })
    const events: ExecutorEvent[] = drain(session.events)
    const proc = runner.spawns.at(-1)!.proc
    await waitFor(() => proc.requests('session/prompt').length === 1)
    proc.send({ jsonrpc: '2.0', id: proc.requests('session/prompt')[0]!.id, error: rpc(text) })
    await waitFor(() => events.some(e => e.kind === 'error'))
    const errors = events.filter(e => e.kind === 'error') as { code: string; message: string; resetsAt?: number }[]
    assert.equal(errors.length, 1)
    assert.equal(errors[0]?.code, code)
    assert.equal(errors[0]?.message, text.slice('Internal error: turn failed: '.length), 'provider 文本原样')
    if (code === 'rate_limited') assert.equal(typeof errors[0]?.resetsAt, 'number')
    await waitFor(() => events.some(e => e.kind === 'status' && e.state === 'idle'))
    await session.dispose()
  }
})
