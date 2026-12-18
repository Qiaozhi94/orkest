import assert from 'node:assert/strict'
import { test } from 'node:test'
import { executionIdOf, messageIdOf, sendOperationIdOf } from '@qiaozhi/orkest-core-domain'
import { CLAUDE, dispatchHarness } from './support/dispatch-harness.ts'
import { answered } from './support/mode-harness.ts'

test('F056 只允许引用同一会话内的真实消息或执行，重复提交保留来源，改引用要换键', async () => {
  const h = await dispatchHarness()
  try {
    const roomId = h.room.room_id
    const source = await answered(h, 'first', 'discuss', '原回答')
    const input = { roomId, clientMessageId: 'next', body: '请复核', mentions: [{ comboRef: CLAUDE.comboRef }], mode: 'discuss' as const }
    const message = { kind: 'message' as const, id: source.source_message_id! }
    const execution = { kind: 'execution' as const, id: executionIdOf(source.dispatch_id) }
    for (const replyTo of [{ ...message, id: 'missing' }, { ...execution, id: message.id }, { ...message, body: '伪造内容' }]) {
      const result = await h.dispatch.send({ ...input, replyTo })
      assert.ok(!result.ok && result.code === 'invalid_input')
      assert.equal(h.f.operations.get(sendOperationIdOf(roomId, input.clientMessageId)), undefined)
    }
    const other = await h.dispatch.send({ ...input, roomId: 'another-room', replyTo: execution })
    assert.ok(!other.ok && other.code === 'invalid_input')
    for (let i = 0; i < 2; i++) {
      const result = await h.dispatch.send({ ...input, replyTo: execution })
      assert.ok(result.ok)
      assert.deepEqual(result.message.reply_to, execution)
      assert.equal(result.message.body, '请复核')
    }
    const changed = await h.dispatch.send({ ...input, replyTo: message })
    assert.ok(!changed.ok && changed.code === 'idempotency_conflict')
    assert.equal(h.f.store.get('messages', message.id)?.reply_to, undefined)
  } finally { await h.f.close() }
})

test('F056 对账在写消息前中断，重启按发送意图恢复原引用', async () => {
  const h = await dispatchHarness()
  const roomId = h.room.room_id
  const source = await answered(h, 'source', 'discuss', '原回答')
  const replyTo = { kind: 'message', id: source.source_message_id! }
  const messageId = messageIdOf(roomId, 'pending')
  await h.f.operations.begin({
    operation_id: sendOperationIdOf(roomId, 'pending'), kind: 'send', room_id: roomId, message_id: messageId,
    intent: { body: '继续', replyTo, fingerprint: 'fp', targets: [] },
  }, h.f.now())
  const r = await h.restart()
  try { assert.deepEqual(r.f.store.get('messages', messageId)?.reply_to, replyTo) } finally { await r.f.close() }
})
