/**
 * F014 T016（spec FR-016）——Claude result 帧的 `modelUsage.<model>.contextWindow`（spikes/skill-scope 实录形态）→ `turn_completed.context`：
 * 占用 = 本轮最后一条主线 assistant 帧的 input + cacheRead + cacheCreation（F014-CODE-001：`modelUsage` 按 API 调用累加，不是当前上下文）；窗口取该模型的 contextWindow；没有 assistant 帧或窗口时不带。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { handleClaudeFrame } from '../src/frames.ts'
import type { TurnLimitState } from '../src/frames.ts'
import type { ClaudeFrame } from '../src/types.ts'

const WINDOWS = { 'claude-opus-5': { inputTokens: 90_000, cacheReadInputTokens: 900_000, cacheCreationInputTokens: 9_000, contextWindow: 1_000_000 }, 'claude-haiku': { inputTokens: 500, contextWindow: 200_000 } }
const assistant = (usage: Record<string, number>, extra: Record<string, unknown> = {}): ClaudeFrame => ({ type: 'assistant', message: { role: 'assistant', model: 'claude-opus-5', content: [], usage }, ...extra }) as ClaudeFrame
const result = (extra: Record<string, unknown> = {}): ClaudeFrame => ({ type: 'result', subtype: 'success', is_error: false, result: 'ok', usage: { input_tokens: 2, output_tokens: 4 }, modelUsage: WINDOWS, ...extra }) as ClaudeFrame

/** 把一串帧过真实的帧处理，取 `turn_completed` 的占用。 */
function contextsOf(frames: readonly ClaudeFrame[]): unknown[] {
  const turn: TurnLimitState = { rateLimitRejected: false }
  const out: unknown[] = []
  const effects = { observeSessionId() {}, turnEnded() {}, approvalPending() {}, emit(d: { kind: string; context?: unknown }) { if (d.kind === 'turn_completed') out.push(d.context) } }
  for (const frame of frames) handleClaudeFrame(frame, effects as never, turn)
  return out
}

test('多步轮次：取最后一次 API 调用，不累加 modelUsage（真实 CLI：4 次调用累计值是当前上下文的 5 倍）', () => {
  const frames = [
    assistant({ input_tokens: 1, cache_read_input_tokens: 26_000, cache_creation_input_tokens: 0 }),
    assistant({ input_tokens: 1, cache_read_input_tokens: 26_500, cache_creation_input_tokens: 0 }),
    assistant({ input_tokens: 2, cache_read_input_tokens: 27_000, cache_creation_input_tokens: 100 }),
    result(),
  ]
  assert.deepEqual(contextsOf(frames), [{ used: 27_102, window: 1_000_000 }])
})

test('子代理的 assistant 帧不算主线上下文', () => {
  const frames = [
    assistant({ input_tokens: 1, cache_read_input_tokens: 30_000 }),
    assistant({ input_tokens: 9, cache_read_input_tokens: 800_000 }, { parent_tool_use_id: 'toolu_1', message: { role: 'assistant', model: 'claude-haiku', content: [], usage: { input_tokens: 9, cache_read_input_tokens: 800_000 } } }),
    result(),
  ]
  assert.deepEqual(contextsOf(frames), [{ used: 30_001, window: 1_000_000 }])
})

test('窗口取本轮模型的（别的模型窗口更小也不用它）；键带后缀时按子串认', () => {
  assert.deepEqual(contextsOf([assistant({ input_tokens: 5 }), result()]), [{ used: 5, window: 1_000_000 }])
  const suffixed = { 'claude-opus-5[1m]': { contextWindow: 1_000_000 }, 'claude-haiku': { contextWindow: 200_000 } }
  assert.deepEqual(contextsOf([assistant({ input_tokens: 5 }), result({ modelUsage: suffixed })]), [{ used: 5, window: 1_000_000 }])
})

test('轮次之间清零：下一轮没有 assistant 帧时不沿用上一轮', () => {
  assert.deepEqual(contextsOf([assistant({ input_tokens: 5 }), result(), result()]), [{ used: 5, window: 1_000_000 }, undefined])
})

test('没有 assistant 用量 / 没有 modelUsage / 没有窗口 → 不带 context（不估算）', () => {
  assert.deepEqual(contextsOf([result()]), [undefined])
  assert.deepEqual(contextsOf([assistant({ input_tokens: 5 }), result({ modelUsage: undefined })]), [undefined])
  assert.deepEqual(contextsOf([assistant({ input_tokens: 5 }), result({ modelUsage: { m: { inputTokens: 1 } } })]), [undefined])
})

test('F014-CODE-021：模型名对不上 modelUsage 的任何键 → 不带 context（不拿别的模型的窗口估算）', () => {
  assert.deepEqual(contextsOf([assistant({ input_tokens: 5 }), result({ modelUsage: { 'other-model': { contextWindow: 200_000 } } })]), [undefined])
})
