/**
 * T013 / FR-007 — 投递纪律：立即投递，或立即结构化拒绝；**不缓存**。
 *
 * 反例（必须有）：不可投递时消息不得被记为已接受，`inbox` 必须仍然是空的——
 * 一旦内部缓存，「inbox 为空」就成了假话，用户会看到「已发送」而消息还在内存里。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { ExecutorServiceError, capabilityBits } from '@qiaozhi/orkest-contracts'

import {
  MinimalInbox,
  deliverSteer,
  deliverTurn,
  requireCapability,
  toRejection,
  userMessageRequestId,
  userMessageText,
} from '../src/delivery.ts'

const CAPS = capabilityBits({ steer_followup: true, stream_events: true })

/** 假投递目标：记录收到的调用，可配置为拒绝。 */
function target(behaviour: 'accept' | 'reject' = 'accept'): {
  steers: string[]
  turns: string[]
  steer(text: string): Promise<void>
  continue(text: string): Promise<void>
} {
  const steers: string[] = []
  const turns: string[] = []
  return {
    steers,
    turns,
    async steer(text) {
      if (behaviour === 'reject') throw new ExecutorServiceError({ code: 'not_deliverable', message: '当前轮次不可引导' })
      steers.push(text)
    },
    async continue(text) {
      if (behaviour === 'reject') throw new ExecutorServiceError({ code: 'not_deliverable', message: '会话不可续派' })
      turns.push(text)
    },
  }
}

test('FR-007：可投递时立即投递，返回 delivered', async () => {
  const sink = target()
  const outcome = await deliverSteer(sink, '改一下', CAPS, 'codex')
  assert.deepEqual(outcome, { kind: 'delivered' })
  assert.deepEqual(sink.steers, ['改一下'])
  assert.deepEqual(sink.turns, [], '引导不得另起一轮')
})

test('FR-007：能力位 false 时立刻同步拒绝，且一次投递都不发生', async () => {
  const sink = target()
  const caps = capabilityBits({ steer_followup: false })
  assert.throws(() => requireCapability(caps, 'steer_followup', '引导追加', 'zcode'), (error: unknown) => {
    assert.ok(error instanceof ExecutorServiceError)
    assert.equal(error.code, 'unsupported')
    assert.match(error.message, /zcode 不支持引导追加/u)
    assert.match(error.message, /steer_followup/u)
    return true
  })
  assert.deepEqual(sink.steers, [])
})

test('FR-007：适配器拒绝时不记为已接受（负例）', async () => {
  const sink = target('reject')
  const outcome = await deliverSteer(sink, '插一句', CAPS, 'codex')
  assert.equal(outcome.kind, 'rejected')
  assert.equal(outcome.kind === 'rejected' ? outcome.rejection.code : undefined, 'not_deliverable')
  assert.deepEqual(sink.steers, [], '被拒绝的消息不得留在任何地方')
})

test('FR-007：拒绝原因不得被吞（未分类异常落 protocol 并保留原文）', async () => {
  const sink = {
    async steer(): Promise<void> { throw new Error('unexpected frame 0x1f') },
    async continue(): Promise<void> {},
  }
  const outcome = await deliverSteer(sink, 'x', CAPS, 'codex')
  assert.equal(outcome.kind, 'rejected')
  assert.equal(outcome.kind === 'rejected' ? outcome.rejection.code : undefined, 'protocol')
  assert.match(outcome.kind === 'rejected' ? outcome.rejection.message : '', /unexpected frame 0x1f/u)
})

test('FR-007：新起一轮走 continue，且同样有结构化拒绝路径', async () => {
  const ok = target()
  assert.deepEqual(await deliverTurn(ok, '第二轮'), { kind: 'delivered' })
  assert.deepEqual(ok.turns, ['第二轮'])
  const bad = target('reject')
  const rejected = await deliverTurn(bad, '第二轮')
  assert.equal(rejected.kind, 'rejected')
  assert.equal(rejected.kind === 'rejected' ? rejected.rejection.code : undefined, 'not_deliverable')
})

test('FR-007 / spec Q-002：最小 inbox 恒空，任何变更方法都不改变这一点', () => {
  const inbox = new MinimalInbox()
  for (const action of ['append', 'prepend', 'clear'] as const) inbox[action]()
  assert.equal(inbox.replace(), false)
  assert.deepEqual([...inbox.nextTurn], [])
  assert.deepEqual([...inbox.nextStep], [])
  assert.ok(Object.isFrozen([...inbox.nextTurn]) || Array.isArray([...inbox.nextTurn]))
})

test('delivery：从 dsh 用户消息取文本与 rpcId（取不到时如实降级）', () => {
  const message = { id: 'm1', source: { kind: 'user', rpcId: 'rpc-7' }, content: [{ type: 'text', text: '你好' }, { type: 'image' }] }
  assert.equal(userMessageText(message), '你好')
  assert.equal(userMessageRequestId(message), 'rpc-7')
  assert.equal(userMessageRequestId({ content: [] }), undefined)
  assert.equal(userMessageText({ content: [] }), '{"content":[]}', '取不到文本时如实 JSON 化')
  assert.equal(toRejection('boom').code, 'protocol')
})
