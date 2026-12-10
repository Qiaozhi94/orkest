/**
 * F018 T018（FR-009 / FR-010 / AC-008）：Codex 按本次请求的审批档逐处下发 `approvalPolicy`。
 *
 * - 映射：严格档 `untrusted`，标准 / 自动档 `on-request`；缺省按 `standard`（契约 `DEFAULT_APPROVAL_TIER`）；
 * - `thread/start`、`thread/resume` 与**每次** `turn/start` 都带，三处都显式 `approvalsReviewer: 'user'`
 *   （不带就继承用户全局的 `auto_review`，探针 claude-codex「意外发现」2）；`sandbox: 'workspace-write'` 不变；
 * - 逐轮切换：`turn/start` 带的策略下一轮即生效（探针 X3），续派按本轮覆盖项里的档位下发；
 * - 静默失效清单 #24 的内存信任覆盖（`config/read` + `projects[cwd]`）不受影响；
 * - 封闭形态的 `turn/start` 不带审批参数（thread 已固定 `never`，逐轮覆盖会把它改掉）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { APPROVALS_REVIEWER, approvalPolicyFor, createCodexAdapter, threadResumeParams, threadStartParams, turnStartParams } from '../src/index.ts'
import { asRecord, EventCollector, FakeRunner, waitUntil } from './support.ts'

const WS = '/tmp/orkest-ws'
const TRUSTED = { projects: { [WS]: { trust_level: 'trusted' } } }

function approvalFields(params: unknown): Record<string, unknown> {
  const record = asRecord(params)
  return { approvalPolicy: record.approvalPolicy, approvalsReviewer: record.approvalsReviewer }
}

test('档位 → approvalPolicy：严格 untrusted，标准 / 自动 on-request，缺省按标准', () => {
  assert.equal(approvalPolicyFor('strict'), 'untrusted')
  assert.equal(approvalPolicyFor('standard'), 'on-request')
  assert.equal(approvalPolicyFor('auto'), 'on-request')
  assert.equal(approvalPolicyFor(undefined), 'on-request')
  assert.equal(APPROVALS_REVIEWER, 'user')
})

test('帧构造：thread/start、thread/resume、turn/start 三处都按档带 approvalPolicy 与 approvalsReviewer: user', () => {
  const strict = { approvalPolicy: 'untrusted', approvalsReviewer: 'user' }
  const standard = { approvalPolicy: 'on-request', approvalsReviewer: 'user' }
  assert.deepEqual(approvalFields(threadStartParams({ cwd: WS, approvalTier: 'strict', sandbox: 'workspace-write' })), strict)
  assert.deepEqual(approvalFields(threadStartParams({ cwd: WS, approvalTier: 'standard', sandbox: 'workspace-write' })), standard)
  assert.deepEqual(approvalFields(threadStartParams({ cwd: WS })), standard, '缺省档按标准下发，不省略字段')
  assert.deepEqual(approvalFields(threadResumeParams({ threadId: 'th', cwd: WS, approvalTier: 'strict' })), strict)
  assert.deepEqual(approvalFields(threadResumeParams({ threadId: 'th', cwd: WS, approvalTier: 'auto' })), standard)
  assert.deepEqual(approvalFields(turnStartParams({ threadId: 'th', text: 'x', approvalTier: 'strict' })), strict)
  assert.deepEqual(approvalFields(turnStartParams({ threadId: 'th', text: 'x', approvalTier: 'auto' })), standard)
  // 信任覆盖与档位互不干扰（#24）。
  assert.deepEqual(threadStartParams({ cwd: WS, approvalTier: 'strict', trustCwd: true }).config, TRUSTED)
  assert.deepEqual(threadResumeParams({ threadId: 'th', cwd: WS, approvalTier: 'strict', trustCwd: true }).config, TRUSTED)
})

test('严格档起会话：thread/start 与首轮 turn/start 都是 untrusted + user，sandbox 仍 workspace-write，信任覆盖仍在', async () => {
  const runner = new FakeRunner()
  const session = await createCodexAdapter({ runner }).open({ executionId: 'e', workspace: WS, prompt: 'p', approvalTier: 'strict' })
  const server = runner.last
  const start = asRecord(server.lastFrame('thread/start')?.params)
  assert.deepEqual(approvalFields(start), { approvalPolicy: 'untrusted', approvalsReviewer: 'user' })
  assert.equal(start.sandbox, 'workspace-write')
  assert.deepEqual(start.config, TRUSTED, '#24：内存信任覆盖必须保留')
  assert.ok(server.methods().indexOf('config/read') < server.methods().indexOf('thread/start'), '#24：先 config/read')
  assert.deepEqual(approvalFields(server.lastFrame('turn/start')?.params), { approvalPolicy: 'untrusted', approvalsReviewer: 'user' })
  await session.dispose()
})

test('标准档（含缺省）起会话：三处 on-request + user', async () => {
  for (const approvalTier of ['standard', undefined] as const) {
    const runner = new FakeRunner()
    const session = await createCodexAdapter({ runner }).open({
      executionId: 'e', workspace: WS, prompt: 'p', ...(approvalTier === undefined ? {} : { approvalTier }),
    })
    const server = runner.last
    assert.deepEqual(approvalFields(server.lastFrame('thread/start')?.params), { approvalPolicy: 'on-request', approvalsReviewer: 'user' })
    assert.equal(asRecord(server.lastFrame('thread/start')?.params).sandbox, 'workspace-write')
    assert.deepEqual(approvalFields(server.lastFrame('turn/start')?.params), { approvalPolicy: 'on-request', approvalsReviewer: 'user' })
    await session.dispose()
  }
})

test('续接（接管路径）：thread/resume 按入参档位带 untrusted + user，且仍带信任覆盖', async () => {
  const runner = new FakeRunner()
  const session = await createCodexAdapter({ runner }).open({
    executionId: 'e', workspace: WS, prompt: '', resumeSessionId: 'th-resume', approvalTier: 'strict',
  })
  await new EventCollector(session).waitForState('ready')
  const resume = asRecord(runner.last.lastFrame('thread/resume')?.params)
  assert.deepEqual(approvalFields(resume), { approvalPolicy: 'untrusted', approvalsReviewer: 'user' })
  assert.equal(resume.sandbox, 'workspace-write')
  assert.deepEqual(resume.config, TRUSTED)
  assert.equal(runner.last.methods().includes('turn/start'), false, '接管路径不起轮次')
  await session.dispose()
})

test('逐轮切换：同一会话 标准 → 严格 → 不带档位（按标准），每次 turn/start 都按本轮档位下发', async () => {
  const runner = new FakeRunner()
  const session = await createCodexAdapter({ runner }).open({ executionId: 'e', workspace: WS, prompt: '第一轮', approvalTier: 'standard' })
  const collector = new EventCollector(session)
  const server = runner.last
  const finishTurn = async (n: number): Promise<void> => {
    const turnId = `turn-${String(n)}`
    server.notify('turn/started', { threadId: 'th-1', turn: { id: turnId, status: 'inProgress', items: [] } })
    server.notify('turn/completed', { threadId: 'th-1', turn: { id: turnId, status: 'completed', items: [] } })
    await waitUntil(() => collector.events.filter(event => event.kind === 'turn_completed').length >= n, 2000, `第 ${String(n)} 轮结束`)
  }
  await finishTurn(1)
  await session.continue('第二轮', { approvalTier: 'strict' })
  await finishTurn(2)
  await session.continue('第三轮')
  const turns = server.frames.filter(frame => frame.method === 'turn/start').map(frame => approvalFields(frame.params))
  assert.deepEqual(turns, [
    { approvalPolicy: 'on-request', approvalsReviewer: 'user' },
    { approvalPolicy: 'untrusted', approvalsReviewer: 'user' },
    { approvalPolicy: 'on-request', approvalsReviewer: 'user' },
  ])
  await session.dispose()
})

test('适配器级选项不再决定成员策略：approvals_active 的原因写明按档逐轮下发', async () => {
  const runner = new FakeRunner()
  const adapter = createCodexAdapter({ runner })
  const probe = await adapter.probe()
  assert.equal(probe.capabilities.approvals_active, false, '缺省档（标准）on-request：判定不出本机必来问')
  assert.match(probe.reasons.approvals_active ?? '', /按任务审批档逐轮下发/u)
  assert.match(probe.reasons.approvals_active ?? '', /严格档 untrusted/u)

  // 严格档会话的实报值不得把整个执行器的位改成 true（位按缺省档评估，否则标准档成员被误报「本机启用审批」）。
  const session = await adapter.open({ executionId: 'e', workspace: WS, prompt: 'p', approvalTier: 'strict' })
  assert.equal((await adapter.probe()).capabilities.approvals_active, false)
  await session.dispose()
})
