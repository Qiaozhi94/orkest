/**
 * F035 T014（FR-006 / AC-007）：dsh 原生协调载体发给 `llm.stream` 的输入消息只有 `role` 与 `content`，与 0.2.1
 * `RequestUserInput`（`llm/src/types.ts:487`）一致。0.1.6 时带的 `id` 与 `source: { kind: 'plugin' }`——0.2.1 的
 * `MessageSource` 已无 `plugin`，多带的字段由上游怎样处理不受 Orkest 控制，所以这里锁死形状。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { RECOMMEND_TOOL } from '../src/coordinator-call.ts'
import { nativeCarrierOf } from '../src/llm-carrier.ts'
import type { LlmLike } from '../src/llm-carrier.ts'

test('推荐请求的消息只有 role 与 content；content 是一段文本', async () => {
  const seen: Parameters<LlmLike['stream']>[0][] = []
  const llm: LlmLike = {
    listProviders: () => [{ id: 'deepseek' }],
    listModels: async () => [{ id: 'deepseek-v4' }],
    stream: options => { seen.push(options); return (async function* () { yield { type: 'finish', reason: { kind: 'stop' } } as never })() },
  }
  const carrier = nativeCarrierOf({ llm: () => llm, defaultModel: () => undefined })
  await carrier.recommend({ route: { provider: 'deepseek', model: 'deepseek-v4' }, system: 's', prompt: '下一步怎么走', tool: RECOMMEND_TOOL, signal: new AbortController().signal })
  assert.equal(seen.length, 1)
  const messages = seen[0]!.messages
  assert.equal(messages.length, 1)
  assert.deepEqual(Object.keys(messages[0]!).sort(), ['content', 'role'])
  assert.deepEqual(messages[0], { role: 'user', content: [{ type: 'text', text: '下一步怎么走' }] })
})

// F041 T009b（用户 2026-11-10 追加）：协调载体带深度——深度作为 dsh `GenerateOptions.reasoningEffort`（dsh 0.2.1
// `packages/llm/llm/src/types.ts` 的 `GenerateOptions`）传给 `llm.stream`；缺省路由带上 `agentDefaultModel.currentSelection()` 的
// `reasoningEffort`；没有深度时不带该字段（provider 缺省，行为不变）。
function recorder() {
  const seen: Parameters<LlmLike['stream']>[0][] = []
  const llm: LlmLike = {
    listProviders: () => [{ id: 'opendesign-go' }],
    listModels: async () => [{ id: 'deepseek-v4.1-flash' }],
    stream: options => { seen.push(options); return (async function* () { yield { type: 'finish', reason: { kind: 'stop' } } as never })() },
  }
  return { seen, llm }
}

test('T009b：路由带深度 → stream 收到 reasoningEffort；不带深度 → 不带该字段', async () => {
  const { seen, llm } = recorder()
  const carrier = nativeCarrierOf({ llm: () => llm, defaultModel: () => undefined })
  const signal = new AbortController().signal
  await carrier.recommend({ route: { provider: 'opendesign-go', model: 'deepseek-v4.1-flash', effort: 'max' }, system: 's', prompt: 'p', tool: RECOMMEND_TOOL, signal })
  await carrier.recommend({ route: { provider: 'opendesign-go', model: 'deepseek-v4.1-flash' }, system: 's', prompt: 'p', tool: RECOMMEND_TOOL, signal })
  assert.equal(seen[0]?.reasoningEffort, 'max')
  assert.equal('reasoningEffort' in (seen[1] ?? {}), false, '没有深度：不带 reasoningEffort（provider 缺省）')
})

test('T009b：缺省路由带上 agentDefaultModel 选择里的 reasoningEffort；选择里没有就不带', async () => {
  const { llm } = recorder()
  const withEffort = nativeCarrierOf({ llm: () => llm, defaultModel: () => ({ currentSelection: () => ({ provider: 'opendesign-go', model: 'deepseek-v4.1-flash', reasoningEffort: 'max' }) }) })
  assert.deepEqual(await withEffort.defaultRoute(), { provider: 'opendesign-go', model: 'deepseek-v4.1-flash', effort: 'max' })
  const plain = nativeCarrierOf({ llm: () => llm, defaultModel: () => ({ currentSelection: () => ({ provider: 'opendesign-go', model: 'deepseek-v4.1-flash' }) }) })
  assert.deepEqual(await plain.defaultRoute(), { provider: 'opendesign-go', model: 'deepseek-v4.1-flash' })
})
