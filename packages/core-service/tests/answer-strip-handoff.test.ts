/**
 * F040 T028 / FR-011 / AC-015 —— 回答投影剔除末尾交接块：只对 `host_tools_channel = text_block` 的执行、只剔合格且位于末尾的
 * 最后一个块（与适配器解析同一实现）；工具通道的执行、停止的轮次（未解析）、不合格的块都原样展示；会话日志不改。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { SessionEventMapper } from '../../executor-shared/src/mapping.ts'
import { HANDOFF_BLOCK_CLOSE, HANDOFF_BLOCK_OPEN } from '@qiaozhi/orkest-contracts'
import type { ExecutorEvent } from '@qiaozhi/orkest-contracts'

import { readExecutionAnswer } from '../src/logic.ts'
import { coreFixture } from './support/core.ts'

const at = (ms = 0) => ({ at: 1_790_000_000_000 + ms, elapsedMs: ms })
const BLOCK = `${HANDOFF_BLOCK_OPEN}{"action":"done","reason":"已完成"}${HANDOFF_BLOCK_CLOSE}`
const BAD = `${HANDOFF_BLOCK_OPEN}{"action":"later","reason":"x"}${HANDOFF_BLOCK_CLOSE}`

function log(text: string, end: 'completed' | 'stopped' = 'completed'): unknown[] {
  const mapper = new SessionEventMapper({ sessionId: 's1', executorId: 'opencode', model: 'm' })
  const out: unknown[] = []
  const push = (evs: readonly { type: string; data: unknown }[]) => { for (const e of evs) out.push({ type: e.type, seq: out.length, time: 0, data: e.data }) }
  push(mapper.beginTurn('@opencode 做', { rpcId: 'exe_1' }))
  push(mapper.push({ kind: 'text', delta: text, ...at(1) } as ExecutorEvent))
  push(mapper.push((end === 'completed' ? { kind: 'turn_completed', ...at(2) } : { kind: 'status', state: 'stopped', ...at(2) }) as ExecutorEvent))
  return out
}

/** 适配器在该轮给出的结论（F040-CODE-006：Core 只依据它）；缺省按合格 / 不合格 / 没有块自动对应，`null` = 没有结论（旧执行）。 */
type Verdict = { verdict: 'accepted' } | { verdict: 'rejected'; reason: string } | { verdict: 'none' } | null

async function answerOf(text: string, channel: 'text_block' | undefined, end: 'completed' | 'stopped' = 'completed', verdict: Verdict = null) {
  const f = await coreFixture()
  try {
    await f.store.put('executions', {
      execution_id: 'exe_1', dispatch_id: 'dsp_1', sequence: 1, executor_id: 'opencode', runtime_id: 'local', executor_session_id: 'opencode:s1',
      observed_state: end === 'completed' ? 'completed' : 'stopped', cold_start: true, last_observed_at: f.now(), ...(channel === undefined ? {} : { host_tools_channel: channel }),
      ...(verdict === null ? {} : { handoff_block_verdict: verdict.verdict, ...(verdict.verdict === 'rejected' ? { handoff_block_reason: verdict.reason } : {}) }),
    })
    const events = log(text, end)
    const answer = await readExecutionAnswer({ store: f.store, readSessionEvents: async () => events }, 'exe_1')
    return { answer, logText: JSON.stringify(events) }
  } finally { await f.close() }
}

test('F040 T028：文本通道的执行 → 完整回答剔除末尾合格交接块；会话日志保留原文', async () => {
  const { answer, logText } = await answerOf(`改好了。\n\n${BLOCK}\n`, 'text_block', 'completed', { verdict: 'accepted' })
  assert.equal(answer.kind === 'complete' ? answer.text : '', '改好了。')
  assert.ok(logText.includes('orkest-handoff'), '日志原文不动')
})

test('F040 T028：工具通道的执行（1.x / 其它执行器）→ 同样的文本原样展示', async () => {
  const { answer } = await answerOf(`改好了。\n${BLOCK}`, undefined)
  assert.equal(answer.kind === 'complete' ? answer.text : '', `改好了。\n${BLOCK}`)
})

test('F040 T028：不合格的块 → 原样展示（没有被采纳，用户看得见）', async () => {
  const { answer } = await answerOf(`改好了。\n${BAD}`, 'text_block', 'completed', { verdict: 'rejected', reason: '交接块不合格：action 不在可选值（next / done）里' })
  assert.equal(answer.kind === 'complete' ? answer.text : '', `改好了。\n${BAD}`)
})

test('F040 T028：停止的轮次（适配器不解析）→ 已产出部分原样', async () => {
  const { answer } = await answerOf(`写到一半\n${BLOCK}`, 'text_block', 'stopped')
  assert.equal(answer.kind === 'stopped' ? answer.partial : '', `写到一半\n${BLOCK}`)
})

test('F040 T032：文本通道、块不合格（不在末尾 / 字段不对）→ 完整回答原样并带未采纳原因；合格 / 没有块 / 工具通道 → 不带', async () => {
  const tail = await answerOf(`改好了。\n${BLOCK}\nZEBRA`, 'text_block', 'completed', { verdict: 'rejected', reason: '交接块不在回答末尾（块后还有正文）' })
  assert.equal(tail.answer.kind, 'complete')
  assert.equal(tail.answer.kind === 'complete' ? tail.answer.handoffBlockRejected : undefined, '交接块不在回答末尾（块后还有正文）')
  assert.equal(tail.answer.kind === 'complete' ? tail.answer.text : '', `改好了。\n${BLOCK}\nZEBRA`, '原文可见')
  const bad = await answerOf(`改好了。\n${BAD}`, 'text_block', 'completed', { verdict: 'rejected', reason: '交接块不合格：action 不在可选值（next / done）里' })
  assert.match(bad.answer.kind === 'complete' ? bad.answer.handoffBlockRejected ?? '' : '', /action 不在可选值/u)
  for (const [text, channel, verdict] of [[`改好了。\n${BLOCK}`, 'text_block', { verdict: 'accepted' }], ['没有块。', 'text_block', { verdict: 'none' }], [`改好了。\n${BLOCK}\nZEBRA`, undefined, null]] as const) {
    const { answer } = await answerOf(text, channel, 'completed', verdict)
    assert.equal(answer.kind === 'complete' && 'handoffBlockRejected' in answer, false, `${text.slice(0, 12)} / ${String(channel)}`)
  }
})

test('F040-CODE-006：Core 只依据适配器结论——结论 none / 没有结论（旧执行）时，即使回答末尾有合格块也不剔除、不提示', async () => {
  for (const verdict of [{ verdict: 'none' } as const, null]) {
    const { answer } = await answerOf(`改好了。\n${BLOCK}`, 'text_block', 'completed', verdict)
    assert.equal(answer.kind === 'complete' ? answer.text : '', `改好了。\n${BLOCK}`, JSON.stringify(verdict))
    assert.equal(answer.kind === 'complete' && 'handoffBlockRejected' in answer, false)
  }
})

test('F040-CODE-006：结论 accepted 但回答末尾找不到合格块（分段口径不同）→ 原样展示，不误删正文', async () => {
  const { answer } = await answerOf('改好了，没有块。', 'text_block', 'completed', { verdict: 'accepted' })
  assert.equal(answer.kind === 'complete' ? answer.text : '', '改好了，没有块。')
})
