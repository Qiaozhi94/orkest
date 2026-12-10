/**
 * F008 IR-003 / AC-005 —— 共享层的作答路由（`pending-requests.ts` 只是应答路由表，不分类别；判据在适配器与 Core 两侧）：
 * 可应答提问登记后，`answerInput` 按「会话 + requestId」找到会话并交给它的 `answerInput`，结算后移出待应答表；
 * 会话没有作答入口 → `unsupported`；未登记 / 已结算 / 不可应答（`answerable: false`）→ `not_deliverable`；撞号不带 sessionId → 拒绝而不是猜。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { ExecutorServiceError, stampEvent } from '@qiaozhi/orkest-contracts'
import type { InputAnswer } from '@qiaozhi/orkest-contracts'

import { fakeAdapter, fakeSession, makeRegistry } from './support/registry-harness.ts'

const ask = (requestId: string, extra: Record<string, unknown> = {}) => stampEvent({ kind: 'input_request', requestId, prompt: '颜色？', questions: [{ id: '颜色？', question: '颜色？', multiSelect: false, options: [] }], ...extra } as never, 1, 1)
const isCode = (code: string) => (e: unknown) => e instanceof ExecutorServiceError && e.code === code

function answering() {
  const session = fakeSession()
  const answers: InputAnswer[] = []
  const withAnswer = Object.assign(session, { answerInput: async (a: InputAnswer) => { answers.push(a) } })
  return { session: withAnswer, answers }
}

test('可应答提问：answerInput 交给会话的 answerInput，结算后再答即 not_deliverable', async () => {
  const { session, answers } = answering()
  const { registry } = makeRegistry(fakeAdapter({ session }))
  const accepted = await registry.start({ executorId: 'codex', workspace: '/tmp/ws', prompt: 'x' })
  registry.handleEvent(accepted.sessionId, ask('q-1'))
  const answer: InputAnswer = { requestId: 'q-1', sessionId: accepted.sessionId, action: 'accept', answers: { '颜色？': 'teal' } }
  await registry.answerInput(answer)
  assert.deepEqual(answers, [answer])
  await assert.rejects(registry.answerInput(answer), isCode('not_deliverable'))
})

test('会话没有作答入口 → unsupported（不退回 approve，不假装已送达）；待应答表保留', async () => {
  const session = fakeSession()
  const { registry } = makeRegistry(fakeAdapter({ session }))
  const accepted = await registry.start({ executorId: 'codex', workspace: '/tmp/ws', prompt: 'x' })
  registry.handleEvent(accepted.sessionId, ask('q-2'))
  await assert.rejects(registry.answerInput({ requestId: 'q-2', sessionId: accepted.sessionId, action: 'decline' }), isCode('unsupported'))
  assert.deepEqual(session.approvals, [], '不得借 approve 冒充作答')
})

test('不可应答（answerable: false）不登记 → not_deliverable', async () => {
  const { session } = answering()
  const { registry } = makeRegistry(fakeAdapter({ session }))
  const accepted = await registry.start({ executorId: 'codex', workspace: '/tmp/ws', prompt: 'x' })
  registry.handleEvent(accepted.sessionId, ask('q-3', { answerable: false }))
  await assert.rejects(registry.answerInput({ requestId: 'q-3', sessionId: accepted.sessionId, action: 'decline' }), isCode('not_deliverable'))
})

test('两个会话同号且不带 sessionId → 拒绝并列出候选（不猜）', async () => {
  const a = answering()
  const b = answering()
  let n = 0
  const adapter = { ...fakeAdapter({ session: a.session }), open: async () => (n++ === 0 ? a.session : b.session) }
  const { registry } = makeRegistry(adapter as never)
  const s1 = await registry.start({ executorId: 'codex', workspace: '/tmp/ws', prompt: 'x' })
  const s2 = await registry.start({ executorId: 'codex', workspace: '/tmp/ws', prompt: 'y' })
  registry.handleEvent(s1.sessionId, ask('q-9'))
  registry.handleEvent(s2.sessionId, ask('q-9'))
  await assert.rejects(registry.answerInput({ requestId: 'q-9', action: 'decline' }), (e: unknown) => isCode('not_deliverable')(e) && /同时待应答/u.test((e as Error).message))
  await registry.answerInput({ requestId: 'q-9', sessionId: s2.sessionId, action: 'decline' })
  assert.equal(b.answers.length, 1)
  assert.equal(a.answers.length, 0)
})
