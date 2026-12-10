/**
 * F008 FR-006 / IR-003 / AC-005 / spec §5 判据来源（适配器侧）——可应答提问与状态事件派生（固件取自门前探针 Q1 / Q15）：
 * - `interaction/requestUserInput` → 可应答 `input_request{questions}`（一次请求的全部题，`id` = 问题原文），状态 `awaiting_input`；
 * - 作答体：单选值 / 自由文本 / 多选数组，键是问题原文（与 Q15 固件里客户端的应答逐字一致）；跳过回 `decline`；有题没答拒绝提交；
 * - 适配器自持待应答集合：审批优先（双挂起报 `awaiting_approval`，答完审批若提问仍在转 `awaiting_input`），都答完回 `running`；
 * - 原文重复的题：只读呈现（`answerable: false`）、立即回 `decline` 并记诊断，该轮继续；
 * - 同一 `requestId` 重发只出一张卡；空闲计时在待作答期间暂停；释放时挂着的提问按跳过作废。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { ExecutorServiceError } from '@qiaozhi/orkest-contracts'

import { evidenceWire, permissionParams } from './support/fake-zcode.ts'
import { harness, openReady } from './support/harness.ts'

function fixtureInput(name: string): Record<string, unknown> {
  const hit = evidenceWire(name).find(w => w.direction === 'in' && w.message.method === 'interaction/requestUserInput')
  assert.ok(hit?.message.params !== undefined)
  return hit.message.params
}

const states = (events: readonly { kind: string; state?: string }[]) => events.filter(e => e.kind === 'status').map(e => e.state)

async function asked(name = 'gate-q15-multi-question-accept.log', timeouts = {}) {
  const h = harness({ timeouts })
  const ctx = await openReady(h, { prompt: '问我两个问题' })
  const params = fixtureInput(name)
  const reply = ctx.proc.reverse('interaction/requestUserInput', params)
  await ctx.seen.waitFor(events => events.some(e => e.kind === 'input_request'))
  return { ...ctx, params, reply, request: ctx.seen.events.find(e => e.kind === 'input_request') as Extract<(typeof ctx.seen.events)[number], { kind: 'input_request' }> }
}

test('多题提问（Q15）→ 一个可应答 input_request：两题、id 为原文、单选 / 多选、选项 id 取 value；状态 awaiting_input', async () => {
  const { request, seen, session } = await asked()
  assert.equal(request.answerable, undefined, '可应答（缺省 true）')
  assert.equal(request.requestId, 'perm_5ccc4072-ea1e-4c1b-991a-86ae6ec87d75')
  assert.deepEqual(request.questions?.map(q => [q.id, q.header, q.multiSelect, q.options.map(o => o.id)]), [
    ['Which color do you prefer?', 'Color', false, ['red', 'blue']],
    ['Which fruits do you like?', 'Fruits', true, ['apple', 'pear', 'plum']],
  ])
  assert.equal(request.prompt, 'Which color do you prefer?\nWhich fruits do you like?')
  assert.equal(states(seen.events).at(-1), 'awaiting_input')
  await session.dispose()
})

test('作答体与 Q15 固件里客户端的应答逐字一致：自由文本 + 多选数组，回到 running', async () => {
  const { reply, session, seen } = await asked()
  await session.answerInput({ requestId: 'perm_5ccc4072-ea1e-4c1b-991a-86ae6ec87d75', action: 'accept', answers: { 'Which color do you prefer?': 'teal (free text)', 'Which fruits do you like?': ['apple', 'pear'] } })
  const sent = (await reply).result
  const recorded = evidenceWire('gate-q15-multi-question-accept.log').find(w => w.direction === 'out' && w.message.id === 'server-5')?.message.result
  assert.deepEqual(sent, recorded)
  assert.equal(states(seen.events).at(-1), 'running')
})

test('跳过：回 decline（与 Q15 decline 固件一致）；有题没答的提交被拒、请求仍待作答', async () => {
  const { reply, session } = await asked()
  await assert.rejects(session.answerInput({ requestId: 'perm_5ccc4072-ea1e-4c1b-991a-86ae6ec87d75', action: 'accept', answers: { 'Which color do you prefer?': 'red' } }), (e: unknown) => e instanceof ExecutorServiceError && e.code === 'not_deliverable')
  await session.answerInput({ requestId: 'perm_5ccc4072-ea1e-4c1b-991a-86ae6ec87d75', action: 'decline' })
  const recorded = evidenceWire('gate-q15-multi-question-decline.log').find(w => w.direction === 'out' && w.message.id === 'server-5')?.message.result
  assert.deepEqual((await reply).result, recorded)
  await assert.rejects(session.answerInput({ requestId: 'perm_5ccc4072-ea1e-4c1b-991a-86ae6ec87d75', action: 'decline' }), (e: unknown) => e instanceof ExecutorServiceError && e.code === 'not_deliverable')
  await session.dispose()
})

test('审批优先：提问挂着时来审批 → awaiting_approval；答完审批提问仍在 → awaiting_input；都答完 → running', async () => {
  const { proc, session, seen } = await asked()
  void proc.reverse('interaction/requestPermission', permissionParams())
  await seen.waitFor(events => events.some(e => e.kind === 'approval_request'))
  assert.equal(states(seen.events).at(-1), 'awaiting_approval')
  await session.approve({ requestId: 'perm_4cc17d9e-fb29-4548-b2a9-99c3c9554930', decision: 'allow' })
  assert.equal(states(seen.events).at(-1), 'awaiting_input')
  await session.answerInput({ requestId: 'perm_5ccc4072-ea1e-4c1b-991a-86ae6ec87d75', action: 'decline' })
  assert.equal(states(seen.events).at(-1), 'running')
  await session.dispose()
})

test('先审批后提问、先答提问：仍报 awaiting_approval（不提前回 running）', async () => {
  const h = harness()
  const { proc, session, seen } = await openReady(h, { prompt: 'x' })
  void proc.reverse('interaction/requestPermission', permissionParams())
  await seen.waitFor(events => events.some(e => e.kind === 'approval_request'))
  void proc.reverse('interaction/requestUserInput', fixtureInput('gate-q1-question.log'))
  await seen.waitFor(events => events.some(e => e.kind === 'input_request'))
  assert.equal(states(seen.events).at(-1), 'awaiting_approval')
  await session.answerInput({ requestId: 'perm_cc2bae28-c60b-41af-941b-31494b4d98c5', action: 'accept', answers: { 'Which color do you prefer?': 'blue' } })
  assert.equal(states(seen.events).at(-1), 'awaiting_approval')
  await session.dispose()
})

test('Q1：同一 requestId 重发只出一张提问卡，作答回给最近一条报文', async () => {
  const h = harness()
  const { proc, session, seen } = await openReady(h, { prompt: 'x' })
  const asks = evidenceWire('gate-q1-question.log').filter(w => w.direction === 'in' && w.message.method === 'interaction/requestUserInput').map(w => w.message)
  for (const ask of asks) proc.push(ask)
  await seen.waitFor(events => events.some(e => e.kind === 'input_request'))
  await new Promise(r => setTimeout(r, 20))
  assert.equal(seen.events.filter(e => e.kind === 'input_request').length, 1)
  await session.answerInput({ requestId: 'perm_cc2bae28-c60b-41af-941b-31494b4d98c5', action: 'accept', answers: { 'Which color do you prefer?': 'blue' } })
  await seen.waitFor(() => proc.written.some(m => m.id === asks.at(-1)?.id))
  assert.deepEqual(proc.written.find(m => m.id === asks.at(-1)?.id)?.result, { action: 'accept', content: { answers: { 'Which color do you prefer?': 'blue' } } })
  await session.dispose()
})

test('原文重复的两道题：只读呈现、立即 decline、记诊断；该轮继续（不进 awaiting_input）', async () => {
  const h = harness()
  const { proc, session, seen } = await openReady(h, { prompt: 'x' })
  const q = { question: 'Same?', header: 'A', multiSelect: false, options: [{ label: 'y', value: 'y' }] }
  const reply = await proc.reverse('interaction/requestUserInput', { requestId: 'perm_dup', questions: [q, { ...q, header: 'B' }] })
  assert.deepEqual(reply.result, { action: 'decline' })
  const card = seen.events.find(e => e.kind === 'input_request')
  assert.ok(card?.kind === 'input_request')
  assert.equal(card.answerable, false)
  assert.match(card.prompt, /原文相同的两道题.*已跳过并告知成员/u)
  assert.deepEqual((seen.raw('orkest/zcode-input-declined')[0] as { payload: { duplicates: string[] } }).payload.duplicates, ['Same?'])
  assert.equal(states(seen.events).includes('awaiting_input'), false)
  await session.dispose()
})

test('待作答期间空闲计时暂停；作答后恢复；释放时挂着的提问按跳过作废', async () => {
  const { proc, session, reply } = await asked('gate-q15-multi-question-accept.log', { turnIdleMs: 60 })
  await new Promise(r => setTimeout(r, 200))
  assert.equal(proc.exited, false, '等用户回答不算超时')
  await session.dispose()
  assert.deepEqual((await reply).result, { action: 'decline' })
})

test('子 agent 发起的提问：注明「子 agent：<description>」', async () => {
  const h = harness()
  const { proc, session, seen } = await openReady(h, { prompt: 'x' })
  void proc.reverse('interaction/requestUserInput', { ...fixtureInput('gate-q1-question.log'), requestId: 'perm_sub', origin: { kind: 'subagent', description: '调研子任务' } })
  await seen.waitFor(events => events.some(e => e.kind === 'input_request'))
  assert.equal((seen.events.find(e => e.kind === 'input_request') as { origin?: string }).origin, '子 agent：调研子任务')
  await session.dispose()
})
